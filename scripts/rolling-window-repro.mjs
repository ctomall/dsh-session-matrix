import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

// Deterministic reproduction of the v1.2.2 cross-window budget defect.
// Window limit: 2 automatic external followups. A is delivered in window 1,
// B waits. Both timestamps in the old code came from createdAt, so releasing B
// in window 2 and then sending C and D produced three calls in window 2.

let sequence = 0
const op = () => `op-rolling-repro-${++sequence}`
let now = Date.parse('2026-01-01T00:00:00.000Z')

class Bridge {
  constructor() {
    this.sessions = new Map()
    this.followups = []
  }
  addSession(sessionId) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null,
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    return { eligible: this.sessions.has(sessionId) }
  }
  async promptHuman() { return { accepted: true } }
  async followupAuto(sessionId, message) {
    this.followups.push({ sessionId, message })
  }
  async cancelSession() { return true }
  async findDshMessage() { return null }
  async queueSnapshot() { return { nextTurn: [], nextStep: [] } }
}

const bridge = new Bridge()
const store = new MemoryStore()
const service = new MatrixService({ store, bridge, clock: () => now })
await service.init()

const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
  protocol: 1,
  operationId: op(),
  matrixId: service.state.matrix?.id,
  command,
  expected,
  payload,
})).result

for (const suffix of ['p', 'm', 'm2']) bridge.addSession(`session-${suffix}`)
await owner('matrix.create', { name: 'Rolling window reproduction' })
service.state.limits.autoWindowMs = 1000
service.state.limits.maxAutoWakesPerWindow = 2
service.state.limits.maxAutoConcurrent = 3
service.state.limits.maxAutoMessages = 20
service.state.limits.maxAutoTurns = 20
const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
const seatM = (await owner('seat.create', { label: 'Member' })).seatId
for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatM, 'session-m']]) {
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

const primarySeat = service.state.seats.find(seat => seat.id === seatP)
const root = await owner('message.send', { seatId: seatP, text: 'dispatch' }, {
  controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: primarySeat.bindingEpoch,
})
service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn: 1 } })
const rootDsh = {
  id: 'dsh-root', role: 'user', content: [{ type: 'text', text: 'dispatch' }],
  source: { kind: 'user', rpcId: root.deliveryId },
}
service.onInboxClaimedSync('session-p', rootDsh, 1)
await service.handleInboxInserted('session-p', rootDsh)
await service.handleInboxClaimed('session-p', rootDsh, 1)
await service.handleUserMessage('session-p', rootDsh, 1)

async function sendAuto(targetSeatId, text) {
  return service.executeAgentTool({
    sessionId: 'session-p', callId: `call-send-${++sequence}`, turn: 1,
    name: 'matrix_send', args: { targetSeatId, text },
  })
}

async function settleAuto(followup) {
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxInserted('session-m', followup.message)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  await service.handleUserMessage('session-m', followup.message, 2)
  await service.handleTurnEnd('session-m', 1, { kind: 'completed' }, 3)
  await service.drainQueues()
}

const a = await sendAuto(seatM, 'A')
const followupA = bridge.followups[0]
assertStatus(a.result.status, 'accepted', 'A should dispatch immediately')
const b = await sendAuto(seatM, 'B')
assertStatus(b.result.status, 'queued', 'B should queue behind A')

await owner('control.set', { mode: 'manual' }, {
  matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
})
const windowOneEnd = now
now += 1001
await settleAuto(followupA)
await owner('control.set', { mode: 'auto' }, {
  matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
})
assertStatus(service.state.messages[b.result.messageId].status, 'queued', 'auto restore must not release B')

const bRelease = await owner('queue.release', { messageId: b.result.messageId }, {
  controlEpoch: service.state.matrix.controlEpoch,
})
assertStatus(bRelease.status, 'accepted', 'manual release of B should dispatch in window 2')
const followupB = bridge.followups[1]
await settleAuto(followupB)

const c = await sendAuto(seatM, 'C')
const followupC = bridge.followups[2]
assertStatus(c.result.status, 'accepted', 'C should dispatch in window 2')
assertStatus(service.state.messages[c.result.messageId].status, 'accepted', 'C should be accepted')
await settleAuto(followupC)

const d = await sendAuto(seatM, 'D')
const afterD = service.state.messages[d.result.messageId]
const newWindowCalls = bridge.followups.length - 1
const result = {
  at: new Date().toISOString(),
  limit: 2,
  windowMs: 1000,
  windowOneEnd: new Date(windowOneEnd).toISOString(),
  windowTwoStart: new Date(now).toISOString(),
  messages: {
    A: { id: a.result.messageId, status: service.state.messages[a.result.messageId].status, wakeReservedAt: service.state.messages[a.result.messageId].wakeReservedAt ?? null },
    B: { id: b.result.messageId, status: service.state.messages[b.result.messageId].status, wakeReservedAt: service.state.messages[b.result.messageId].wakeReservedAt ?? null },
    C: { id: c.result.messageId, status: service.state.messages[c.result.messageId].status, wakeReservedAt: service.state.messages[c.result.messageId].wakeReservedAt ?? null },
    D: { id: d.result.messageId, status: afterD.status, requiresManualRelease: afterD.requiresManualRelease ?? false, freezeReason: afterD.freezeReason ?? null, wakeReservedAt: afterD.wakeReservedAt ?? null },
  },
  newWindowCalls,
  totalCalls: bridge.followups.length,
  calledMessageIds: bridge.followups.map(item => item.message.source.messageId),
  dQueuedNotLost: afterD.status === 'queued',
}

if (afterD.status === 'queued') {
  now += 1001
  const callsBeforeDRelease = bridge.followups.length
  const expected = { controlEpoch: service.state.matrix.controlEpoch }
  await owner('queue.release', { messageId: d.result.messageId }, expected)
  const dCalls = bridge.followups.slice(callsBeforeDRelease).filter(item => item.message.source.messageId === d.result.messageId).length
  await settleAuto(bridge.followups.at(-1))
  result.afterWindow = {
    releaseStatus: service.state.messages[d.result.messageId].status,
    dExternalCalls: dCalls,
    totalCallsAfterRecovery: bridge.followups.length,
    allCallsForD: bridge.followups.filter(item => item.message.source.messageId === d.result.messageId).length,
  }
} else {
  result.afterWindow = {
    releasedWithoutQuota: true,
    explanation: 'v1.2.2 defect: D was dispatched immediately because only C had a current-window createdAt.',
  }
}

console.log(JSON.stringify(result, null, 2))

function assertStatus(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`)
}
