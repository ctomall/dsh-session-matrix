import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v122-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.queue = { nextTurn: [], nextStep: [] }
    this.onFollowup = null
  }
  addSession(sessionId, extra = {}) {
    this.sessions.set(sessionId, { sessionId, running: false, agentAvailable: true, blank: false, parentSessionId: null, origin: null, ...extra })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    const item = this.sessions.get(sessionId)
    if (!item) return { eligible: false }
    if (item.parentSessionId || item.origin) return { eligible: false }
    return { eligible: true }
  }
  async promptHuman(sessionId, text, requestId) { this.prompts.push({ sessionId, text, requestId }); return { accepted: true } }
  async followupAuto(sessionId, message) {
    if (this.onFollowup) await this.onFollowup(sessionId, message)
    this.followups.push({ sessionId, message })
  }
  async cancelSession(sessionId, keepInbox) { this.cancels.push({ sessionId, keepInbox }); return true }
  async findDshMessage() { return null }
  async queueSnapshot() { return { ...this.queue, nextTurn: [...this.queue.nextTurn], nextStep: [...this.queue.nextStep], agentStatus: 'idle' } }
}

class FailingStore extends MemoryStore {
  constructor() {
    super()
    this.failWhen = null
  }
  async save(value) {
    if (this.failWhen?.(value)) throw new Error('simulated persistence failure')
    return super.save(value)
  }
}

async function setup({ store = new MemoryStore(), clock = () => Date.now(), extraSessions = ['p2'] } = {}) {
  const bridge = new FakeBridge()
  const service = new MatrixService({ store, bridge, clock })
  await service.init()
  for (const suffix of ['p', 'm', 'm2', ...extraSessions]) bridge.addSession(`session-${suffix}`)
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Queue reliability' })
  const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner('seat.create', { label: 'Member' })).seatId
  const seatM2 = (await owner('seat.create', { label: 'Member 2' })).seatId
  await owner('binding.bind', { seatId: seatP, sessionId: 'session-p' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('binding.bind', { seatId: seatM, sessionId: 'session-m' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('binding.bind', { seatId: seatM2, sessionId: 'session-m2' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('primary.set', { seatId: seatP }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner('control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  return { service, bridge, store, owner, seatP, seatM, seatM2 }
}

async function sendHuman(service, seatId, text) {
  const seat = service.state.seats.find(item => item.id === seatId)
  return (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch },
    payload: { seatId, text },
  })).result
}

function humanDshMessage(message, id = `dsh-${message.id}`) {
  return { id, role: 'user', content: [{ type: 'text', text: message.text }], source: { kind: 'user', rpcId: message.deliveryId } }
}

async function enterPrimaryTurn(service, message, turn = 1) {
  service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn } })
  const dsh = humanDshMessage(message)
  service.onInboxClaimedSync('session-p', dsh, turn)
  await service.handleInboxInserted('session-p', dsh)
  await service.handleInboxClaimed('session-p', dsh, turn)
  await service.handleUserMessage('session-p', dsh, 10)
}

async function createAuto(service, bridge, seatM, text = 'auto') {
  const primaryMessage = await sendHuman(service, service.state.matrix.primarySeatId, 'dispatch')
  await enterPrimaryTurn(service, primaryMessage, 1)
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-auto-${++sequence}`, turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text },
  })
  return { primaryMessage, auto: service.state.messages[out.result.messageId], followup: bridge.followups.at(-1) }
}

async function queueAuto(service, bridge, seatM, text = 'queued') {
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-queue-${++sequence}`, turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text },
  })
  return service.state.messages[out.result.messageId]
}

async function settleAuto(service, bridge, followup, seq = 20) {
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxInserted('session-m', followup.message)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  await service.handleUserMessage('session-m', followup.message, seq)
  await service.handleTurnEnd('session-m', 1, { kind: 'completed' }, seq + 1)
}

