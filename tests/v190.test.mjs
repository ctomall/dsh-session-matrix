import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let counter = 0
const nextOp = () => `op-v190-${++counter}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.followups = []
  }
  addSession(sessionId) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd: '/tmp/matrix-test',
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async promptHuman() { return { accepted: true } }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async paneSnapshot() { return [] }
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
  await owner('matrix.create', { name: 'Role Report' })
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

function dshMessageFor(message, seq) {
  return {
    id: `dsh-${seq}`,
    role: 'user',
    content: [{ type: 'text', text: message.text }],
    source: { kind: 'user', rpcId: message.deliveryId },
  }
}

async function enterMatrixTurn(service, sessionId, messageId, turn = 1, seq = 10) {
  const message = service.state.messages[messageId]
  service.onSessionEventSync(sessionId, { type: 'turn/start', data: { turn } })
  const dsh = dshMessageFor(message, seq)
  service.onInboxClaimedSync(sessionId, dsh, turn)
  await service.handleInboxInserted(sessionId, dsh)
  await service.handleInboxClaimed(sessionId, dsh, turn)
  await service.handleUserMessage(sessionId, dsh, seq)
  return dsh
}

async function finishMatrixTurn(service, sessionId, turn, seq = 11) {
  await service.handleTurnEnd(sessionId, turn, { kind: 'completed' }, seq)
}

async function sendHuman(service, seatId, text) {
  const seat = service.state.seats.find(item => item.id === seatId)
  return (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix.id, command: 'message.send',
    expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch },
    payload: { seatId, text },
  })).result
}

async function tool(service, sessionId, name, args, turn = 1, callId = `call-${++counter}`) {
  return (await service.executeAgentTool({ sessionId, callId, turn, name, args })).result
}

test('requiredRole filters claimableTasks and manual claim by the member seat label', async () => {
  const { service, owner, seatB, seatF } = await setup()
  const backend = await owner('task.create', { title: '并发锁修复', requiredRole: '后端' })
  const frontend = await owner('task.create', { title: '界面交互优化', requiredRole: '前端' })
  const generic = await owner('task.create', { title: '发布说明整理' })

  const backendState = await service.agentState('session-b')
  assert.deepEqual(backendState.claimableTasks.map(task => task.taskId), [backend.taskId, generic.taskId])
  assert.equal(backendState.claimableTasks[0].requiredRole, '后端')
  const frontendState = await service.agentState('session-f')
  assert.deepEqual(frontendState.claimableTasks.map(task => task.taskId), [frontend.taskId, generic.taskId])

  const genericTask = service.state.tasks.find(task => task.id === generic.taskId)
  const roleUpdated = await owner('task.update', {
    taskId: generic.taskId, requiredRole: '前端', version: genericTask.version,
  })
  assert.equal(roleUpdated.status, 'open')
  assert.equal(service.state.tasks.find(task => task.id === generic.taskId).requiredRole, '前端')
  const backendAfterUpdate = await service.agentState('session-b')
  assert.deepEqual(backendAfterUpdate.claimableTasks.map(task => task.taskId), [backend.taskId])

  service.onSessionEventSync('session-b', { type: 'turn/start', data: { turn: 1 } })
  await assert.rejects(
    tool(service, 'session-b', 'matrix_task', { action: 'claim', taskId: frontend.taskId }),
    error => error.code === 'permission_denied',
  )
  const claimed = await tool(service, 'session-b', 'matrix_task', { action: 'claim' })
  assert.equal(claimed.taskId, backend.taskId)
  assert.equal(claimed.messageId, null)
  const task = service.state.tasks.find(item => item.id === backend.taskId)
  assert.equal(task.assignments[0].seatId, seatB)
  assert.equal(task.assignments[0].claimedBy, 'member')
  assert.equal(task.assignments[0].messageId, null)
  assert.deepEqual((await service.agentState('session-b')).claimableTasks, [], 'a busy member sees no further claimable work')
  assert.ok(seatF)
})

test('automatic claim matches requiredRole without a title prefix', async () => {
  const { service, owner, seatF, seatB } = await setup()
  const roleTask = await owner('task.create', { title: '并发锁修复', requiredRole: '后端', description: 'role-only work' })
  const generic = await owner('task.create', { title: '通用整理任务', description: 'generic work' })
  const swept = await service.sweepAutoClaims()
  assert.equal(swept.claimed.length, 2)
  const roleEntity = service.state.tasks.find(task => task.id === roleTask.taskId)
  const genericEntity = service.state.tasks.find(task => task.id === generic.taskId)
  assert.equal(roleEntity.assignments[0].seatId, seatB)
  assert.equal(genericEntity.assignments[0].seatId, seatF)
  const roleMessage = service.state.messages[swept.claimed.find(item => item.taskId === roleTask.taskId).messageId]
  assert.match(roleMessage.text, /已按职务「后端」为你领取任务/)
  assert.match(roleMessage.text, /matrix_task action=report status=review/)
  assert.match(roleMessage.text, /无需再向主控转发/)
})

test('a primary create auto-dispatches to the unique seat with the required role', async () => {
  const { service, seatB } = await setup()
  const dispatched = await tool(service, 'session-p', 'matrix_task', {
    action: 'create', title: '数据库迁移检查', requiredRole: '后端',
  })
  assert.equal(dispatched.dispatch.ok, true)
  assert.equal(dispatched.dispatch.targetSeatId, seatB)
  assert.equal(dispatched.dispatch.reason, 'required_role')
})

test('a member completion report is required, stored on the task, flows to the board and reviewer handoff', async () => {
  const { service, owner, seatF, seatR } = await setup()
  const seat = service.state.seats.find(item => item.id === seatF)
  const created = await owner('task.create', {
    title: '修复登录重试', requiredRole: '前端', seatId: seatF,
  }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  await enterMatrixTurn(service, 'session-f', created.messageId, 1, 30)

  await assert.rejects(
    tool(service, 'session-f', 'matrix_task', { action: 'report', taskId: created.taskId, status: 'review' }, 1, 'no-report'),
    error => error.code === 'report_required',
  )
  let task = service.state.tasks.find(item => item.id === created.taskId)
  assert.equal(task.status, 'open')
  assert.equal(task.reports.length, 0)

  const reportText = '已修复重试逻辑，补充回归测试；截图与日志见项目目录。'
  const reported = await tool(service, 'session-f', 'matrix_task', {
    action: 'report', taskId: created.taskId, status: 'review', report: reportText,
  }, 1, 'with-report')
  assert.equal(reported.status, 'review')
  assert.equal(reported.reportCount, 1)
  assert.equal(reported.latestReport.text, reportText)
  task = service.state.tasks.find(item => item.id === created.taskId)
  assert.equal(task.reports.length, 1)
  assert.equal(task.reports[0].seatId, seatF)
  assert.equal(task.reports[0].status, 'review')
  assert.equal(task.requiredRole, '前端')

  const memberState = await service.agentState('session-f')
  const own = memberState.tasks.find(item => item.taskId === created.taskId)
  assert.equal(own.latestReport.text, reportText)
  const entry = service.sessionTaskEntry('session-f')
  assert.equal(entry.tasks.find(item => item.taskId === created.taskId).latestReport.text, reportText)
  const board = await service.agentBoard('session-p', { status: 'all' })
  assert.equal(board.tasks.find(item => item.taskId === created.taskId).latestReport.text, reportText)

  await finishMatrixTurn(service, 'session-f', 1, 31)
  const handoff = await service.sweepReviewHandoffs()
  assert.equal(handoff.notified.length, 1)
  const reviewMessage = service.state.messages[handoff.notified[0].messageId]
  assert.equal(reviewMessage.targetSeatId, seatR)
  assert.match(reviewMessage.text, /完成汇报（前端）/)
  assert.match(reviewMessage.text, new RegExp(reportText))
})

test('owner can change or clear a task role and the board snapshot carries latest reports', async () => {
  const { service, owner } = await setup()
  const created = await owner('task.create', { title: '测试角色变更' })
  const task = service.state.tasks.find(item => item.id === created.taskId)
  await owner('task.update', { taskId: task.id, requiredRole: '后端', version: task.version })
  assert.equal(task.requiredRole, '后端')
  const next = await owner('task.update', { taskId: task.id, requiredRole: null, version: task.version })
  assert.equal(next.status, 'open')
  assert.equal(task.requiredRole, null)

  task.reports = [{
    id: 'report_legacy_shape', at: '2026-12-31T00:00:00.000Z', seatId: 'seat_member',
    seatLabel: '成员', actor: 'member', status: 'review', text: '离线数据也应保留汇报。',
  }]
  task.latestReport = task.reports[0]
  const snapshot = service._publicSnapshot()
  assert.equal(snapshot.tasks.find(item => item.id === task.id).latestReport.text, '离线数据也应保留汇报。')
})
