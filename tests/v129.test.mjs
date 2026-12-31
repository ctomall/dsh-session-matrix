import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let counter = 0
const nextOp = () => `op-v129-${++counter}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.queue = { nextTurn: [], nextStep: [] }
  }
  addSession(sessionId) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd: '/tmp/matrix-test',
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession(sessionId, keepInbox) { this.cancels.push({ sessionId, keepInbox }); return true }
  async queueSnapshot() { return { nextTurn: [...this.queue.nextTurn], nextStep: [...this.queue.nextStep], agentStatus: 'idle' } }
}

function makeClock() {
  let now = 1_800_000_000_000
  return () => { now += 1000; return now }
}

async function setup() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: makeClock() })
  await service.init()
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  bridge.addSession('session-p')
  bridge.addSession('session-f')
  bridge.addSession('session-b')
  bridge.addSession('session-r')
  await owner('matrix.create', { name: 'Auto Claim' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatF = (await owner('seat.create', { label: '前端' })).seatId
  const seatB = (await owner('seat.create', { label: '后端' })).seatId
  const seatR = (await owner('seat.create', { label: '审查' })).seatId
  const seatU = (await owner('seat.create', { label: '空' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatF, 'session-f'], [seatB, 'session-b'], [seatR, 'session-r']]) {
    const seat = service.state.seats.find(item => item.id === seatId)
    await owner('binding.bind', { seatId, sessionId }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  }
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  return { service, bridge, owner, seatP, seatF, seatB, seatR, seatU }
}

function dshMessageFor(message, turn, seq) {
  return {
    id: `dsh-${turn}-${seq}`,
    role: 'user',
    content: [{ type: 'text', text: message.text }],
    source: { kind: 'user', rpcId: message.deliveryId },
  }
}

async function enterMatrixTurn(service, sessionId, messageId, turn = 1, seq = 10) {
  const message = service.state.messages[messageId]
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  const dsh = dshMessageFor(message, turn, seq)
  service.onInboxClaimedSync(sessionId, dsh, turn)
  await service.handleInboxInserted(sessionId, dsh)
  await service.handleInboxClaimed(sessionId, dsh, turn)
  await service.handleUserMessage(sessionId, dsh, seq)
  return dsh
}

async function finishMatrixTurn(service, sessionId, turn, seq = 11) {
  await service.handleTurnEnd(sessionId, turn, { kind: 'completed' }, seq)
}

async function sendHuman(service, seatId, text) {
  const seat = service.state.seats.find(item => item.id === seatId)
  return (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch },
    payload: { seatId, text },
  })).result
}

test('automatic claim assigns a title-targeted task and a generic task to different idle members', async () => {
  const { service, bridge, owner, seatP, seatF, seatB } = await setup()
  const targeted = await owner('task.create', { title: '后端 P0：并发修复', description: 'targeted work' })
  const generic = await owner('task.create', { title: '通用整理任务', description: 'generic work' })
  const result = await service.sweepAutoClaims()
  assert.equal(result.claimed.length, 2)
  const targetedTask = service.state.tasks.find(task => task.id === targeted.taskId)
  const genericTask = service.state.tasks.find(task => task.id === generic.taskId)
  assert.equal(targetedTask.assignments[0].seatId, seatB)
  assert.equal(targetedTask.assignments[0].claimedBy, 'auto')
  assert.equal(genericTask.assignments[0].seatId, seatF)
  assert.equal(genericTask.assignments[0].claimedBy, 'auto')
  assert.equal(targetedTask.status, 'in_progress')
  assert.equal(genericTask.status, 'in_progress')
  const claimedMessages = result.claimed.map(item => service.state.messages[item.messageId])
  for (const message of claimedMessages) {
    assert.equal(message.origin, 'agent')
    assert.equal(message.originSeatId, seatP)
    assert.equal(service.state.chains[message.chainId].rootKind, 'agent')
    assert.match(message.text, /^\[自动领取\]/)
  }
  assert.equal(bridge.followups.length, 2)
  assert.equal(service.state.audit.filter(entry => entry.kind === 'task.claimed' && entry.actor === 'system').length, 2)
})

test('automatic claim skips a busy member, a running session, and an unbound target; dependencies gate a targeted seat', async () => {
  const { service, bridge, owner, seatB } = await setup()
  bridge.sessions.get('session-f').running = true
  const busySeat = service.state.seats.find(seat => seat.id === seatB)
  const busy = await owner('task.create', { title: '后端 P0：占位任务', seatId: seatB }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: busySeat.bindingEpoch,
  })
  assert.ok(busy.messageId)
  const base = await owner('task.create', { title: '空 前置任务' })
  const dependent = await owner('task.create', {
    title: '审查 P0：等待前置',
    dependencies: [base.taskId],
  })
  const before = await service.sweepAutoClaims()
  assert.equal(before.claimed.length, 0)
  await owner('task.accept', { taskId: base.taskId, version: base.version })
  const after = await service.sweepAutoClaims()
  assert.equal(after.claimed.length, 1)
  const dependentTask = service.state.tasks.find(task => task.id === dependent.taskId)
  const dependentOwners = dependentTask.assignments.map(assignment => assignment.seatId)
  assert.equal(dependentOwners.length, 1)
  assert.equal(dependentOwners[0], service.state.seats.find(seat => seat.label === '审查').id)
  assert.equal(dependentTask.status, 'in_progress')
  assert.equal(bridge.followups.length, 1)
  assert.equal(service.state.tasks.find(task => task.id === base.taskId).assignments.length, 0)
})

test('a member whose task is in review can claim another targeted task', async () => {
  const { service, owner, seatF, seatB } = await setup()
  const seat = service.state.seats.find(item => item.id === seatF)
  const first = await owner('task.create', { title: '前端 P0：已完成工作', seatId: seatF }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch,
  })
  await enterMatrixTurn(service, 'session-f', first.messageId, 1, 10)
  await finishMatrixTurn(service, 'session-f', 1, 11)
  const firstTask = service.state.tasks.find(task => task.id === first.taskId)
  await owner('task.update', { taskId: firstTask.id, status: 'review', version: firstTask.version }, {})
  const next = await owner('task.create', { title: '前端 P1：继续领取' })
  const result = await service.sweepAutoClaims()
  assert.equal(result.claimed.length, 1)
  const nextTask = service.state.tasks.find(task => task.id === next.taskId)
  assert.equal(nextTask.assignments[0].seatId, seatF)
  assert.equal(nextTask.assignments[0].claimedBy, 'auto')
  assert.equal(service.state.tasks.find(task => task.id === firstTask.id).status, 'review')
})

test('a member can claim a generic task in a Matrix turn, but not a task targeted to another seat', async () => {
  const { service, owner, seatF, seatB } = await setup()
  const targeted = await owner('task.create', { title: '后端 P0：专属任务' })
  const generic = await owner('task.create', { title: '通用领取任务' })
  const seat = service.state.seats.find(item => item.id === seatF)
  const trigger = await sendHuman(service, seatF, '请领取一个任务')
  await enterMatrixTurn(service, 'session-f', trigger.messageId, 1, 20)
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-f', callId: 'claim-wrong-seat', turn: 1, name: 'matrix_task',
      args: { action: 'claim', taskId: targeted.taskId },
    }),
    error => error.code === 'permission_denied',
  )
  const claimed = await service.executeAgentTool({
    sessionId: 'session-f', callId: 'claim-generic', turn: 1, name: 'matrix_task',
    args: { action: 'claim' },
  })
  const task = service.state.tasks.find(item => item.id === claimed.result.taskId)
  assert.equal(task.id, generic.taskId)
  assert.equal(task.status, 'in_progress')
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatF)
  assert.equal(task.assignments[0].claimedBy, 'member')
  assert.equal(task.assignments[0].messageId, trigger.messageId)
  assert.equal(service.state.messages[trigger.messageId].taskId, task.id)
  assert.equal(service.state.audit.filter(entry => entry.kind === 'task.claimed' && entry.actor === 'agent').length, 1)
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-f', callId: 'claim-busy', turn: 1, name: 'matrix_task',
      args: { action: 'claim' },
    }),
    error => error.code === 'member_busy',
  )
  assert.equal(service.state.tasks.find(item => item.id === targeted.taskId).assignments.length, 0)
})

test('manual claim works in an active member turn without a Matrix anchor and the primary cannot claim', async () => {
  const { service, owner, seatP, seatF } = await setup()
  await owner('task.create', { title: '通用领取任务' })
  service.onSessionEventSync('session-f', { type: 'turn/start', data: { turn: 1 } })
  const selfClaim = await service.executeAgentTool({
    sessionId: 'session-f', callId: 'claim-no-anchor', turn: 1, name: 'matrix_task',
    args: { action: 'claim' },
  })
  assert.equal(selfClaim.result.messageId, null)
  const claimedTask = service.state.tasks[0]
  assert.equal(claimedTask.status, 'in_progress')
  assert.equal(claimedTask.assignments.length, 1)
  assert.equal(claimedTask.assignments[0].seatId, seatF)
  assert.equal(claimedTask.assignments[0].messageId, null)
  assert.ok(service.state.audit.some(entry => entry.kind === 'task.claimed' && entry.data.anchor === 'self'))
  service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn: 1 } })
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-p', callId: 'claim-primary', turn: 1, name: 'matrix_task',
      args: { action: 'claim' },
    }),
    error => error.code === 'permission_denied',
  )
  assert.equal(service.state.tasks[0].assignments.length, 1)
  assert.ok(seatP && seatF)
})

test('automatic claim does nothing in manual control', async () => {
  const { service, owner } = await setup()
  await owner('task.create', { title: '手动模式未分派任务' })
  const before = service.state.matrix.controlEpoch
  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: before,
  })
  const result = await service.sweepAutoClaims()
  assert.equal(result.reason, 'manual_control')
  assert.equal(result.claimed.length, 0)
  assert.equal(service.state.tasks[0].assignments.length, 0)
})