async function freezeQueueByManual(service, owner, bridge, auto1, followup) {
  await owner('control.set', { mode: 'manual' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await settleAuto(service, bridge, followup)
  const result = await owner('control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  assert.equal(result.queuedReleased, 0)
  return result
}

test('holding the sending primary freezes its waiting message; releasing the seat and enabling auto still do not deliver it', async () => {
  const { service, bridge, owner, seatP, seatM } = await setup()
  const { auto, followup } = await createAuto(service, bridge, seatM)
  const queued = await queueAuto(service, bridge, seatM, 'sender-held')
  assert.equal(queued.status, 'queued')
  assert.equal(bridge.followups.length, 1)

  await owner('seat.hold', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: service.state.seats.find(seat => seat.id === seatP).bindingEpoch,
  })
  assert.equal(queued.requiresManualRelease, true)
  await settleAuto(service, bridge, followup)
  const drained = await service.drainQueues()
  assert.equal(drained.released, 0)
  assert.equal(bridge.followups.length, 1, 'a held sender must not produce an external followup')
  assert.equal(queued.status, 'queued')
  await assert.rejects(owner('queue.release', { messageId: queued.id }, { controlEpoch: service.state.matrix.controlEpoch }), error => error.code === 'seat_held')
  assert.equal(bridge.followups.length, 1)

  await owner('seat.release', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: service.state.seats.find(seat => seat.id === seatP).bindingEpoch,
  })
  const stillFrozen = await service.drainQueues()
  assert.equal(stillFrozen.released, 0)
  assert.equal(bridge.followups.length, 1, 'releasing the seat must not release the old queue implicitly')
  assert.equal(queued.requiresManualRelease, true)

  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  const released = await owner('queue.release', { messageId: queued.id }, expected)
  assert.equal(released.released, true)
  assert.equal(queued.status, 'accepted')
  assert.equal(bridge.followups.length, 2)
  assert.ok(queued.evidence.some(item => item.kind === 'queue_manually_released'))
  assert.ok(queued.evidence.some(item => item.kind === 'queue_released'))
  assert.equal(auto.status, 'ended')
})

test('holding the target seat also blocks per-item release until the seat is released and the owner explicitly re-authorizes', async () => {
  const { service, bridge, owner, seatM } = await setup()
  const { followup } = await createAuto(service, bridge, seatM)
  const queued = await queueAuto(service, bridge, seatM, 'target-held')
  assert.equal(queued.status, 'queued')
  await owner('seat.hold', { seatId: seatM }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: service.state.seats.find(seat => seat.id === seatM).bindingEpoch,
  })
  await settleAuto(service, bridge, followup)
  assert.equal((await service.drainQueues()).released, 0)
  assert.equal(bridge.followups.length, 1)
  await assert.rejects(owner('queue.release', { messageId: queued.id }, { controlEpoch: service.state.matrix.controlEpoch }), error => error.code === 'seat_held')
  assert.equal(bridge.followups.length, 1)
  await owner('seat.release', { seatId: seatM }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: service.state.seats.find(seat => seat.id === seatM).bindingEpoch,
  })
  assert.equal((await service.drainQueues()).released, 0)
  assert.equal(bridge.followups.length, 1)
  await owner('queue.release', { messageId: queued.id }, { controlEpoch: service.state.matrix.controlEpoch })
  assert.equal(queued.status, 'accepted')
  assert.equal(bridge.followups.length, 2)
})

test('enabling auto after takeover or restart keeps frozen items queued; per-item release is FIFO and leaves the rest frozen', async () => {
  const { service, bridge, store, owner, seatM } = await setup()
  const { followup } = await createAuto(service, bridge, seatM)
  const firstQueued = await queueAuto(service, bridge, seatM, 'queue-one')
  const secondQueued = await queueAuto(service, bridge, seatM, 'queue-two')
  assert.equal(firstQueued.status, 'queued')
  assert.equal(secondQueued.status, 'queued')
  await freezeQueueByManual(service, owner, bridge, null, followup)
  assert.equal(firstQueued.requiresManualRelease, true)
  assert.equal(secondQueued.requiresManualRelease, true)
  assert.equal((await service.drainQueues()).released, 0)
  assert.equal(bridge.followups.length, 1)

  let expected = { controlEpoch: service.state.matrix.controlEpoch }
  await assert.rejects(owner('queue.release', { messageId: secondQueued.id }, expected), error => error.code === 'queue_not_head')
  await owner('queue.release', { messageId: firstQueued.id }, expected)
  assert.equal(firstQueued.status, 'accepted')
  assert.equal(bridge.followups.length, 2)
  assert.equal(secondQueued.status, 'queued')
  assert.equal(secondQueued.requiresManualRelease, true)
  await settleAuto(service, bridge, { message: bridge.followups.at(-1).message })
  const drained = await service.drainQueues()
  assert.equal(drained.released, 0)
  assert.equal(bridge.followups.length, 2)
  assert.equal(secondQueued.status, 'queued')
  expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: secondQueued.id }, expected)
  assert.equal(secondQueued.status, 'accepted')
  assert.equal(bridge.followups.length, 3)

  // A fresh Host from this state still requires explicit per-item release.
  const restarted = new MatrixService({ store, bridge })
  await restarted.init()
  assert.equal(restarted.state.matrix.controlMode, 'manual')
  assert.equal(restarted.state.messages[secondQueued.id].status, 'uncertain')
  assert.equal(restarted.state.messages[secondQueued.id].requiresManualRelease, false)
})

