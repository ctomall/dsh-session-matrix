import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let counter = 0
const nextOp = () => `op-v128-${++counter}`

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

async function setup() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => Date.now() })
  await service.init()
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  bridge.addSession('session-p')
  bridge.addSession('session-f')
  bridge.addSession('session-b')
  await owner('matrix.create', { name: 'Auto Dispatch' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatF = (await owner('seat.create', { label: '前端' })).seatId
  const seatB = (await owner('seat.create', { label: '后端' })).seatId
  const seatU = (await owner('seat.create', { label: '空' })).seatId
  await owner('binding.bind', { seatId: seatP, sessionId: 'session-p' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('binding.bind', { seatId: seatF, sessionId: 'session-f' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('binding.bind', { seatId: seatB, sessionId: 'session-b' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('primary.set', { seatId: seatP }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner('control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  return { service, bridge, owner, seatP, seatF, seatB, seatU }
}

async function directPrimaryTurn(service, turn = 1) {
  service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn } })
  return turn
}

async function primaryTool(service, callId, turn, args) {
  return (await service.executeAgentTool({
    sessionId: 'session-p', callId, turn, name: 'matrix_task', args,
  })).result
}

test('primary create auto-dispatches from a directly prompted turn and starts a new agent-root chain', async () => {
  const { service, bridge, seatP, seatB } = await setup()
  const turn = await directPrimaryTurn(service, 1)
  const result = await primaryTool(service, 'create-title-match', turn, {
    action: 'create',
    title: '后端 P0：并发一致性',
    description: 'create and dispatch without a Matrix message anchor',
  })
  assert.equal(result.dispatch.ok, true)
  assert.equal(result.dispatch.reason, 'title_label')
  assert.equal(result.dispatch.targetSeatId, seatB)
  assert.equal(result.version, 3)
  const task = service.state.tasks.find(item => item.id === result.taskId)
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatB)
  const message = service.state.messages[result.dispatch.messageId]
  assert.equal(message.origin, 'agent')
  assert.equal(message.targetSeatId, seatB)
  assert.equal(message.hop, 0)
  assert.equal(service.state.chains[message.chainId].rootKind, 'agent')
  assert.equal(service.state.chains[message.chainId].rootSeatId, seatP)
  assert.equal(bridge.followups.length, 1)
  assert.ok(service.state.audit.some(entry => entry.kind === 'task.created' && entry.actor === 'agent'))
  assert.ok(service.state.audit.some(entry => entry.kind === 'task.dispatched' && entry.actor === 'agent'))
})

test('primary create with an explicit seatId dispatches immediately regardless of the title', async () => {
  const { service, bridge, seatF } = await setup()
  const turn = await directPrimaryTurn(service, 1)
  const result = await primaryTool(service, 'create-explicit', turn, {
    action: 'create',
    title: '没有席位前缀的任务',
    seatId: seatF,
    text: '请前端处理这个明确分派的任务',
  })
  assert.equal(result.dispatch.ok, true)
  assert.equal(result.dispatch.reason, 'explicit_seat')
  assert.equal(result.dispatch.targetSeatId, seatF)
  const task = service.state.tasks.find(item => item.id === result.taskId)
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatF)
  assert.equal(bridge.followups.length, 1)
  assert.equal(bridge.followups[0].sessionId, 'session-f')
})

test('primary can create unassigned then dispatch after creation from the same direct turn', async () => {
  const { service, bridge, seatF } = await setup()
  const turn = await directPrimaryTurn(service, 1)
  const created = await primaryTool(service, 'create-unassigned', turn, {
    action: 'create',
    title: '前端 P1：稍后分派',
    autoDispatch: false,
  })
  assert.equal(created.dispatch.attempted, false)
  assert.equal(created.dispatch.ok, false)
  assert.equal(created.dispatch.reason, 'auto_dispatch_disabled')
  let task = service.state.tasks.find(item => item.id === created.taskId)
  assert.equal(task.assignments.length, 0)
  const dispatched = await primaryTool(service, 'dispatch-later', turn, {
    action: 'dispatch',
    taskId: task.id,
    seatId: seatF,
    text: '创建后再分派',
  })
  assert.equal(dispatched.queued, false)
  task = service.state.tasks.find(item => item.id === created.taskId)
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatF)
  assert.equal(bridge.followups.length, 1)
  const message = service.state.messages[dispatched.messageId]
  assert.equal(service.state.chains[message.chainId].rootKind, 'agent')
})

test('primary create keeps the task and reports dependency_unmet when auto-dispatch cannot start', async () => {
  const { service, bridge, owner } = await setup()
  const base = await owner('task.create', { title: '基础任务' })
  const beforeMessages = Object.keys(service.state.messages).length
  const beforeChains = Object.keys(service.state.chains).length
  const turn = await directPrimaryTurn(service, 1)
  const result = await primaryTool(service, 'create-dependent', turn, {
    action: 'create',
    title: '后端 P0：依赖未满足时只创建',
    dependencies: [base.taskId],
  })
  assert.equal(result.dispatch.ok, false)
  assert.equal(result.dispatch.error.code, 'dependency_unmet')
  assert.equal(result.version, 1)
  const task = service.state.tasks.find(item => item.id === result.taskId)
  assert.equal(task.assignments.length, 0)
  assert.equal(Object.keys(service.state.messages).length, beforeMessages)
  assert.equal(Object.keys(service.state.chains).length, beforeChains)
  assert.equal(bridge.followups.length, 0)
})

test('a primary cannot infer its own seat and matrix_send still requires a Matrix chain', async () => {
  const { service, seatF } = await setup()
  const turn = await directPrimaryTurn(service, 1)
  const created = await primaryTool(service, 'create-self-label', turn, {
    action: 'create',
    title: '主控：不应自动派给自己',
  })
  assert.equal(created.dispatch.attempted, false)
  assert.equal(created.dispatch.ok, false)
  assert.equal(created.dispatch.reason, 'no_matching_seat')
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-p', callId: 'send-without-anchor', turn, name: 'matrix_send',
      args: { targetSeatId: seatF, text: 'not allowed' },
    }),
    error => error.code === 'no_active_chain',
  )
})

