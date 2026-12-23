import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v123-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.queue = { nextTurn: [], nextStep: [] }
    this.onFollowup = null
  }
  addSession(sessionId) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null,
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) { return { eligible: this.sessions.has(sessionId) } }
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) {
    if (this.onFollowup) await this.onFollowup(sessionId, message)
    this.followups.push({ sessionId, message })
  }
  async cancelSession(sessionId, keepInbox) {
    this.cancels.push({ sessionId, keepInbox })
    return true
  }
  async findDshMessage() { return null }
  async queueSnapshot() { return { ...this.queue, nextTurn: [], nextStep: [] } }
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

function bridgeWithSessions() {
  const bridge = new FakeBridge()
  for (const suffix of ['p', 'm', 'm2']) bridge.addSession(`session-${suffix}`)
  return bridge
}

async function setup({
  store = new MemoryStore(),
  limit = 2,
  windowMs = 1000,
  concurrency = 3,
} = {}) {
  const time = { now: Date.parse('2026-01-01T00:00:00.000Z') }
  const bridge = bridgeWithSessions()
  const service = new MatrixService({ store, bridge, clock: () => time.now })
  await service.init()
  service.state.limits.maxAutoWakesPerWindow = limit
  service.state.limits.autoWindowMs = windowMs
  service.state.limits.maxAutoConcurrent = concurrency
  service.state.limits.maxAutoMessages = 100
  service.state.limits.maxAutoTurns = 100
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Rolling window' })
  const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner('seat.create', { label: 'Member' })).seatId
  const seatM2 = (await owner('seat.create', { label: 'Member 2' })).seatId
  for (const [seatId, sessionId] of [
    [seatP, 'session-p'], [seatM, 'session-m'], [seatM2, 'session-m2'],
  ]) {
    await owner('binding.bind', { seatId, sessionId }, {
      matrixRevision: service.state.matrix.revision, bindingEpoch: 0,
    })
  }
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  return { service, bridge, store, owner, time, seatP, seatM, seatM2 }
}

function ownerFor(service) {
  return async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
}

async function sendHuman(service, seatId, text) {
  const seat = service.state.seats.find(item => item.id === seatId)
  return (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch },
    payload: { seatId, text },
  })).result
}

async function startPrimaryTurn(service, owner, seatId, turn = 1) {
  const root = await sendHuman(service, seatId, `dispatch-${turn}`)
  const dsh = {
    id: `dsh-root-${turn}-${++sequence}`, role: 'user',
    content: [{ type: 'text', text: `dispatch-${turn}` }],
    source: { kind: 'user', rpcId: root.deliveryId },
  }
  service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn } })
  service.onInboxClaimedSync('session-p', dsh, turn)
  await service.handleInboxInserted('session-p', dsh)
  await service.handleInboxClaimed('session-p', dsh, turn)
  await service.handleUserMessage('session-p', dsh, ++sequence)
  return root
}

