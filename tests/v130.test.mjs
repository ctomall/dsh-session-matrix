import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let counter = 0
const nextOp = () => `op-v130-${++counter}`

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
  let now = 1_800_100_000_000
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
  await owner('matrix.create', { name: 'Auto Review' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatF = (await owner('seat.create', { label: '前端' })).seatId
  const seatB = (await owner('seat.create', { label: '后端' })).seatId
  const seatR = (await owner('seat.create', { label: '审查' })).seatId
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
  return { service, bridge, owner, seatP, seatF, seatB, seatR }
}

function dshMessageFor(message, turn, seq) {
  return {
    id: `dsh-v130-${turn}-${seq}`,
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

async function createReviewTask(service, owner, seatId, sessionId, title, seq) {
  const seat = service.state.seats.find(item => item.id === seatId)
  const created = await owner('task.create', { title, description: `${title} description`, seatId }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch,
  })
  await enterMatrixTurn(service, sessionId, created.messageId, 1, seq)
  await service.executeAgentTool({
    sessionId, callId: `report-review-${seq}`, turn: 1, name: 'matrix_task',
    args: { action: 'report', taskId: created.taskId, status: 'review', report: `${title} 已完成，提交复核。` },
  })
  await finishMatrixTurn(service, sessionId, 1, seq + 1)
  const task = service.state.tasks.find(item => item.id === created.taskId)
  return { task, created }
}

test('review handoff auto-detects the review seat, notifies once per version, and does not create an assignment', async () => {
  const { service, bridge, owner, seatR } = await setup()
  const { task } = await createReviewTask(service, owner, service.state.seats.find(seat => seat.label === '前端').id, 'session-f', '前端 P0：待评审', 10)
  assert.equal(service._reviewerSeat().id, seatR)
  const beforeAssignments = task.assignments.length
  const result = await service.sweepReviewHandoffs()
  assert.equal(result.reason, 'notified')
  assert.equal(result.notified.length, 1)
  const receipt = result.notified[0]
  assert.equal(receipt.taskId, task.id)
  assert.equal(receipt.seatId, seatR)
  assert.equal(task.assignments.length, beforeAssignments)
  assert.equal(task.reviewNotifiedVersion, task.version)
  assert.equal(task.reviewNotifiedSeatId, seatR)
  const message = service.state.messages[receipt.messageId]
  assert.equal(message.origin, 'agent')
  assert.equal(message.originSeatId, service.state.matrix.primarySeatId)
  assert.equal(message.targetSeatId, seatR)
  assert.match(message.text, /^\[自动评审\]/)
  assert.match(message.text, /matrix_task action=accept/)
  assert.equal(service.state.chains[message.chainId].rootKind, 'agent')
  assert.equal(bridge.followups.length, 1)
  assert.equal(service.state.audit.filter(entry => entry.kind === 'task.review_notified').length, 1)
  const repeated = await service.sweepReviewHandoffs()
  assert.equal(repeated.notified.length, 0)
  assert.equal(repeated.reason, 'no_review_tasks')
  const reviewerState = await service.agentState('session-r')
  assert.equal(reviewerState.isReviewer, true)
  assert.equal(reviewerState.matrix.effectiveReviewerSeatId, seatR)
  assert.ok(reviewerState.reviewTasks.some(item => item.taskId === task.id))
})

test('reviewer confirmation accepts the task, unauthorized seats are rejected, and acceptance unlocks dependent auto-claim', async () => {
  const { service, bridge, owner, seatF, seatR } = await setup()
  const { task: prerequisite } = await createReviewTask(service, owner, seatF, 'session-f', '后端 P0：待评审', 20)
  const dependent = await owner('task.create', {
    title: '审查 P0：复核前置', description: 'wait for the reviewer acceptance',
    dependencies: [prerequisite.id],
  })
  const blocked = await service.sweepAutoClaims()
  assert.equal(blocked.claimed.length, 0)
  const handoff = await service.sweepReviewHandoffs()
  assert.equal(handoff.notified.length, 1)
  const noticeId = handoff.notified[0].messageId
  assert.equal(handoff.notified[0].seatId, seatR)
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-f', callId: 'not-reviewer', turn: 2, name: 'matrix_task',
      args: { action: 'accept', taskId: prerequisite.id },
    }),
    error => error.code === 'not_reviewer',
  )
  await enterMatrixTurn(service, 'session-r', noticeId, 1, 30)
  await assert.rejects(
    service.executeAgentTool({
      sessionId: 'session-r', callId: 'stale-accept', turn: 1, name: 'matrix_task',
      args: { action: 'accept', taskId: prerequisite.id, taskVersion: prerequisite.version + 1 },
    }),
    error => error.code === 'task_version_conflict',
  )
  const accepted = await service.executeAgentTool({
    sessionId: 'session-r', callId: 'reviewer-accept', turn: 1, name: 'matrix_task',
    args: { action: 'accept', taskId: prerequisite.id, taskVersion: prerequisite.version },
  })
  assert.equal(accepted.result.acceptance, 'accepted')
  assert.equal(accepted.result.acceptedBy, 'reviewer')
  assert.equal(service.state.tasks.find(item => item.id === prerequisite.id).acceptedBySeatId, seatR)
  assert.ok(service.state.tasks.find(item => item.id === prerequisite.id).acceptanceHistory.some(entry => entry.by === 'reviewer' && entry.acceptance === 'accepted'))
  await finishMatrixTurn(service, 'session-r', 1, 31)
  const claimed = await service.sweepAutoClaims()
  assert.equal(claimed.claimed.length, 1)
  const dependentTask = service.state.tasks.find(item => item.id === dependent.taskId)
  assert.equal(dependentTask.assignments[0].seatId, seatR)
  assert.equal(dependentTask.assignments[0].claimedBy, 'auto')
  assert.equal(bridge.followups.length, 2)
})