test('sender unbind, rebind, rebind back to the original session id, and primary switch invalidate old queued authorization', async () => {
  const { service, bridge, owner, seatP, seatM, seatM2 } = await setup()
  const { followup } = await createAuto(service, bridge, seatM)
  const queued = await queueAuto(service, bridge, seatM, 'sender-auth')
  assert.equal(queued.status, 'queued')

  // Primary switch cancels every old queued automatic message.
  await owner('primary.set', { seatId: seatM2 }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  assert.equal(queued.status, 'cancelled')
  assert.equal(queued.lastError, 'primary_changed')
  assert.equal(bridge.followups.length, 1)
  await service.drainQueues()
  assert.equal(bridge.followups.length, 1)

  // Restore the original primary and build a new queue, then unbind that sender.
  await owner('primary.set', { seatId: seatP }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner('control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  const queued2 = await queueAuto(service, bridge, seatM, 'sender-unbind')
  assert.equal(queued2.status, 'queued')
  const primarySeatNow = service.state.matrix.primarySeatId
  const primaryBindingEpoch = service.state.seats.find(seat => seat.id === primarySeatNow).bindingEpoch
  await owner('binding.unbind', { seatId: primarySeatNow }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: primaryBindingEpoch,
  })
  assert.equal(queued2.status, 'cancelled')
  assert.equal(queued2.lastError, 'binding closed while queued')
  assert.equal(bridge.followups.length, 1)

  // Rebind the same seat to a new session, then back to its original session id.
  const record = service.state.bindings.find(binding => binding.id === queued2.originBindingId)
  const originalSession = record.sessionId
  bridge.addSession('session-rebind')
  let seat = service.state.seats.find(item => item.id === primarySeatNow)
  await owner('binding.bind', { seatId: primarySeatNow, sessionId: 'session-rebind' }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch,
  })
  seat = service.state.seats.find(item => item.id === primarySeatNow)
  await owner('binding.rebind', { seatId: primarySeatNow, sessionId: originalSession }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch,
  })
  assert.equal(service.state.messages[queued2.id].status, 'cancelled')
  assert.equal(service.state.messages[queued2.id].targetSessionId, 'session-m')
  assert.equal(bridge.followups.length, 1)
  await service.drainQueues()
  assert.equal(bridge.followups.length, 1)
  assert.ok(followup)
  assert.ok(seatP)
})

test('release rechecks chain state, budget, concurrency and control version before any external call', async () => {
  const { service, bridge, owner, seatM, seatM2 } = await setup()
  const { auto, followup } = await createAuto(service, bridge, seatM, 'active-one')
  const chain = service.state.chains[auto.chainId]
  chain.limits.maxAutoConcurrent = 3
  const activeOther = await queueAuto(service, bridge, seatM2, 'active-two')
  const queued = await queueAuto(service, bridge, seatM, 'queued-check')
  assert.equal(activeOther.status, 'accepted')
  assert.equal(queued.status, 'queued')
  await freezeQueueByManual(service, owner, bridge, auto, followup)
  let expected = { controlEpoch: service.state.matrix.controlEpoch }

  await assert.rejects(owner('queue.release', { messageId: queued.id }, {}), error => error.code === 'invalid_request')
  await assert.rejects(owner('queue.release', { messageId: queued.id }, { ...expected, controlEpoch: expected.controlEpoch - 1 }), error => error.code === 'epoch_conflict')

  chain.limits.maxAutoConcurrent = 1
  await assert.rejects(owner('queue.release', { messageId: queued.id }, expected), error => error.code === 'concurrency_limited')
  assert.equal(bridge.followups.length, 2)
  chain.limits.maxAutoConcurrent = 2

  chain.state = 'tripped'
  await assert.rejects(owner('queue.release', { messageId: queued.id }, expected), error => error.code === 'chain_tripped')
  assert.equal(bridge.followups.length, 2)
  chain.state = 'active'

  chain.counters.messages = chain.limits.maxAutoMessages + 1
  await assert.rejects(owner('queue.release', { messageId: queued.id }, expected), error => error.code === 'queue_budget_exhausted')
  assert.equal(bridge.followups.length, 2)
  chain.counters.messages = 1

  expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: queued.id }, expected)
  assert.equal(queued.status, 'accepted')
  assert.equal(bridge.followups.length, 3)
})

