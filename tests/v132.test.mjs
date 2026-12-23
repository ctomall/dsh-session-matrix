import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v132-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
  }
  addSession(sessionId) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd: '/tmp/matrix-test',
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async promptHuman(sessionId, text, requestId) { this.prompts.push({ sessionId, text, requestId }); return { accepted: true } }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession() { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
}

async function setup() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => Date.now() })
  await service.init()
  for (const suffix of ['p', 'm', 'm2', 'r']) bridge.addSession(`session-${suffix}`)
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Alert Cleanup' })
  const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner('seat.create', { label: 'Member' })).seatId
  const seatM2 = (await owner('seat.create', { label: 'Member 2' })).seatId
  const seatR = (await owner('seat.create', { label: 'Review' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatM, 'session-m'], [seatM2, 'session-m2'], [seatR, 'session-r']]) {
    await owner('binding.bind', { seatId, sessionId }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  }
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  return { service, bridge, store, owner, seatP, seatM, seatM2, seatR }
}

async function createExecutingTask({ service, owner, seatM, title = '带告警任务' }) {
  await owner('task.timeouts.set', { queuedMs: 0, startedMs: 0, executingMs: 0 }, {})
  const created = await owner('task.create', { title })
  const task = service.state.tasks.find(item => item.id === created.taskId)
  const seat = service.state.seats.find(item => item.id === seatM)
  const dispatched = await owner('task.dispatch', {
    taskId: task.id, seatId: seatM, text: 'timed work',
  }, { bindingEpoch: seat.bindingEpoch, taskVersion: task.version })
  const message = service.state.messages[dispatched.messageId]
  const dsh = {
    id: `dsh-${message.id}`, role: 'user', content: [{ type: 'text', text: message.text }],
    source: { kind: 'user', rpcId: message.deliveryId },
  }
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', dsh, 1)
  await service.handleInboxInserted('session-m', dsh)
  await service.handleInboxClaimed('session-m', dsh, 1)
  await service.handleUserMessage('session-m', dsh, 50)
  const scan = await owner('task.timeouts.scan', {}, {})
  assert.equal(scan.count, 1)
  assert.equal(task.alerts.length, 1)
  assert.equal(task.alerts[0].kind, 'executing')
  return task
}

test('owner acceptance clears timeout alerts from the active assignment', async () => {
  const { service, owner, seatM } = await setup()
  const task = await createExecutingTask({ service, owner, seatM })
  await owner('task.accept', { taskId: task.id, version: task.version })
  assert.equal(task.acceptance, 'accepted')
  assert.deepEqual(task.alerts, [])
})

test('reviewer acceptance clears timeout alerts from the reviewed task', async () => {
  const { service, owner, seatM } = await setup()
  const task = await createExecutingTask({ service, owner, seatM, title: '评审席验收清理告警' })
  await owner('task.update', { taskId: task.id, status: 'review', version: task.version })
  const current = service.state.tasks.find(item => item.id === task.id)
  const accepted = await service.executeAgentTool({
    sessionId: 'session-r', callId: 'v132-reviewer-accept', turn: 1, name: 'matrix_task',
    args: { action: 'accept', taskId: task.id, taskVersion: current.version },
  })
  assert.equal(accepted.result.acceptedBy, 'reviewer')
  assert.equal(task.acceptance, 'accepted')
  assert.deepEqual(task.alerts, [])
})

test('reassigning a task clears alerts owned by the replaced assignment', async () => {
  const { service, owner, seatM, seatM2 } = await setup()
  const task = await createExecutingTask({ service, owner, seatM, title: '重派清理旧告警' })
  const expectedTarget = service.state.seats.find(item => item.id === seatM2)
  await owner('task.reassign', { taskId: task.id, seatId: seatM2, text: 'replacement' }, {
    bindingEpoch: expectedTarget.bindingEpoch, taskVersion: task.version,
  })
  assert.equal(task.assignments.filter(assignment => !assignment.supersededAt).length, 1)
  assert.equal(task.assignments.filter(assignment => !assignment.supersededAt)[0].seatId, seatM2)
  assert.deepEqual(task.alerts, [])
})

test('splitting a task clears legacy alerts from the parent container', async () => {
  const { service, owner, seatM } = await setup()
  const task = await createExecutingTask({ service, owner, seatM, title: '拆分清理父任务告警' })
  await owner('task.split', {
    taskId: task.id,
    subtasks: [{ title: '拆分告警子任务 A' }, { title: '拆分告警子任务 B' }],
  })
  assert.equal(service._subtasksOf(task.id).length, 2)
  assert.deepEqual(task.alerts, [])
})

test('init migration clears terminal and superseded-assignment alerts but keeps active-work alerts', async () => {
  const { service, owner, bridge } = await setup()
  const createTask = async title => owner('task.create', { title }).then(created => service.state.tasks.find(item => item.id === created.taskId))
  const accepted = await createTask('已验收旧告警')
  accepted.acceptance = 'accepted'
  accepted.acceptedBy = 'reviewer'
  accepted.acceptedAt = new Date().toISOString()
  accepted.alerts = [{ key: 'old-accepted:executing', kind: 'executing', assignmentId: 'old-accepted' }]
  const done = await createTask('已完成旧告警')
  done.status = 'done'
  done.alerts = [{ key: 'old-done:queued', kind: 'queued', assignmentId: 'old-done' }]
  const cancelled = await createTask('已取消旧告警')
  cancelled.status = 'cancelled'
  cancelled.alerts = [{ key: 'old-cancelled:started', kind: 'started', assignmentId: 'old-cancelled' }]
  const superseded = await createTask('旧指派告警')
  superseded.assignments = [{ id: 'superseded-assign', seatId: service.state.seats[1].id, supersededAt: new Date().toISOString() }]
  superseded.alerts = [{ key: 'superseded-assign:executing', kind: 'executing', assignmentId: 'superseded-assign' }]
  const active = await createTask('仍在进行告警')
  active.assignments = [{ id: 'active-assign', seatId: service.state.seats[1].id }]
  active.alerts = [{ key: 'active-assign:executing', kind: 'executing', assignmentId: 'active-assign' }]

  const reloaded = new MatrixService({ store: new MemoryStore(structuredClone(service.state)), bridge, clock: () => Date.now() })
  await reloaded.init()
  const byId = id => reloaded.state.tasks.find(item => item.id === id)
  assert.deepEqual(byId(accepted.id).alerts, [])
  assert.deepEqual(byId(done.id).alerts, [])
  assert.deepEqual(byId(cancelled.id).alerts, [])
  assert.deepEqual(byId(superseded.id).alerts, [])
  assert.equal(byId(active.id).alerts.length, 1)
  assert.equal(byId(active.id).alerts[0].assignmentId, 'active-assign')
})
