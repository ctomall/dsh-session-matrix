import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { DshBridge } from '../plugin/host/bridge.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v121-${++sequence}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.queue = { nextTurn: [], nextStep: [] }
    this.found = null
    this.foundError = null
    this.attachment = Buffer.from('')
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
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession(sessionId, keepInbox) { this.cancels.push({ sessionId, keepInbox }); return true }
  async findDshMessage() {
    if (this.foundError) throw this.foundError
    return this.found
  }
  async queueSnapshot() {
    return { nextTurn: [...this.queue.nextTurn], nextStep: [...this.queue.nextStep], agentStatus: 'idle' }
  }
  async readAttachmentPrefix(_ref, maxBytes) {
    const buffer = this.attachment.subarray(0, maxBytes)
    return { buffer, returnedBytes: buffer.length, truncated: this.attachment.length > maxBytes }
  }
}

async function setup({ clock = () => Date.now(), extraSessions = [] } = {}) {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock })
  await service.init()
  for (const suffix of ['p', 'm', 'm2', ...extraSessions]) bridge.addSession(`session-${suffix}`)
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Core' })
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

async function enterTurn(service, sessionId, message, turn = 1, seq = 10) {
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  const dsh = humanDshMessage(message)
  service.onInboxClaimedSync(sessionId, dsh, turn)
  await service.handleInboxInserted(sessionId, dsh)
  await service.handleInboxClaimed(sessionId, dsh, turn)
  await service.handleUserMessage(sessionId, dsh, seq)
  return dsh
}

async function enterPrimaryTurn(service, message, turn = 1) {
  return enterTurn(service, 'session-p', message, turn, 10)
}