test('a snapshot captured at the followup call is dispatching and restores as uncertain without any automatic second call', async () => {
  const { service, bridge, store, owner, seatM } = await setup()
  const { followup } = await createAuto(service, bridge, seatM)
  const queued = await queueAuto(service, bridge, seatM, 'snapshot-at-followup')
  await freezeQueueByManual(service, owner, bridge, null, followup)
  let snapshot = null
  bridge.onFollowup = async () => {
    snapshot = JSON.parse(JSON.stringify(store.value))
  }
  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: queued.id }, expected)
  assert.ok(snapshot)
  const captured = snapshot.messages[queued.id]
  assert.equal(captured.status, 'dispatching')
  assert.notEqual(captured.status, 'queued')
  assert.equal(bridge.followups.length, 2)

  const restoredBridge = new FakeBridge()
  for (const item of bridge.sessions.values()) restoredBridge.sessions.set(item.sessionId, { ...item })
  const restored = new MatrixService({ store: new MemoryStore(snapshot), bridge: restoredBridge })
  await restored.init()
  const restoredMessage = restored.state.messages[queued.id]
  assert.equal(restored.state.matrix.controlMode, 'manual')
  assert.equal(restoredMessage.status, 'uncertain')
  assert.equal(restoredMessage.evidence.at(-1)?.kind, 'restart_uncertain')

  await restored.executeOwner({
    protocol: 1, operationId: op(), matrixId: restored.state.matrix.id, command: 'control.set',
    expected: { matrixRevision: restored.state.matrix.revision, controlEpoch: restored.state.matrix.controlEpoch },
    payload: { mode: 'auto' },
  })
  const drained = await restored.drainQueues()
  assert.equal(drained.released, 0)
  await assert.rejects(restored.executeOwner({
    protocol: 1, operationId: op(), matrixId: restored.state.matrix.id, command: 'queue.release',
    expected: { matrixRevision: restored.state.matrix.revision, controlEpoch: restored.state.matrix.controlEpoch },
    payload: { messageId: queued.id },
  }), error => error.code === 'queue_not_queued')
  assert.equal(restoredBridge.followups.length, 0, 'recovery must not make a second external followup call')
})

test('a failed dispatching save blocks the external call and keeps the queued item available for a later explicit retry', async () => {
  const store = new FailingStore()
  const { service, bridge, owner, seatM } = await setup({ store })
  const { followup } = await createAuto(service, bridge, seatM)
  const queued = await queueAuto(service, bridge, seatM, 'save-must-fail')
  await freezeQueueByManual(service, owner, bridge, null, followup)
  store.failWhen = value => Object.values(value.messages).some(message =>
    message.id === queued.id && message.status === 'dispatching')
  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await assert.rejects(owner('queue.release', { messageId: queued.id }, expected), error => error.code === 'dispatch_persist_failed')
  assert.equal(bridge.followups.length, 1, 'the external call must not run when dispatching persistence fails')
  assert.equal(queued.status, 'queued')
  assert.equal(queued.requiresManualRelease, true)
  assert.ok(queued.evidence.some(item => item.kind === 'queue_dispatch_persist_failed'))

  store.failWhen = null
  const retryExpected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: queued.id }, retryExpected)
  assert.equal(queued.status, 'accepted')
  assert.equal(bridge.followups.length, 2)
})
