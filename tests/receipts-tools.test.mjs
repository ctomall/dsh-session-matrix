import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let sequence = 0
const op = () => `op-extra-${++sequence}`

class FakeBridge {
  constructor() { this.sessions = new Map(); this.prompts = []; this.followups = []; this.cancels = [] }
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
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession(sessionId, keepInbox) { this.cancels.push({ sessionId, keepInbox }); return true }
}

async function setup() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => Date.now() })
  await service.init()
  bridge.addSession('session-p')
  bridge.addSession('session-m')
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Test' })
  const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner('seat.create', { label: 'Member' })).seatId
  await owner('binding.bind', { seatId: seatP, sessionId: 'session-p' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('binding.bind', { seatId: seatM, sessionId: 'session-m' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
  await owner('primary.set', { seatId: seatP }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  await owner('control.set', { mode: 'auto' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  return { service, bridge, store, owner, seatP, seatM }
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

async function simulateTurnStart(service, sessionId, message, turn) {
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  const dsh = humanDshMessage(message)
  service.onInboxClaimedSync(sessionId, dsh, turn)
  return dsh
}

async function enterPrimaryTurn(service, sessionId, message, turn = 1) {
  const dsh = await simulateTurnStart(service, sessionId, message, turn)
  await service.handleInboxInserted(sessionId, dsh)
  await service.handleInboxClaimed(sessionId, dsh, turn)
  await service.handleUserMessage(sessionId, dsh, 10)
  return dsh
}

async function createAuto(service, bridge, seatM, turn = 1) {
  const primaryMessage = await sendHuman(service, service.state.matrix.primarySeatId, 'dispatch')
  await enterPrimaryTurn(service, 'session-p', primaryMessage, turn)
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-auto-${++sequence}`, turn, name: 'matrix_send', args: { targetSeatId: seatM, text: 'auto' },
  })
  return { primaryMessage, auto: service.state.messages[out.result.messageId], followup: bridge.followups.at(-1) }
}

test('receipt evidence handles inbox, claim, requeue, committed cancellation and turn end without upgrading turn/start', async () => {
  const { service, seatP } = await setup()
  const sent = await sendHuman(service, seatP, 'receipt test')
  const message = service.state.messages[sent.messageId]
  const dsh = humanDshMessage(message)
  service.onSessionEventSync('session-p', { type: 'turn/start', data: { turn: 1 } })
  assert.equal(message.status, 'accepted')
  assert.equal(message.dshMessageId, null)
  await service.handleInboxInserted('session-p', dsh)
  assert.equal(message.status, 'inbox')
  assert.equal(message.dshMessageId, dsh.id)
  service.onInboxClaimedSync('session-p', dsh, 1)
  await service.handleInboxClaimed('session-p', dsh, 1)
  assert.equal(message.status, 'claimed')
  await service.handleInboxInserted('session-p', dsh)
  assert.equal(message.status, 'inbox')
  assert.ok(message.evidence.some(item => item.kind === 'requeued'))
  service.onInboxClaimedSync('session-p', dsh, 1)
  await service.handleInboxClaimed('session-p', dsh, 1)
  await service.handleUserMessage('session-p', dsh, 17)
  assert.equal(message.status, 'committed')
  assert.equal(message.committedSeq, 17)
  await service.handleInboxDiscarded('session-p', dsh)
  assert.equal(message.status, 'committed')
  await service.handleTurnEnd('session-p', 1, { kind: 'aborted' }, 19)
  assert.equal(message.status, 'ended')
  assert.equal(message.turnEnd.seq, 19)
})

test('discarded before commitment is cancelled and end-before-admission is not treated as delivered', async () => {
  const { service, seatP, seatM, bridge } = await setup()
  const first = await sendHuman(service, seatP, 'discard me')
  const m1 = service.state.messages[first.messageId]
  const dsh1 = humanDshMessage(m1)
  await service.handleInboxInserted('session-p', dsh1)
  await service.handleInboxDiscarded('session-p', dsh1)
  assert.equal(m1.status, 'cancelled')
  const { auto, followup } = await createAuto(service, bridge, seatM)
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxInserted('session-m', followup.message)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  assert.equal(auto.status, 'claimed')
  await service.handleTurnEnd('session-m', 1, { kind: 'blocked' }, 30)
  assert.equal(auto.status, 'ended_before_admission')
  assert.ok(!auto.evidence.some(item => item.kind === 'committed'))
})

test('the same automatic message can be requeued and claimed again, with per-turn chain accounting', async () => {
  const { service, bridge, seatM } = await setup()
  const { auto, followup } = await createAuto(service, bridge, seatM)
  const chain = service.state.chains[auto.chainId]
  chain.limits.maxAutoTurns = 1
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  assert.equal(auto.status, 'claimed')
  await service.handleTurnEnd('session-m', 1, { kind: 'interrupted' }, 22)
  // A returned claim is observed again as an insertion; the same DSH message id is not a new delivery.
  await service.handleInboxInserted('session-m', followup.message)
  assert.equal(auto.status, 'inbox')
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 2 } })
  service.onInboxClaimedSync('session-m', followup.message, 2)
  await service.handleInboxClaimed('session-m', followup.message, 2)
  assert.equal(chain.counters.turns.length, 2)
  assert.equal(chain.state, 'tripped')
  assert.equal(chain.breaker.reason, 'wake_overrun')
})

test('target single pending automatic message queues a second send and manual human send policy', async () => {
  const { service, bridge, seatP, seatM } = await setup()
  const { primaryMessage } = await createAuto(service, bridge, seatM)
  const queued = await service.executeAgentTool({ sessionId: 'session-p', callId: 'call-busy', turn: 1, name: 'matrix_send', args: { targetSeatId: seatM, text: 'second' } })
  assert.equal(queued.result.queued, true)
  assert.equal(service.state.messages[queued.result.messageId].status, 'queued')
  assert.equal(bridge.followups.length, 1)
  await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix.id, command: 'control.set',
    expected: { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch },
    payload: { mode: 'manual' },
  })
  const sent = await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 },
    payload: { seatId: seatM, text: 'human still allowed' },
  })
  assert.equal(service.state.messages[sent.result.messageId].origin, 'human')
  assert.ok(primaryMessage)
})

test('primary task tool can create and assign tasks; members report artifacts and cannot self-accept', async () => {
  const { service, bridge, owner, seatM } = await setup()
  const primaryMessage = await sendHuman(service, service.state.matrix.primarySeatId, 'plan')
  await enterPrimaryTurn(service, 'session-p', primaryMessage, 1)
  const created = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'task-create', turn: 1, name: 'matrix_task',
    args: { action: 'create', title: 'Investigate', description: 'check' },
  })
  const taskId = created.result.taskId
  const doc = await owner('doc.publishText', { title: 'Evidence', text: 'result text' })
  const sent = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'task-send', turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'please investigate', taskId },
  })
  assert.ok(sent.result.messageId)
  assert.equal(service.state.tasks.find(task => task.id === taskId).assignments.length, 1)
  const followup = bridge.followups.at(-1)
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxInserted('session-m', followup.message)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  const reported = await service.executeAgentTool({
    sessionId: 'session-m', callId: 'task-report', turn: 1, name: 'matrix_task',
    args: { action: 'report', taskId, status: 'review', report: '已完成接口核对，成果引用见资料修订。', artifactRefs: [{ docId: doc.docId, revision: 1 }] },
  })
  assert.equal(reported.result.status, 'review')
  assert.equal(service.state.tasks.find(task => task.id === taskId).artifactRefs.length, 1)
  await assert.rejects(
    service.executeAgentTool({ sessionId: 'session-m', callId: 'task-done', turn: 1, name: 'matrix_task', args: { action: 'report', taskId, status: 'done' } }),
    error => error.code === 'permission_denied',
  )
  const accepted = await owner('task.accept', { taskId, version: service.state.tasks.find(task => task.id === taskId).version })
  assert.equal(accepted.acceptance, 'accepted')
})

test('shared document tool is reachable only through an active binding and respects withdrawal', async () => {
  const { service, owner } = await setup()
  const doc = await owner('doc.publishText', { title: 'Public note', text: 'shared content' })
  const listed = await service.agentToolDoc('session-m', { action: 'list' })
  assert.equal(listed.docs[0].docId, doc.docId)
  const read = await service.agentToolDoc('session-m', { action: 'read', docId: doc.docId, revision: 1 })
  assert.equal(read.text, 'shared content')
  await owner('doc.withdraw', { docId: doc.docId, revision: 1 })
  await assert.rejects(service.agentToolDoc('session-m', { action: 'read', docId: doc.docId, revision: 1 }), error => error.code === 'doc_withdrawn')
  await assert.rejects(service.agentToolDoc('session-unknown', { action: 'list' }), error => error.code === 'target_not_bound')
})