async function createAuto(service, bridge, seatM, turn = 1) {
  const primaryMessage = await sendHuman(service, service.state.matrix.primarySeatId, 'dispatch')
  await enterPrimaryTurn(service, primaryMessage, turn)
  const out = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-auto-${++sequence}`, turn, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'auto' },
  })
  return { primaryMessage, auto: service.state.messages[out.result.messageId], followup: bridge.followups.at(-1) }
}

test('message.reconcile awaits evidence and never reports commit without valid evidence', async () => {
  const { service, bridge, owner, seatP } = await setup()
  const sent = await sendHuman(service, seatP, 'reconcile')
  const message = service.state.messages[sent.messageId]
  bridge.findDshMessage = async () => {
    await sleep(15)
    return {
      seq: 77,
      event: { type: 'user/message', seq: 77, data: { id: 'dsh-recon', source: { kind: 'user', rpcId: sent.deliveryId } } },
    }
  }
  const valid = await owner('message.reconcile', { messageId: message.id })
  assert.equal(valid.reconciled, true)
  assert.equal(valid.committedSeq, 77)
  assert.equal(message.status, 'committed')
  assert.equal(message.committedSeq, 77)
  assert.ok(message.evidence.some(item => item.kind === 'reconciled' && item.seq === 77))

  message.status = 'uncertain'
  delete message.committedSeq
  message.evidence = []
  bridge.findDshMessage = async () => null
  const missing = await owner('message.reconcile', { messageId: message.id })
  assert.equal(missing.reconciled, false)
  assert.equal(missing.reason, 'not_found')
  assert.equal(message.status, 'uncertain')
  assert.equal(message.committedSeq, undefined)
  assert.ok(!message.evidence.some(item => item.kind === 'reconciled'))

  bridge.findDshMessage = async () => ({ seq: undefined, event: { type: 'user/message', data: { source: { rpcId: sent.deliveryId } } } })
  const invalid = await owner('message.reconcile', { messageId: message.id })
  assert.equal(invalid.reconciled, false)
  assert.equal(invalid.reason, 'invalid_evidence')
  assert.equal(message.status, 'uncertain')
  assert.equal(message.committedSeq, undefined)

  bridge.findDshMessage = async () => { throw new Error('history offline') }
  await assert.rejects(
    owner('message.reconcile', { messageId: message.id }),
    error => error.code === 'reconcile_failed',
  )
  assert.equal(message.status, 'uncertain')
  assert.equal(message.committedSeq, undefined)
  assert.ok(message.evidence.some(item => item.kind === 'reconcile_error'))
})

test('DshBridge reconciliation pages the complete history beyond 100 events and reports pagination failure', async () => {
  const total = 260
  const events = Array.from({ length: total }, (_, index) => {
    const seq = index + 1
    return {
      type: 'event',
      event: {
        seq,
        type: 'user/message',
        data: { id: `dsh-${seq}`, source: { kind: 'user', rpcId: `del-${seq}` } },
      },
    }
  })
  let calls = 0
  const controller = {
    async events(request) {
      calls += 1
      const end = request.beforeSeq ?? total + 1
      const start = Math.max(0, end - request.maxMessages)
      return { records: events.slice(start, Math.max(0, end - 1)), hasMore: start > 0, cursor: total }
    },
  }
  const bridge = new DshBridge({ get: name => name === 'sessionController' ? controller : null })
  const byId = await bridge.findDshMessage('session-x', 'dsh-12')
  assert.equal(byId.seq, 12)
  assert.ok(calls > 1, 'must read more than one page')
  calls = 0
  const byDelivery = await bridge.findDshMessage('session-x', null, 'del-15')
  assert.equal(byDelivery.seq, 15)
  assert.ok(calls > 1)
  assert.equal(await bridge.findDshMessage('session-x', 'missing'), null)

  const broken = new DshBridge({ get: name => name === 'sessionController'
    ? { async events() { throw new Error('storage failure') } }
    : null })
  await assert.rejects(broken.findDshMessage('session-x', 'dsh-1'), /storage failure/)
})

test('clear-queue confirmation is server-issued, expiring, single-use and tied to the exact snapshot', async () => {
  let now = Date.parse('2026-01-01T00:00:00.000Z')
  const { service, bridge, store, owner, seatP, seatM } = await setup({ clock: () => now })
  bridge.queue.nextTurn = ['q-1', 'q-2']
  bridge.queue.nextStep = ['s-1']
  const expected = { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: 1 }
  const issued = await owner('runtime.confirmClear', { seatId: seatP }, expected)
  assert.match(issued.confirmationId, /^confirm_/)
  assert.equal(issued.snapshot.nextTurn, 2)
  assert.equal(issued.snapshot.nextStep, 1)
  assert.equal(issued.snapshot.matrixQueued, 0)
  assert.equal(issued.snapshot.totalQueued, 3)
  assert.ok(Date.parse(issued.expiresAt) > now)

  bridge.queue.nextTurn.push('q-3')
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: issued.confirmationId }, expected),
    error => error.code === 'confirmation_stale',
  )
  assert.equal(bridge.cancels.length, 0)
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: issued.confirmationId }, expected),
    error => error.code === 'confirmation_used',
  )

  const fresh = await owner('runtime.confirmClear', { seatId: seatP }, expected)
  await owner('runtime.stopAndClear', { seatId: seatP, confirmationId: fresh.confirmationId }, expected)
  assert.deepEqual(bridge.cancels.at(-1), { sessionId: 'session-p', keepInbox: false })
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: fresh.confirmationId }, expected),
    error => error.code === 'confirmation_used',
  )

  const expiring = await owner('runtime.confirmClear', { seatId: seatP }, expected)
  now += 61_000
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: expiring.confirmationId }, expected),
    error => error.code === 'confirmation_expired',
  )
  assert.equal(bridge.cancels.length, 1)

  now += 1
  const oldToken = await owner('runtime.confirmClear', { seatId: seatP }, expected)
  const newerToken = await owner('runtime.confirmClear', { seatId: seatP }, expected)
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: oldToken.confirmationId }, expected),
    error => error.code === 'confirmation_superseded',
  )
  bridge.addSession('session-p-new')
  await owner('binding.rebind', { seatId: seatP, sessionId: 'session-p-new' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 1 })
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: newerToken.confirmationId }, { bindingEpoch: 2 }),
    error => error.code === 'confirmation_stale',
  )
  assert.equal(bridge.cancels.length, 1)
  await assert.rejects(
    owner('runtime.stopAndClear', { seatId: seatP, confirmationId: 'client-forged' }, { bindingEpoch: 2 }),
    error => error.code === 'confirmation_invalid',
  )

  const survivingToken = await owner('runtime.confirmClear', { seatId: seatM }, { bindingEpoch: 1 })
  const restarted = new MatrixService({ store, bridge, clock: () => now })
  await restarted.init()
  await assert.rejects(restarted.executeOwner({
    protocol: 1, operationId: op(), matrixId: restarted.state.matrix.id, command: 'runtime.stopAndClear',
    expected: { bindingEpoch: 1 }, payload: { seatId: seatM, confirmationId: survivingToken.confirmationId },
  }), error => error.code === 'confirmation_invalid')
})

test('persistent automatic queue freezes under manual control, survives restart for manual release, and never retargets on rebind', async () => {
  const { service, bridge, store, owner, seatP, seatM } = await setup()
  const { primaryMessage, auto, followup } = await createAuto(service, bridge, seatM)
  const second = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-queued-${++sequence}`, turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'queued second' },
  })
  const queued = service.state.messages[second.result.messageId]
  assert.equal(second.result.queued, true)
  assert.equal(queued.status, 'queued')
  assert.equal(bridge.followups.length, 1)
  assert.equal(queued.targetSessionId, 'session-m')
  assert.equal(queued.targetBindingId, auto.targetBindingId)

  // Manual takeover freezes the queue even when the active turn settles.
  await owner('control.set', { mode: 'manual' }, { matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch })
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', followup.message, 1)
  await service.handleInboxInserted('session-m', followup.message)
  await service.handleInboxClaimed('session-m', followup.message, 1)
  await service.handleUserMessage('session-m', followup.message, 20)
  await service.handleTurnEnd('session-m', 1, { kind: 'completed' }, 21)
  await service.drainQueues()
  assert.equal(queued.status, 'queued')
  assert.equal(bridge.followups.length, 1)

  // A restart keeps the item but still forces manual control.
  const restarted = new MatrixService({ store, bridge })
  await restarted.init()
  assert.equal(restarted.state.matrix.controlMode, 'manual')
  assert.equal(restarted.state.messages[queued.id].status, 'queued')
  await restarted.drainQueues()
  assert.equal(bridge.followups.length, 1)

  // Owner release after restart is the only thing that resumes it.
  const snap = restarted.state
  const primary = snap.seats.find(seat => seat.id === snap.matrix.primarySeatId)
  await restarted.executeOwner({
    protocol: 1, operationId: op(), matrixId: snap.matrix.id, command: 'control.set',
    expected: { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch },
    payload: { mode: 'auto' },
  })
  assert.equal(restarted.state.messages[queued.id].status, 'queued', 'enabling auto must not release a frozen queue')
  await restarted.executeOwner({
    protocol: 1, operationId: op(), matrixId: snap.matrix.id, command: 'queue.release',
    expected: { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch },
    payload: { messageId: queued.id },
  })
  const released = restarted.state.messages[queued.id]
  assert.equal(released.status, 'accepted')
  assert.equal(bridge.followups.length, 2)
  assert.equal(bridge.followups.at(-1).sessionId, 'session-m')
  assert.equal(released.targetSessionId, 'session-m')
  assert.ok(released.evidence.some(item => item.kind === 'queue_released'))
  assert.ok(primary)
})