test('owner task.create(seatId) creates and dispatches through one command', async () => {
  const { service, bridge, owner, seatF } = await setup()
  const seat = service.state.seats.find(item => item.id === seatF)
  const result = await owner('task.create', {
    title: 'owner 创建并分派',
    description: 'combined owner command',
    seatId: seatF,
    text: '请前端处理这个组合命令任务',
  }, {
    matrixRevision: service.state.matrix.revision,
    bindingEpoch: seat.bindingEpoch,
  })
  assert.equal(result.version, 2)
  assert.equal(result.dispatch.seatId, seatF)
  assert.equal(result.dispatch.version, 2)
  const task = service.state.tasks.find(item => item.id === result.taskId)
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatF)
  const message = service.state.messages[result.dispatch.messageId]
  assert.equal(message.origin, 'human')
  assert.equal(message.targetSeatId, seatF)
  assert.equal(message.taskId, task.id)
  assert.equal(bridge.prompts.length, 1)
})

test('owner task.create(seatId) rejects unmet dependencies or an unbound seat without creating a task', async () => {
  const { service, bridge, owner, seatB, seatU } = await setup()
  const base = await owner('task.create', { title: 'owner 基础任务' })
  const count = service.state.tasks.length
  const seatBU = service.state.seats.find(item => item.id === seatB)
  await assert.rejects(
    owner('task.create', {
      title: 'owner 依赖未满足',
      dependencies: [base.taskId],
      seatId: seatB,
    }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seatBU.bindingEpoch }),
    error => error.code === 'dependency_unmet',
  )
  await assert.rejects(
    owner('task.create', {
      title: 'owner 未绑定席位',
      seatId: seatU,
    }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 }),
    error => error.code === 'seat_not_bound',
  )
  assert.equal(service.state.tasks.length, count)
  assert.equal(bridge.prompts.length, 0)
})