test('reviewer.set configures a reviewer, rejects the primary seat, and clearing falls back to label detection', async () => {
  const { service, owner, seatP, seatB, seatR } = await setup()
  assert.equal(service._reviewerSeat().id, seatR)
  await owner('reviewer.set', { seatId: seatB }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  assert.equal(service._reviewerSeat().id, seatB)
  assert.equal(service.state.matrix.reviewerSeatId, seatB)
  await assert.rejects(
    owner('reviewer.set', { seatId: seatP }, {
      matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
    }),
    error => error.code === 'invalid_target',
  )
  await owner('reviewer.set', { seatId: null }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  assert.equal(service.state.matrix.reviewerSeatId, undefined)
  assert.equal(service._reviewerSeat().id, seatR)
})

test('review handoff waits while the reviewer has an active Matrix message', async () => {
  const { service, owner, seatR } = await setup()
  const { task } = await createReviewTask(service, owner, service.state.seats.find(seat => seat.label === '后端').id, 'session-b', '后端 P1：待评审', 40)
  const seat = service.state.seats.find(item => item.id === seatR)
  const notice = await owner('message.send', { seatId: seatR, text: '先回来一个非评审消息' }, {
    matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch,
  })
  const skipped = await service.sweepReviewHandoffs()
  assert.equal(skipped.reason, 'reviewer_busy')
  assert.equal(skipped.notified.length, 0)
  assert.notEqual(task.reviewNotifiedVersion, task.version)
  await enterMatrixTurn(service, 'session-r', notice.messageId, 1, 50)
  await finishMatrixTurn(service, 'session-r', 1, 51)
  const notified = await service.sweepReviewHandoffs()
  assert.equal(notified.notified.length, 1)
  assert.equal(notified.notified[0].seatId, seatR)
})

test('owner can return an accepted task and it no longer auto-notifies or auto-accepts', async () => {
  const { service, owner, seatF } = await setup()
  const { task } = await createReviewTask(service, owner, seatF, 'session-f', '前端 P1：待验收', 60)
  await owner('task.update', { taskId: task.id, version: task.version, acceptance: 'returned', status: 'in_progress' }, {})
  const current = service.state.tasks.find(item => item.id === task.id)
  assert.equal(current.acceptance, 'returned')
  assert.equal(current.status, 'in_progress')
  const result = await service.sweepReviewHandoffs()
  assert.equal(result.notified.length, 0)
  assert.equal(result.reason, 'no_review_tasks')
})
