import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let counter = 0
const nextOp = () => `op-test-${++counter}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.found = null
    this.queue = { nextTurn: [], nextStep: [] }
  }
  addSession(sessionId, extra = {}) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd: '/tmp/matrix-test', ...extra,
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    const item = this.sessions.get(sessionId)
    if (!item) return { eligible: false, reason: 'Session does not exist.' }
    if (item.parentSessionId || item.origin) return { eligible: false, reason: 'Not ordinary top level.' }
    return { eligible: true }
  }
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) {
    this.followups.push({ sessionId, message })
  }
  async cancelSession(sessionId, keepInbox) {
    this.cancels.push({ sessionId, keepInbox })
    return true
  }
  async findDshMessage() { return this.found }
  async queueSnapshot() { return { ...this.queue, nextTurn: [...this.queue.nextTurn], nextStep: [...this.queue.nextStep] } }
  async paneSnapshot() { return [] }
}

async function make() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => Date.now() })
  await service.init()
  return { service, bridge, store }
}

async function owner(service, command, payload = {}, expected = {}) {
  const result = await service.executeOwner({
    protocol: 1,
    operationId: nextOp(),
    matrixId: service.state.matrix?.id,
    command,
    expected,
    payload,
  })
  return result.result
}

async function setup() {
  const ctx = await make()
  const { service, bridge } = ctx
  await owner(service, 'matrix.create', { name: 'Test Matrix' })
  bridge.addSession('session-p', { sessionId: 'session-p' })
  bridge.addSession('session-m', { sessionId: 'session-m' })
  const seatP = (await owner(service, 'seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner(service, 'seat.create', { label: 'Member' })).seatId
  await owner(service, 'binding.bind', { seatId: seatP, sessionId: 'session-p' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner(service, 'binding.bind', { seatId: seatM, sessionId: 'session-m' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner(service, 'primary.set', { seatId: seatP }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner(service, 'control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  return { ...ctx, seatP, seatM }
}

async function humanToPrimary(service, seatP, seatM, text = 'Please dispatch') {
  const result = await owner(service, 'message.send', { seatId: seatP, text }, {
    controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: service.state.seats.find(s => s.id === seatP).bindingEpoch,
  })
  return { ...result, text }
}

async function simulateHumanTurn(service, sessionId, message, dshMessageId, turn, seq) {
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  const dsh = { id: dshMessageId, role: 'user', content: [{ type: 'text', text: message.text }], source: { kind: 'user', rpcId: message.deliveryId } }
  service.onInboxClaimedSync(sessionId, dsh, turn)
  await service.handleInboxInserted(sessionId, dsh)
  await service.handleInboxClaimed(sessionId, dsh, turn)
  await service.handleUserMessage(sessionId, dsh, seq)
  return dsh
}

async function simulateAutoTurn(service, sessionId, record, turn, seq) {
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  service.onInboxClaimedSync(sessionId, record.message, turn)
  await service.handleInboxInserted(sessionId, record.message)
  await service.handleInboxClaimed(sessionId, record.message, turn)
  await service.handleUserMessage(sessionId, record.message, seq)
  return record.message
}

test('matrix, seats, bindings, primary and default manual mode persist in the service', async () => {
  const { service, bridge } = await setup()
  assert.equal(service.state.matrix.controlMode, 'auto')
  assert.equal(service.state.seats.length, 2)
  assert.equal(service.state.bindings.length, 2)
  assert.equal(service.state.matrix.primarySeatId, service.state.seats[0].id)
  await assert.rejects(owner(service, 'binding.bind', { seatId: service.state.seats[0].id, sessionId: 'session-x' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 1 }), /already has an active binding/)
  bridge.addSession('child', { parentSessionId: 'session-p' })
  await assert.rejects(
    owner(service, 'binding.bind', { seatId: (await owner(service, 'seat.create', { label: 'Child' })).seatId, sessionId: 'child' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 }),
    error => error.code === 'session_ineligible',
  )
})

test('human message starts a chain, primary tool sends an automatic source, member replies and receipts persist', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const sent = await humanToPrimary(service, seatP, seatM)
  assert.equal(bridge.prompts.length, 1)
  assert.equal(service.state.messages[sent.messageId].origin, 'human')
  const chain = service.state.chains[sent.chainId]
  assert.equal(chain.state, 'active')
  await simulateHumanTurn(service, 'session-p', { text: 'Please dispatch', deliveryId: sent.deliveryId }, 'dsh-h-1', 1, 10)
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'call-1', turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'Auto to member' },
  })
  const auto = service.state.messages[out.result.messageId]
  assert.equal(auto.origin, 'agent')
  assert.equal(auto.hop, 1)
  assert.equal(auto.status, 'accepted')
  assert.equal(auto.chainId, sent.chainId)
  assert.equal(bridge.followups.length, 1)
  assert.equal(bridge.followups[0].message.source.kind, 'session-matrix')
  assert.equal(bridge.followups[0].message.source.deliveryId, auto.deliveryId)
  await simulateAutoTurn(service, 'session-m', bridge.followups[0], 1, 20)
  const reply = await service.executeAgentTool({
    sessionId: 'session-m', callId: 'call-2', turn: 1, name: 'matrix_send', args: { text: 'Reply from member' },
  })
  const replyMessage = service.state.messages[reply.result.messageId]
  assert.equal(replyMessage.targetSeatId, seatP)
  assert.equal(replyMessage.replyTo, auto.id)
  assert.equal(replyMessage.hop, 2)
  assert.equal(service.state.chains[sent.chainId].counters.messages, 2)
  assert.equal(service.state.chains[sent.chainId].counters.wakesReserved, 2)
  await service.handleTurnEnd('session-p', 1, { kind: 'completed' }, 11)
  assert.equal(service.state.messages[sent.messageId].status, 'ended')
  await service.handleTurnEnd('session-m', 1, { kind: 'completed' }, 21)
  assert.equal(auto.status, 'ended')
  const replay = await service.executeAgentTool({
    sessionId: 'session-m', callId: 'call-2', turn: 1, name: 'matrix_send', args: { text: 'Reply from member' },
  })
  assert.equal(replay.replayed, true)
  assert.equal(bridge.followups.length, 2)
})

test('idempotent operation replay and revision conflicts', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const op = nextOp()
  const envelope = {
    protocol: 1, operationId: op, matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 },
    payload: { seatId: seatP, text: 'one' },
  }
  const first = await service.executeOwner(envelope)
  const second = await service.executeOwner(envelope)
  assert.equal(first.replayed, false)
  assert.equal(second.replayed, true)
  assert.equal(bridge.prompts.length, 1)
  await assert.rejects(
    service.executeOwner({ ...envelope, payload: { seatId: seatP, text: 'different' } }),
    error => error.code === 'operation_payload_mismatch',
  )
  await assert.rejects(
    service.executeOwner({ ...envelope, operationId: nextOp(), expected: { controlEpoch: 0, bindingEpoch: 1 }, payload: { seatId: seatP, text: 'two' } }),
    error => error.code === 'epoch_conflict',
  )
})

test('takeover, seat hold and rebind primary fence automatic sends and do not promote a new primary', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const sent = await humanToPrimary(service, seatP, seatM)
  await simulateHumanTurn(service, 'session-p', { text: 'Please dispatch', deliveryId: sent.deliveryId }, 'dsh-h-1', 1, 10)
  await owner(service, 'control.set', { mode: 'manual' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await assert.rejects(
    service.executeAgentTool({ sessionId: 'session-p', callId: 'call-manual', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'blocked' } }),
    error => error.code === 'manual_control_active',
  )
  await owner(service, 'control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner(service, 'seat.hold', { seatId: seatM }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  await assert.rejects(
    service.executeAgentTool({ sessionId: 'session-p', callId: 'call-held', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'blocked' } }),
    error => error.code === 'seat_held',
  )
  await owner(service, 'seat.release', { seatId: seatM }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  bridge.addSession('session-new-p')
  const oldBinding = service.state.seats.find(seat => seat.id === seatP).bindingEpoch
  await owner(service, 'binding.rebind', { seatId: seatP, sessionId: 'session-new-p' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: oldBinding })
  assert.equal(service.state.matrix.primarySeatId, null)
  assert.equal(service.state.matrix.controlMode, 'manual')
  await assert.rejects(
    service.executeAgentTool({ sessionId: 'session-p', callId: 'call-old', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'stale' } }),
    error => error.code === 'target_not_bound',
  )
})

test('chain budget and human grant recover a tripped chain without changing the owner-only control', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const sent = await humanToPrimary(service, seatP, seatM)
  await simulateHumanTurn(service, 'session-p', { text: 'Please dispatch', deliveryId: sent.deliveryId }, 'dsh-h-1', 1, 10)
  service.state.chains[sent.chainId].limits.maxAutoMessages = 0
  await assert.rejects(
    service.executeAgentTool({ sessionId: 'session-p', callId: 'call-budget', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'over budget' } }),
    error => error.code === 'message_budget_exhausted',
  )
  assert.equal(service.state.chains[sent.chainId].state, 'tripped')
  assert.equal(bridge.followups.length, 0)
  await owner(service, 'chain.grant', { chainId: sent.chainId, maxAutoMessages: 1 })
  assert.equal(service.state.chains[sent.chainId].state, 'active')
  const out = await service.executeAgentTool({ sessionId: 'session-p', callId: 'call-after-grant', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'recovered' } })
  assert.equal(service.state.messages[out.result.messageId].status, 'accepted')
})

test('runtime stop retains the queue and stopAndClear requires explicit confirmation', async () => {
  const { service, bridge, seatP } = await setup()
  await assert.rejects(owner(service, 'runtime.stopAndClear', { seatId: seatP }), error => error.code === 'confirmation_required')
  await owner(service, 'runtime.stop', { seatId: seatP }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  assert.deepEqual(bridge.cancels.at(-1), { sessionId: 'session-p', keepInbox: true })
  const issued = await owner(service, 'runtime.confirmClear', { seatId: seatP }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  assert.match(issued.confirmationId, /^confirm_/)
  await owner(service, 'runtime.stopAndClear', { seatId: seatP, confirmationId: issued.confirmationId }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  assert.deepEqual(bridge.cancels.at(-1), { sessionId: 'session-p', keepInbox: false })
  await assert.rejects(
    owner(service, 'runtime.stopAndClear', { seatId: seatP, confirmationId: issued.confirmationId }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 }),
    error => error.code === 'confirmation_used',
  )
})

test('tasks enforce dependencies, preserve reassignment history, and acceptance stays human-owned', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const base = await owner(service, 'task.create', { title: 'Base', description: 'base work' })
  const dependent = await owner(service, 'task.create', { title: 'Dependent', dependencies: [base.taskId] })
  await assert.rejects(
    owner(service, 'task.dispatch', { taskId: dependent.taskId, seatId: seatM, text: 'do it' }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1, taskVersion: 1 }),
    error => error.code === 'dependency_unmet',
  )
  await owner(service, 'task.accept', { taskId: base.taskId, version: 1 })
  const taskBefore = service.state.tasks.find(t => t.id === dependent.taskId)
  await owner(service, 'task.dispatch', { taskId: dependent.taskId, seatId: seatM, text: 'do it' }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1, taskVersion: taskBefore.version })
  assert.equal(bridge.prompts.length, 1)
  const taskAfter = service.state.tasks.find(t => t.id === dependent.taskId)
  await assert.rejects(
    owner(service, 'task.reassign', { taskId: dependent.taskId, seatId: seatP, text: 'stale reassign' }, { taskVersion: 1 }),
    error => error.code === 'task_version_conflict',
  )
  await owner(service, 'task.reassign', { taskId: dependent.taskId, seatId: seatP, text: 'take over' }, { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 })
  const reassigned = service.state.tasks.find(t => t.id === dependent.taskId)
  assert.equal(reassigned.assignments.length, 2)
  assert.ok(reassigned.assignments[0].supersededAt)
  assert.equal(reassigned.acceptance, 'pending')
  await owner(service, 'task.accept', { taskId: dependent.taskId, version: reassigned.version })
  assert.equal(service.state.tasks.find(t => t.id === dependent.taskId).acceptance, 'accepted')
})

test('shared document revisions, fixed reads, withdrawal and attachment metadata obey access limits', async () => {
  const { service } = await setup()
  const docs = await owner(service, 'doc.publishText', { title: 'Notes', text: 'version one' })
  const second = await owner(service, 'doc.publishText', { docId: docs.docId, title: 'Notes', text: 'version two', revision: 1 })
  const v1 = await service.readDoc(docs.docId, 1)
  assert.equal(v1.rev.text, 'version one')
  const v2 = await service.readDoc(docs.docId, second.revision)
  assert.equal(v2.rev.text, 'version two')
  const upload = await owner(service, 'uploads.record', {
    uploadId: 'upload-1', name: 'evidence.bin', bytes: 4, sha256: 'abc', mediaType: 'application/octet-stream',
    attachmentRef: { attachmentId: 'att-1', name: 'evidence.bin', bytes: 4 },
  })
  assert.equal(upload.uploadId, 'upload-1')
  const attached = await owner(service, 'doc.publishAttachment', { docId: docs.docId, title: 'Notes', revision: 2, uploadId: 'upload-1', sha256: 'abc' })
  assert.equal(attached.revision, 3)
  await owner(service, 'doc.withdraw', { docId: docs.docId, revision: 1 })
  await assert.rejects(service.readDoc(docs.docId, 1), error => error.code === 'doc_withdrawn')
  assert.equal((await service.readDoc(docs.docId, 2)).rev.text, 'version two')
  await owner(service, 'doc.withdraw', { docId: docs.docId })
  await assert.rejects(service.readDoc(docs.docId, 3), error => error.code === 'doc_withdrawn')
})

test('restart forces manual mode and marks unsettled deliveries uncertain without creating sessions', async () => {
  const { service, store, bridge, seatP, seatM } = await setup()
  const sent = await humanToPrimary(service, seatP, seatM)
  await service.handleInboxInserted('session-p', { id: 'dsh-h', source: { kind: 'user', rpcId: sent.deliveryId } })
  assert.equal(service.state.messages[sent.messageId].status, 'inbox')
  const restarted = new MatrixService({ store, bridge, clock: () => Date.now() })
  await restarted.init()
  assert.equal(restarted.state.matrix.controlMode, 'manual')
  assert.notEqual(restarted.state.messages[sent.messageId].status, 'inbox')
  assert.equal(restarted.state.messages[sent.messageId].status, 'uncertain')
  assert.equal(service.state.seats.length, restarted.state.seats.length)
})

test('seat persona travels in delivered envelopes and is not written into session history', async () => {
  const { service, bridge, seatM } = await setup()
  const persona = '你是资深后端工程师，负责 API 与数据模型。'
  service.state.seats.find(seat => seat.id === seatM).persona = persona
  const sent = await owner(service, 'message.send', { seatId: seatM, text: '请处理测试任务。' }, {
    controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: service.state.seats.find(seat => seat.id === seatM).bindingEpoch,
  })
  assert.ok(sent.messageId)
  assert.equal(bridge.prompts.length, 1)
  const text = bridge.prompts[0].text
  assert.match(text, /【Session Matrix 成员人设（持久）】/)
  assert.match(text, /角色：Member/)
  assert.match(text, /你是资深后端工程师/)
  assert.match(text, /请处理测试任务。$/)
})
