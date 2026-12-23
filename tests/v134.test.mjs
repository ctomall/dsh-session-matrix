import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v134-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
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
  await owner('matrix.create', { name: 'Acceptance Completion' })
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
  await owner('reviewer.set', { seatId: seatR }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  return { service, bridge, store, owner, seatP, seatM, seatM2, seatR }
}

const taskById = (service, id) => service.state.tasks.find(task => task.id === id)

test('owner acceptance moves a reviewed task into done', async () => {
  const { service, owner } = await setup()
  const created = await owner('task.create', { title: '人工验收后完成' })
  const task = taskById(service, created.taskId)
  await owner('task.update', { taskId: task.id, status: 'review', version: task.version })
  const accepted = await owner('task.accept', { taskId: task.id, version: task.version })
  assert.equal(accepted.acceptance, 'accepted')
  assert.equal(task.acceptance, 'accepted')
  assert.equal(task.acceptedBy, 'owner')
  assert.equal(task.status, 'done')
})

test('reviewer acceptance moves the reviewed task into done', async () => {
  const { service, owner, seatR } = await setup()
  const created = await owner('task.create', { title: '评审席验收后完成' })
  const task = taskById(service, created.taskId)
  await owner('task.update', { taskId: task.id, status: 'review', version: task.version })
  const current = taskById(service, task.id)
  const accepted = await service.executeAgentTool({
    sessionId: 'session-r', callId: 'v134-reviewer-accept', turn: 1, name: 'matrix_task',
    args: { action: 'accept', taskId: task.id, taskVersion: current.version },
  })
  assert.equal(accepted.result.acceptance, 'accepted')
  assert.equal(accepted.result.acceptedBy, 'reviewer')
  assert.equal(accepted.result.status, 'done')
  assert.equal(current.status, 'done')
  assert.equal(current.acceptedBySeatId, seatR)
})

test('acceptance through the generic update command cannot leave an accepted task in review', async () => {
  const { service, owner } = await setup()
  const created = await owner('task.create', { title: '通用更新验收' })
  const task = taskById(service, created.taskId)
  await owner('task.update', { taskId: task.id, status: 'review', version: task.version })
  const accepted = await owner('task.update', {
    taskId: task.id, status: 'review', acceptance: 'accepted', version: task.version,
  })
  assert.equal(accepted.acceptance, 'accepted')
  assert.equal(accepted.status, 'done')
  assert.equal(task.status, 'done')
  const changed = await owner('task.update', {
    taskId: task.id, status: 'review', version: task.version,
  })
  assert.equal(changed.acceptance, 'accepted')
  assert.equal(changed.status, 'done')
  assert.equal(task.status, 'done')
})

test('reassigning an accepted task reopens it for a new acceptance', async () => {
  const { service, owner, seatM, seatM2 } = await setup()
  const created = await owner('task.create', { title: '验收后重派' })
  const task = taskById(service, created.taskId)
  await owner('task.dispatch', { taskId: task.id, seatId: seatM, text: 'first pass' }, {
    bindingEpoch: service.state.seats.find(seat => seat.id === seatM).bindingEpoch,
    taskVersion: task.version,
  })
  await owner('task.accept', { taskId: task.id, version: task.version })
  assert.equal(task.status, 'done')
  const expectedTarget = service.state.seats.find(seat => seat.id === seatM2)
  const reassigned = await owner('task.reassign', {
    taskId: task.id, seatId: seatM2, text: 'second pass',
  }, { bindingEpoch: expectedTarget.bindingEpoch, taskVersion: task.version })
  assert.equal(reassigned.taskId, task.id)
  assert.equal(task.acceptance, 'pending')
  assert.equal(task.status, 'in_progress')
  assert.ok(task.acceptanceHistory.some(entry => entry.acceptance === 'accepted' && entry.reason === 'reassigned'))
})

test('init migration completes historically accepted tasks but preserves cancelled tasks', async () => {
  const { service, owner, bridge } = await setup()
  const createTask = async title => taskById(service, (await owner('task.create', { title })).taskId)
  const acceptedReview = await createTask('历史上已验收但仍在待复核')
  acceptedReview.status = 'review'
  acceptedReview.acceptance = 'accepted'
  acceptedReview.acceptedBy = 'reviewer'
  acceptedReview.acceptedAt = '2026-12-19T06:34:54.102Z'
  acceptedReview.version = 9
  const acceptedOpen = await createTask('历史上已验收但仍待处理')
  acceptedOpen.status = 'open'
  acceptedOpen.acceptance = 'accepted'
  acceptedOpen.acceptedBy = 'owner'
  acceptedOpen.version = 3
  const acceptedCancelled = await createTask('已验收后取消')
  acceptedCancelled.status = 'cancelled'
  acceptedCancelled.acceptance = 'accepted'
  acceptedCancelled.version = 2
  const alreadyDone = await createTask('已经完成')
  alreadyDone.status = 'done'
  alreadyDone.acceptance = 'accepted'
  alreadyDone.version = 4
  const pendingReview = await createTask('仅待复核未验收')
  pendingReview.status = 'review'
  pendingReview.acceptance = 'pending'
  pendingReview.version = 5

  const reloaded = new MatrixService({
    store: new MemoryStore(structuredClone(service.state)), bridge, clock: () => Date.now(),
  })
  await reloaded.init()
  const byId = id => reloaded.state.tasks.find(task => task.id === id)
  assert.equal(byId(acceptedReview.id).status, 'done')
  assert.equal(byId(acceptedReview.id).acceptance, 'accepted')
  assert.equal(byId(acceptedReview.id).version, 10)
  assert.equal(byId(acceptedOpen.id).status, 'done')
  assert.equal(byId(acceptedOpen.id).version, 4)
  assert.equal(byId(acceptedCancelled.id).status, 'cancelled')
  assert.equal(byId(alreadyDone.id).version, 4)
  assert.equal(byId(pendingReview.id).status, 'review')
  assert.equal(byId(pendingReview.id).acceptance, 'pending')
  const migrationAudits = reloaded.state.audit.filter(entry =>
    entry.kind === 'task.completed' && entry.data?.via === 'acceptance_migration')
  assert.deepEqual(migrationAudits.map(entry => entry.data.taskId).sort(), [acceptedReview.id, acceptedOpen.id].sort())
})