test('rebinding cancels a queued automatic message instead of delivering it to the new session', async () => {
  const { service, bridge, owner, seatM } = await setup()
  const { auto } = await createAuto(service, bridge, seatM)
  const second = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-queued-${++sequence}`, turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'must not move' },
  })
  const queued = service.state.messages[second.result.messageId]
  assert.equal(queued.status, 'queued')
  bridge.addSession('session-m-new')
  const seat = service.state.seats.find(item => item.id === seatM)
  await owner('binding.rebind', { seatId: seatM, sessionId: 'session-m-new' }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  assert.equal(service.state.messages[queued.id].status, 'cancelled')
  assert.equal(service.state.messages[queued.id].targetSessionId, 'session-m')
  assert.equal(service.state.messages[queued.id].targetBindingId, auto.targetBindingId)
  assert.equal(bridge.followups.length, 1)
  await service.drainQueues()
  assert.equal(bridge.followups.length, 1)
})

test('primary structured task dispatch and reassign keep human acceptance and supersede the old assignment', async () => {
  const { service, bridge, owner, seatP, seatM } = await setup()
  const primaryMessage = await sendHuman(service, seatP, 'plan')
  await enterPrimaryTurn(service, primaryMessage, 1)
  const created = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'task-create-v121', turn: 1, name: 'matrix_task',
    args: { action: 'create', title: 'Structured work', description: 'dispatch me' },
  })
  const task = service.state.tasks.find(item => item.id === created.result.taskId)
  const dispatched = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'task-dispatch-v121', turn: 1, name: 'matrix_task',
    args: { action: 'dispatch', taskId: task.id, seatId: seatM, text: 'please do it', taskVersion: task.version },
  })
  assert.equal(dispatched.result.queued, false)
  assert.equal(task.acceptance, 'pending')
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatM)
  assert.equal(task.stage.assignmentId, task.assignments[0].id)
  const dispatchedMessage = service.state.messages[dispatched.result.messageId]
  assert.equal(dispatchedMessage.origin, 'agent')
  assert.equal(dispatchedMessage.taskId, task.id)
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-m', callId: 'task-dispatch-member', turn: 1, name: 'matrix_task',
      args: { action: 'dispatch', taskId: task.id, seatId: seatP, text: 'not allowed' },
    }),
    error => error.code === 'permission_denied',
  )
  await owner('task.accept', { taskId: task.id, version: task.version })
  assert.equal(task.acceptance, 'accepted')
  const reassigned = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'task-reassign-v121', turn: 1, name: 'matrix_task',
    args: { action: 'reassign', taskId: task.id, seatId: seatM, text: 'do revised work', taskVersion: task.version },
  })
  assert.equal(reassigned.result.acceptance, 'pending')
  assert.equal(task.acceptance, 'pending')
  assert.equal(task.assignments.filter(assignment => !assignment.supersededAt).length, 1)
  assert.equal(task.assignments.filter(assignment => assignment.supersededAt).length, 1)
  assert.ok(task.acceptanceHistory.some(entry => entry.acceptance === 'accepted' && entry.reason === 'reassigned'))
  await owner('task.accept', { taskId: task.id, version: task.version })
  assert.equal(task.acceptance, 'accepted')
  assert.equal(task.acceptedBy, 'owner')
})

test('three task timeout stages emit durable alerts only and never alter status, assignment or acceptance', async () => {
  const { service, bridge, owner, seatM } = await setup()
  await owner('task.timeouts.set', { queuedMs: 0, startedMs: 0, executingMs: 0 }, {})
  const created = await owner('task.create', { title: 'Timed' })
  const task = service.state.tasks.find(item => item.id === created.taskId)
  const dispatched = await owner('task.dispatch', { taskId: task.id, seatId: seatM, text: 'timed work' }, {
    bindingEpoch: 1, taskVersion: task.version,
  })
  const message = service.state.messages[dispatched.messageId]
  const queuedScan = await owner('task.timeouts.scan', {}, {})
  assert.deepEqual(queuedScan.alerts.map(alert => alert.kind), ['queued'])

  const dsh = humanDshMessage(message)
  service.onSessionEventSync('session-m', { type: 'turn/start', data: { turn: 1 } })
  service.onInboxClaimedSync('session-m', dsh, 1)
  await service.handleInboxInserted('session-m', dsh)
  await service.handleInboxClaimed('session-m', dsh, 1)
  const startedScan = await owner('task.timeouts.scan', {}, {})
  assert.deepEqual(startedScan.alerts.map(alert => alert.kind), ['started'])

  await service.handleUserMessage('session-m', dsh, 50)
  const executingScan = await owner('task.timeouts.scan', {}, {})
  assert.deepEqual(executingScan.alerts.map(alert => alert.kind), ['executing'])
  const duplicate = await owner('task.timeouts.scan', {}, {})
  assert.equal(duplicate.count, 0)

  assert.deepEqual(task.alerts.map(alert => alert.kind), ['queued', 'started', 'executing'])
  assert.equal(task.status, 'open')
  assert.equal(task.acceptance, 'pending')
  assert.equal(task.assignments.length, 1)
  assert.equal(bridge.cancels.length, 0)
  assert.equal(bridge.followups.length, 0)
})

test('clear-queue confirmation snapshot includes and clears persisted Matrix automatic queue items', async () => {
  const { service, bridge, owner, seatP, seatM } = await setup()
  await createAuto(service, bridge, seatM)
  const second = await service.executeAgentTool({
    sessionId: 'session-p', callId: `call-queued-clear-${++sequence}`, turn: 1, name: 'matrix_send',
    args: { targetSeatId: seatM, text: 'queued to clear' },
  })
  const queued = service.state.messages[second.result.messageId]
  assert.equal(queued.status, 'queued')
  const issued = await owner('runtime.confirmClear', { seatId: seatM }, { bindingEpoch: 1 })
  assert.equal(issued.snapshot.matrixQueued, 1)
  assert.equal(issued.snapshot.totalQueued, 1)
  const cleared = await owner('runtime.stopAndClear', { seatId: seatM, confirmationId: issued.confirmationId }, { bindingEpoch: 1 })
  assert.equal(cleared.consumed, true)
  assert.deepEqual(cleared.cancelledQueued, [queued.id])
  assert.equal(service.state.messages[queued.id].status, 'cancelled')
  assert.equal(bridge.cancels.at(-1).keepInbox, false)
})

test('text attachment reading is bounded, media-type gated, withdrawal-aware and rejects binary bytes', async () => {
  const { service, bridge, owner } = await setup()
  const upload = await owner('uploads.record', {
    uploadId: 'upload-text-v121', name: 'note.txt', bytes: 26, sha256: 'abc', mediaType: 'text/plain',
    attachmentRef: { attachmentId: 'att-text', name: 'note.txt', bytes: 26 },
  })
  assert.equal(upload.uploadId, 'upload-text-v121')
  const published = await owner('doc.publishAttachment', { title: 'Text attachment', uploadId: 'upload-text-v121', sha256: 'abc' })
  bridge.attachment = Buffer.from('hello attachment text body')
  const full = await service.agentToolDoc('session-m', { action: 'read', docId: published.docId, revision: 1 })
  assert.equal(full.readable, true)
  assert.equal(full.text, 'hello attachment text body')
  assert.equal(full.truncated, false)
  const partial = await service.agentToolDoc('session-m', { action: 'read', docId: published.docId, revision: 1, maxBytes: 5 })
  assert.equal(partial.text, 'hello')
  assert.equal(partial.returnedBytes, 5)
  assert.equal(partial.truncated, true)

  const binaryUpload = await owner('uploads.record', {
    uploadId: 'upload-bin-v121', name: 'image.png', bytes: 8, sha256: 'def', mediaType: 'image/png',
    attachmentRef: { attachmentId: 'att-bin', name: 'image.png', bytes: 8 },
  })
  const binaryDoc = await owner('doc.publishAttachment', { title: 'Binary', uploadId: binaryUpload.uploadId, sha256: 'def' })
  const binary = await service.agentToolDoc('session-m', { action: 'read', docId: binaryDoc.docId, revision: 1 })
  assert.equal(binary.readable, false)
  assert.equal(binary.reason, 'unsupported_media_type')

  bridge.attachment = Buffer.from([0x61, 0x00, 0x62])
  await assert.rejects(
    service.agentToolDoc('session-m', { action: 'read', docId: published.docId, revision: 1 }),
    error => error.code === 'attachment_not_text',
  )
  await owner('doc.withdraw', { docId: published.docId, revision: 1 })
  await assert.rejects(
    service.agentToolDoc('session-m', { action: 'read', docId: published.docId, revision: 1 }),
    error => error.code === 'doc_withdrawn',
  )
})

test('DshBridge attachment prefix reading caps bytes and detects truncation', async () => {
  const bridge = new DshBridge({
    get: name => name === 'attachments'
      ? {
          async readFileStream() {
            async function* chunks() {
              yield Buffer.from('abc')
              yield Buffer.from('def')
            }
            return chunks()
          },
        }
      : null,
  })
  const prefix = await bridge.readAttachmentPrefix({ attachmentId: 'x' }, 5, AbortSignal.timeout(1000))
  assert.equal(prefix.buffer.toString('utf8'), 'abcde')
  assert.equal(prefix.returnedBytes, 5)
  assert.equal(prefix.truncated, true)
  const exact = await bridge.readAttachmentPrefix({ attachmentId: 'x' }, 6, AbortSignal.timeout(1000))
  assert.equal(exact.buffer.toString('utf8'), 'abcdef')
  assert.equal(exact.truncated, false)
})