async function sendAuto(service, targetSeatId, text) {
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-v123-${++sequence}`, turn: 1,
    name: 'matrix_send', args: { targetSeatId, text },
  })
  return out.result
}

async function settleAuto(service, followup, sessionId = 'session-m') {
  const turn = 1
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  service.onInboxClaimedSync(sessionId, followup.message, turn)
  await service.handleInboxInserted(sessionId, followup.message)
  await service.handleInboxClaimed(sessionId, followup.message, turn)
  await service.handleUserMessage(sessionId, followup.message, ++sequence)
  await service.handleTurnEnd(sessionId, turn, { kind: 'completed' }, ++sequence)
  await service.drainQueues()
}

const callsFor = (bridge, messageId) =>
  bridge.followups.filter(item => item.message.source.messageId === messageId)

test('cross-window run: B is reserved at release, new window has exactly two calls, D stays queued and is delivered once', async () => {
  const { service, bridge, owner, time, seatP, seatM } = await setup({ limit: 2, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(a.status, 'accepted')
  assert.equal(b.status, 'queued')
  assert.equal(bridge.followups.length, 1)
  assert.equal(callsFor(bridge, b.messageId).length, 0)

  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  const t1 = t0 + 1001
  time.now = t1
  await settleAuto(service, bridge.followups[0])
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  assert.equal(service.state.messages[b.messageId].status, 'queued')

  const releasedB = await owner('queue.release', { messageId: b.messageId }, {
    controlEpoch: service.state.matrix.controlEpoch,
  })
  assert.equal(releasedB.status, 'accepted')
  const messageB = service.state.messages[b.messageId]
  assert.equal(Date.parse(messageB.createdAt), t0, 'B was created in window 1')
  assert.equal(messageB.wakeReservedAt, t1, 'B consumes a reservation at actual release time')
  await settleAuto(service, bridge.followups.at(-1))

  const c = await sendAuto(service, seatM, 'C')
  assert.equal(c.status, 'accepted')
  assert.equal(service.state.messages[c.messageId].wakeReservedAt, t1)
  await settleAuto(service, bridge.followups.at(-1))
  const d = await sendAuto(service, seatM, 'D')
  const messageD = service.state.messages[d.messageId]
  assert.equal(d.status, 'queued', 'D must not be dropped or dispatched over budget')
  assert.equal(messageD.requiresManualRelease, true)
  assert.equal(messageD.freezeReason, 'wake_window')
  assert.equal(messageD.wakeReservedAt, null)
  assert.equal(bridge.followups.length, 3)
  assert.equal(bridge.followups.length - 1, 2, 'window 2: B and C only')

  time.now = t1 + 1001
  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  const releasedD = await owner('queue.release', { messageId: d.messageId }, expected)
  assert.equal(releasedD.status, 'accepted')
  assert.equal(service.state.messages[d.messageId].wakeReservedAt, time.now)
  await settleAuto(service, bridge.followups.at(-1))
  assert.equal(callsFor(bridge, d.messageId).length, 1, 'the over-limit item is delivered exactly once')
  for (const id of [a.messageId, b.messageId, c.messageId, d.messageId]) {
    assert.equal(callsFor(bridge, id).length, 1)
  }
  assert.equal(bridge.followups.length, 4)
})

test('automatic dequeue reserves at delivery time and blocks the third call in the new window', async () => {
  const { service, bridge, owner, time, seatP, seatM } = await setup({ limit: 2, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(b.status, 'queued')

  const t1 = t0 + 1001
  time.now = t1
  await settleAuto(service, bridge.followups[0])
  assert.equal(service.state.messages[b.messageId].status, 'accepted', 'automatic drain must release B after the window')
  assert.equal(service.state.messages[b.messageId].wakeReservedAt, t1)
  assert.equal(bridge.followups.length, 2)
  await settleAuto(service, bridge.followups.at(-1))

  const c = await sendAuto(service, seatM, 'C')
  assert.equal(c.status, 'accepted')
  assert.equal(service.state.messages[c.messageId].wakeReservedAt, t1)
  await settleAuto(service, bridge.followups.at(-1))
  const d = await sendAuto(service, seatM, 'D')
  assert.equal(d.status, 'queued')
  assert.equal(service.state.messages[d.messageId].freezeReason, 'wake_window')
  assert.equal(bridge.followups.length, 3)
  assert.equal(bridge.followups.length - 1, 2, 'automatic dequeue and immediate send share the two-call window')
  assert.equal(callsFor(bridge, d.messageId).length, 0)
  assert.ok(a.messageId && service.state.messages[d.messageId].requiresManualRelease)
})

test('concentrated per-item releases stop at two calls, keep D queued, then deliver it once after the window', async () => {
  const { service, bridge, owner, time, seatP, seatM } = await setup({ limit: 2, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  time.now += 1
  const b = await sendAuto(service, seatM, 'B')
  time.now += 1
  const c = await sendAuto(service, seatM, 'C')
  time.now += 1
  const d = await sendAuto(service, seatM, 'D')
  assert.deepEqual([b.status, c.status, d.status], ['queued', 'queued', 'queued'])

  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  time.now = t0 + 1001
  await settleAuto(service, bridge.followups[0])
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })

  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: b.messageId }, expected)
  assert.equal(bridge.followups.length, 2)
  await settleAuto(service, bridge.followups.at(-1))
  await owner('queue.release', { messageId: c.messageId }, expected)
  assert.equal(bridge.followups.length, 3)
  await settleAuto(service, bridge.followups.at(-1))

  await assert.rejects(
    owner('queue.release', { messageId: d.messageId }, expected),
    error => error.code === 'rate_limited',
  )
  assert.equal(service.state.messages[d.messageId].status, 'queued')
  assert.equal(callsFor(bridge, d.messageId).length, 0)
  assert.equal(bridge.followups.length, 3)
  assert.equal(bridge.followups.length - 1, 2)

  time.now = t0 + 1001 + 1001
  await owner('queue.release', { messageId: d.messageId }, expected)
  assert.equal(service.state.messages[d.messageId].wakeReservedAt, time.now)
  await settleAuto(service, bridge.followups.at(-1))
  assert.equal(callsFor(bridge, d.messageId).length, 1)
  for (const id of [a.messageId, b.messageId, c.messageId, d.messageId]) {
    assert.equal(callsFor(bridge, id).length, 1)
  }
})

test('boundary timing: a reservation still counts 1ms before the window and expires exactly at the boundary', async () => {
  const { service, bridge, owner, time, seatP, seatM } = await setup({ limit: 1, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  assert.equal(a.status, 'accepted')
  time.now = t0 + 999
  await settleAuto(service, bridge.followups[0])
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(b.status, 'queued')
  assert.equal(bridge.followups.length, 1)

  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await assert.rejects(
    owner('queue.release', { messageId: b.messageId }, expected),
    error => error.code === 'rate_limited',
  )
  assert.equal(callsFor(bridge, b.messageId).length, 0)
  assert.equal(service.state.messages[b.messageId].status, 'queued')

  time.now = t0 + 1000
  await owner('queue.release', { messageId: b.messageId }, expected)
  assert.equal(service.state.messages[b.messageId].wakeReservedAt, t0 + 1000)
  assert.equal(bridge.followups.length, 2)
  assert.equal(callsFor(bridge, b.messageId).length, 1)
})

test('restart keeps a dispatching reservation as uncertain quota and does not replay or reset it', async () => {
  const { service, bridge, store, owner, time, seatP, seatM, seatM2 } = await setup({ limit: 2, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(a.status, 'accepted')
  assert.equal(b.status, 'queued')
  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  const t1 = t0 + 1001
  time.now = t1
  await settleAuto(service, bridge.followups[0])
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })

  let snapshot = null
  bridge.onFollowup = async () => { snapshot = JSON.parse(JSON.stringify(store.value)) }
  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: b.messageId }, expected)
  assert.ok(snapshot)
  assert.equal(snapshot.messages[b.messageId].status, 'dispatching')
  assert.equal(snapshot.messages[b.messageId].wakeReservedAt, t1)
  assert.equal(bridge.followups.length, 2)

  const restoredBridge = bridgeWithSessions()
  const restored = new MatrixService({
    store: new MemoryStore(snapshot), bridge: restoredBridge, clock: () => time.now,
  })
  await restored.init()
  const restoredB = restored.state.messages[b.messageId]
  assert.equal(restored.state.matrix.controlMode, 'manual')
  assert.equal(restoredB.status, 'uncertain')
  assert.equal(restoredB.wakeReservedAt, t1, 'an uncertain result keeps its quota until it expires')
  const window = restored._wakeWindowStats(restored.state.chains[restoredB.chainId].limits)
  assert.equal(window.count, 1, 'A expired; uncertain B still consumes one of two slots')
  const restoredOwner = ownerFor(restored)
  await restoredOwner('control.set', { mode: 'auto' }, {
    matrixRevision: restored.state.matrix.revision, controlEpoch: restored.state.matrix.controlEpoch,
  })
  await startPrimaryTurn(restored, restoredOwner, seatP)
  const c = await sendAuto(restored, seatM2, 'C')
  assert.equal(c.status, 'accepted')
  assert.equal(restored.state.messages[c.messageId].wakeReservedAt, t1)
  assert.equal(restoredBridge.followups.length, 1)
  await settleAuto(restored, restoredBridge.followups[0], 'session-m2')

  const d = await sendAuto(restored, seatM2, 'D')
  assert.equal(d.status, 'queued', 'only one slot remains after restart')
  assert.equal(restored.state.messages[d.messageId].freezeReason, 'wake_window')
  assert.equal(restoredBridge.followups.length, 1)
  assert.equal(callsFor(restoredBridge, b.messageId).length, 0, 'uncertain B must never be replayed')

  time.now = t1 + 1001
  await restoredOwner('queue.release', { messageId: d.messageId }, {
    controlEpoch: restored.state.matrix.controlEpoch,
  })
  assert.equal(restoredBridge.followups.length, 2)
  assert.equal(callsFor(restoredBridge, c.messageId).length, 1)
  assert.equal(callsFor(restoredBridge, d.messageId).length, 1)
  assert.equal(callsFor(restoredBridge, b.messageId).length, 0)
})

test('a failed pre-call dispatching save does not consume quota and the explicit retry calls exactly once', async () => {
  const store = new FailingStore()
  const { service, bridge, owner, time, seatP, seatM } = await setup({ store, limit: 1, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(a.status, 'accepted')
  assert.equal(b.status, 'queued')
  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  const t1 = t0 + 1001
  time.now = t1
  await settleAuto(service, bridge.followups[0])
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  store.failWhen = value => value.messages[b.messageId]?.status === 'dispatching'

  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await assert.rejects(
    owner('queue.release', { messageId: b.messageId }, expected),
    error => error.code === 'dispatch_persist_failed',
  )
  assert.equal(bridge.followups.length, 1)
  assert.equal(service.state.messages[b.messageId].status, 'queued')
  assert.equal(service.state.messages[b.messageId].wakeReservedAt, null)
  assert.equal(service._wakeWindowStats(service.state.chains[a.chainId].limits).count, 0)
  assert.ok(service.state.messages[b.messageId].evidence.some(item => item.kind === 'wake_reservation_revoked'))

  store.failWhen = null
  await owner('queue.release', { messageId: b.messageId }, expected)
  assert.equal(service.state.messages[b.messageId].status, 'accepted')
  assert.equal(service.state.messages[b.messageId].wakeReservedAt, t1)
  assert.equal(bridge.followups.length, 2)
  assert.equal(callsFor(bridge, b.messageId).length, 1)
})

test('v1.2.2 state upgrade keeps dispatched reservations, does not charge queued createdAt, and preserves the effective limit', async () => {
  const { service, bridge, store, owner, time, seatP, seatM } = await setup({ limit: 2, windowMs: 1000 })
  await startPrimaryTurn(service, owner, seatP)
  const t0 = time.now
  const a = await sendAuto(service, seatM, 'A')
  const b = await sendAuto(service, seatM, 'B')
  assert.equal(a.status, 'accepted')
  assert.equal(b.status, 'queued')
  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  time.now = t0 + 400
  await settleAuto(service, bridge.followups[0])

  const legacy = JSON.parse(JSON.stringify(store.value))
  legacy.schemaVersion = 2
  for (const message of Object.values(legacy.messages)) {
    delete message.wakeReservedAt
    delete message.wakeReservationId
  }
  assert.equal(legacy.messages[a.messageId].status, 'ended')
  assert.equal(legacy.messages[b.messageId].status, 'queued')
  time.now = t0 + 500
  const legacyBridge = bridgeWithSessions()
  const restored = new MatrixService({
    store: new MemoryStore(legacy), bridge: legacyBridge, clock: () => time.now,
  })
  await restored.init()
  assert.equal(restored.state.messages[a.messageId].wakeReservedAt, t0)
  assert.equal(restored.state.messages[b.messageId].wakeReservedAt, null)
  assert.equal(restored._wakeWindowStats(restored.state.limits).count, 1)
  const restoredOwner = ownerFor(restored)
  await restoredOwner('control.set', { mode: 'auto' }, {
    matrixRevision: restored.state.matrix.revision, controlEpoch: restored.state.matrix.controlEpoch,
  })
  await restoredOwner('queue.release', { messageId: b.messageId }, {
    controlEpoch: restored.state.matrix.controlEpoch,
  })
  assert.equal(restored.state.messages[b.messageId].status, 'accepted')
  assert.equal(legacyBridge.followups.length, 1, 'legacy queued B receives its reservation at release, not from createdAt')
  assert.equal(callsFor(legacyBridge, b.messageId).length, 1)
})
