import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MatrixHub } from '../plugin/host/groups.js'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const nextOp = () => `op-v170-${++sequence}`
const nextCall = () => `call-v170-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
    this.personas = []
  }
  addSession(sessionId, cwd = '/tmp/matrix-v170') {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd,
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    const session = this.sessions.get(sessionId)
    if (!session) return { eligible: false, reason: 'Session does not exist.' }
    if (session.parentSessionId || session.origin) return { eligible: false, reason: 'Not ordinary top level.' }
    return { eligible: true, session: { sessionId, running: session.running, cwd: session.cwd } }
  }
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession(sessionId, keepInbox) {
    this.cancels.push({ sessionId, keepInbox })
    return true
  }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
  async paneSnapshot() { return [] }
  async injectPersona(sessionId, { label, persona }) {
    this.personas.push({ sessionId, label, persona })
    return { messageId: `persona-${this.personas.length}`, seq: 5 }
  }
}

function makeClock(start = Date.parse('2026-12-20T00:00:00.000Z')) {
  let now = start
  return {
    clock: () => now,
    advance(ms) { now += ms },
    set(ms) { now = ms },
  }
}

function dshMessageFor(message, turn, seq) {
  return {
    id: `dsh-v170-${turn}-${seq}`,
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

async function setup({ clock } = {}) {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const time = clock ?? makeClock()
  const service = new MatrixService({ store, bridge, clock: time.clock })
  await service.init()
  for (const suffix of ['p', 'f', 'b', 'r']) bridge.addSession(`session-${suffix}`)
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'v1.7 Board' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatF = (await owner('seat.create', { label: '前端' })).seatId
  const seatB = (await owner('seat.create', { label: '后端' })).seatId
  const seatR = (await owner('seat.create', { label: '审查' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatF, 'session-f'], [seatB, 'session-b'], [seatR, 'session-r']]) {
    const seat = service.state.seats.find(item => item.id === seatId)
    await owner('binding.bind', { seatId, sessionId }, {
      matrixRevision: service.state.matrix.revision,
      bindingEpoch: seat.bindingEpoch,
    })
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
  const tool = (sessionId, name, args, callId = nextCall()) => service.executeAgentTool({
    sessionId, callId, turn: 1, name, args,
  })
  const sendHuman = async (seatId, text) => {
    const seat = service.state.seats.find(item => item.id === seatId)
    return (await service.executeOwner({
      protocol: 1, operationId: nextOp(), matrixId: service.state.matrix.id, command: 'message.send',
      expected: { controlEpoch: service.state.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch },
      payload: { seatId, text },
    })).result
  }
  return { service, bridge, store, owner, tool, sendHuman, seatP, seatF, seatB, seatR, time }
}

const bindingExpected = (service, seatId) => {
  const seat = service.state.seats.find(item => item.id === seatId)
  return { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch }
}

test('superseded is terminal, records reason/replacedBy/actor/time and settles dependencies', async () => {
  const { service, owner, seatF } = await setup()
  const old = await owner('task.create', {
    title: '前端：P1 M2 旧任务',
    seatId: seatF,
  }, bindingExpected(service, seatF))
  const replacement = await owner('task.create', { title: '前端：后续替代任务' })
  await owner('task.accept', { taskId: replacement.taskId, version: replacement.version })
  const task = service.state.tasks.find(item => item.id === old.taskId)
  const versionBefore = task.version
  const superseded = await owner('task.supersede', {
    taskId: task.id,
    reason: '已被后续任务覆盖，代码与测试已核对',
    replacedBy: replacement.taskId,
    version: task.version,
  })
  assert.equal(superseded.status, 'superseded')
  assert.equal(superseded.replacedBy, replacement.taskId)
  assert.equal(superseded.supersededReason, '已被后续任务覆盖，代码与测试已核对')
  assert.equal(superseded.supersededBy, 'owner')
  assert.ok(superseded.supersededAt)
  assert.equal(superseded.previousStatus, 'open')
  assert.equal(superseded.version, versionBefore + 1)
  assert.equal(task.status, 'superseded')
  assert.equal(task.supersededFromStatus, 'open')
  assert.equal(task.alerts.length, 0)
  assert.ok(service.state.audit.some(entry => entry.kind === 'task.superseded'
    && entry.data.taskId === task.id
    && entry.data.reason === '已被后续任务覆盖，代码与测试已核对'
    && entry.data.replacedBy === replacement.taskId))

  assert.equal(service._seatHasActiveWork(seatF), false)
  const member = await service.agentState('session-f')
  const row = member.tasks.find(item => item.taskId === task.id)
  assert.equal(row.assigned, true)
  assert.equal(row.terminal, true)
  assert.equal(row.activeAssignment, false)
  assert.equal(row.activeWork, false)
  assert.equal(row.health.stale, false)
  assert.equal(member.summary.activeWork, 0)
  assert.equal(member.summary.activeAssignment, 0)
  assert.equal(member.board, null)

  for (const [command, payload] of [
    ['task.dispatch', { taskId: task.id, seatId: seatF }],
    ['task.reassign', { taskId: task.id, seatId: seatF }],
    ['task.accept', { taskId: task.id }],
    ['task.update', { taskId: task.id, status: 'open', version: task.version }],
    ['task.supersede', { taskId: task.id, reason: '再次取代' }],
  ]) {
    await assert.rejects(owner(command, payload), error => error.code === 'task_not_open', `${command} must reject a superseded task`)
  }

  const dependent = await owner('task.create', {
    title: '前端：依赖已取代任务的新工作',
    dependencies: [task.id],
    seatId: seatF,
  }, bindingExpected(service, seatF))
  assert.ok(dependent.messageId, 'a superseded dependency must be treated as settled for dispatch')
  const dependentTask = service.state.tasks.find(item => item.id === dependent.taskId)
  assert.equal(dependentTask.status, 'open')
  assert.ok(dependentTask.assignments.some(assignment => assignment.seatId === seatF))
  assert.equal(service._seatHasActiveWork(seatF), true)
})

test('a superseded task does not block a member manual claim', async () => {
  const { service, owner, tool, sendHuman, seatF, seatP } = await setup()
  const old = await owner('task.create', {
    title: '前端：旧任务',
    seatId: seatF,
  }, bindingExpected(service, seatF))
  const superseded = await tool('session-p', 'matrix_task', {
    action: 'supersede',
    taskId: old.taskId,
    reason: '已被后续任务取代',
  })
  assert.equal(superseded.result.supersededBy, 'agent')
  assert.equal(superseded.result.supersededBySeatId, seatP)
  assert.equal(service._seatHasActiveWork(seatF), false)

  const fresh = await owner('task.create', { title: '通用新任务' })
  const trigger = await sendHuman(seatF, '请领取新的通用任务')
  await enterMatrixTurn(service, 'session-f', trigger.messageId, 1, 20)
  const claimed = await tool('session-f', 'matrix_task', { action: 'claim' })
  assert.equal(claimed.result.taskId, fresh.taskId)
  const task = service.state.tasks.find(item => item.id === fresh.taskId)
  assert.equal(task.status, 'in_progress')
  assert.equal(task.assignments.length, 1)
  assert.equal(task.assignments[0].seatId, seatF)
  assert.equal(task.assignments[0].claimedBy, 'member')
  await finishMatrixTurn(service, 'session-f', 1, 21)
})

test('a superseded task does not block automatic claim for its former seat', async () => {
  const { service, owner, tool, seatF } = await setup()
  const old = await owner('task.create', {
    title: '前端：占用中的旧任务',
    seatId: seatF,
  }, bindingExpected(service, seatF))
  await enterMatrixTurn(service, 'session-f', old.messageId, 1, 30)
  await finishMatrixTurn(service, 'session-f', 1, 31)
  await tool('session-p', 'matrix_task', {
    action: 'supersede',
    taskId: old.taskId,
    reason: '等待后续任务接管',
  })
  const next = await owner('task.create', { title: '前端 P1：自动领取验证' })
  const swept = await service.sweepAutoClaims()
  assert.equal(swept.claimed.length, 1)
  const claimedTask = service.state.tasks.find(item => item.id === next.taskId)
  assert.equal(claimedTask.status, 'in_progress')
  assert.equal(claimedTask.assignments[0].seatId, seatF)
  assert.equal(claimedTask.assignments[0].claimedBy, 'auto')
  assert.equal(service.state.tasks.find(item => item.id === old.taskId).status, 'superseded')
})

test('reviewer acceptance still works and a superseded review task is never accepted', async () => {
  const { service, owner, tool, seatF, seatR } = await setup()
  const first = await owner('task.create', { title: '前端：待取代的复核任务', seatId: seatF }, bindingExpected(service, seatF))
  const firstTask = service.state.tasks.find(item => item.id === first.taskId)
  await owner('task.update', { taskId: firstTask.id, status: 'review', version: firstTask.version }, {})
  await owner('task.supersede', { taskId: firstTask.id, reason: '被后续任务覆盖' })
  assert.equal(service.boardSummary().pendingAcceptance, 0)
  await assert.rejects(
    tool('session-r', 'matrix_task', { action: 'accept', taskId: firstTask.id }),
    error => error.code === 'task_not_in_review',
  )

  const second = await owner('task.create', { title: '前端：正常复核任务', seatId: seatF }, bindingExpected(service, seatF))
  const secondTask = service.state.tasks.find(item => item.id === second.taskId)
  await owner('task.update', { taskId: secondTask.id, status: 'review', version: secondTask.version }, {})
  const accepted = await tool('session-r', 'matrix_task', {
    action: 'accept',
    taskId: secondTask.id,
    taskVersion: secondTask.version,
  })
  assert.equal(accepted.result.status, 'done')
  assert.equal(accepted.result.acceptance, 'accepted')
  assert.equal(accepted.result.acceptedBy, 'reviewer')
  assert.equal(accepted.result.acceptedBySeatId ?? service.state.tasks.find(item => item.id === secondTask.id).acceptedBySeatId, seatR)
})

test('activeAssignment/activeWork distinguish history from current work and the primary sees the whole group', async () => {
  const { service, owner, seatF, seatB } = await setup()
  const done = await owner('task.create', { title: '前端：已完成任务', seatId: seatF }, bindingExpected(service, seatF))
  await owner('task.accept', { taskId: done.taskId, version: done.version })
  const review = await owner('task.create', { title: '前端：待复核任务', seatId: seatF }, bindingExpected(service, seatF))
  const reviewTask = service.state.tasks.find(item => item.id === review.taskId)
  await owner('task.update', { taskId: reviewTask.id, status: 'review', version: reviewTask.version }, {})
  const active = await owner('task.create', { title: '前端：在办任务', seatId: seatF }, bindingExpected(service, seatF))
  const other = await owner('task.create', { title: '后端：其他席位任务', seatId: seatB }, bindingExpected(service, seatB))
  await owner('task.update', { taskId: active.taskId, status: 'in_progress', version: service.state.tasks.find(task => task.id === active.taskId).version }, {})
  await owner('task.update', { taskId: other.taskId, status: 'in_progress', version: service.state.tasks.find(task => task.id === other.taskId).version }, {})
  const unassigned = await owner('task.create', { title: '通用未分派任务' })

  const member = await service.agentState('session-f')
  assert.equal(member.tasks.length, 3)
  assert.equal(member.summary.total, 3)
  assert.equal(member.summary.terminal, 1)
  assert.equal(member.summary.activeAssignment, 2)
  assert.equal(member.summary.activeWork, 1)
  assert.equal(member.summary.pendingAcceptance, 1)
  const doneRow = member.tasks.find(row => row.taskId === done.taskId)
  assert.equal(doneRow.assigned, true)
  assert.equal(doneRow.terminal, true)
  assert.equal(doneRow.activeAssignment, false, 'a done task must not be shown as an active assignment')
  assert.equal(doneRow.activeWork, false)
  const reviewRow = member.tasks.find(row => row.taskId === review.taskId)
  assert.equal(reviewRow.terminal, false)
  assert.equal(reviewRow.activeAssignment, true)
  assert.equal(reviewRow.activeWork, false)
  assert.equal(reviewRow.pendingAcceptance, true)
  const activeRow = member.tasks.find(row => row.taskId === active.taskId)
  assert.equal(activeRow.activeAssignment, true)
  assert.equal(activeRow.activeWork, true)
  assert.equal(member.board, null)

  const primary = await service.agentState('session-p')
  assert.ok(primary.board)
  assert.equal(primary.board.scope, 'group')
  assert.equal(primary.board.summary.total, 5)
  assert.equal(primary.board.summary.unfinished, 4)
  assert.equal(primary.board.summary.activeWork, 2)
  assert.equal(primary.board.summary.activeAssignment, 3)
  assert.equal(primary.board.summary.pendingAcceptance, 1)
  assert.equal(primary.board.summary.unassigned, 1)
  assert.equal(primary.board.summary.terminal, 1)
  assert.equal(primary.board.unfinished.total, 4)
  assert.equal(primary.board.activeWork.total, 2)
  assert.equal(primary.board.pendingAcceptance.total, 1)
  assert.ok(primary.board.activeWork.tasks.some(row => row.taskId === other.taskId), 'primary must see other seats’ active work')
  assert.ok(primary.board.summary.activeWorkSeatIds.includes(seatF))
  assert.ok(primary.board.summary.activeWorkSeatIds.includes(seatB))
  assert.equal(primary.tasks.length, 0)

  const board = await service.agentBoard('session-p', {})
  assert.equal(board.matched, 4)
  assert.ok(board.tasks.every(row => !row.terminal))
  assert.equal((await service.agentBoard('session-p', { unassigned: true })).tasks[0].taskId, unassigned.taskId)
  assert.equal((await service.agentBoard('session-p', { seatId: seatB })).tasks[0].taskId, other.taskId)
  assert.equal((await service.agentBoard('session-p', { status: 'in_progress' })).matched, 2)
  assert.equal((await service.agentBoard('session-p', { status: 'all' })).matched, 5)
  assert.equal((await service.agentBoard('session-p', { includeTerminal: true })).matched, 5)
  await assert.rejects(
    service.agentBoard('session-f', {}),
    error => error.code === 'permission_denied',
  )
  await assert.rejects(
    service.agentBoard('session-r', {}),
    error => error.code === 'permission_denied',
  )
  await assert.rejects(
    service.agentBoard('session-p', { status: 'not-a-status' }),
    error => error.code === 'invalid_request',
  )
})

test('board health derives stale and possibly covered warnings without mutating or closing tasks', async () => {
  const clock = makeClock()
  const { service, owner, seatF, seatB } = await setup({ clock })
  const old = await owner('task.create', {
    title: '后端：P1 M2 账号管理、配对会话、命令队列与只读 Worker API',
    seatId: seatB,
  }, bindingExpected(service, seatB))
  const oldTask = service.state.tasks.find(item => item.id === old.taskId)
  const oldVersion = oldTask.version
  clock.advance(60 * 1000)

  const replacement = await owner('task.create', {
    title: '后端：真实配对 Worker 与账号命令集成',
  })
  await owner('task.accept', { taskId: replacement.taskId, version: replacement.version })
  const unique = await owner('task.create', {
    title: '前端：完全独立且没有后续任务的长期工作',
    seatId: seatF,
  }, bindingExpected(service, seatF))
  const uniqueTask = service.state.tasks.find(item => item.id === unique.taskId)
  const uniqueVersion = uniqueTask.version
  clock.advance(13 * 60 * 60 * 1000)

  assert.equal(service.boardSummary().stale, 2)
  assert.equal(service.boardSummary().possibleCovered, 1)
  const staleBoard = await service.agentBoard('session-p', { stale: true })
  assert.equal(staleBoard.matched, 2)
  const oldRow = staleBoard.tasks.find(row => row.taskId === oldTask.id)
  assert.ok(oldRow.health.warnings.some(warning => warning.code === 'no_progress'))
  assert.ok(oldRow.health.warnings.some(warning => warning.code === 'possibly_covered'))
  assert.equal(oldRow.health.possibleReplacedBy[0].taskId, replacement.taskId)
  const uniqueRow = staleBoard.tasks.find(row => row.taskId === uniqueTask.id)
  assert.ok(uniqueRow.health.warnings.some(warning => warning.code === 'no_progress'))
  assert.equal(uniqueRow.health.possibleReplacedBy.length, 0)

  assert.equal(oldTask.status, 'open', 'health must not close the task')
  assert.equal(oldTask.version, oldVersion)
  assert.equal(oldTask.health, undefined, 'health is derived and never persisted onto task state')
  assert.equal(uniqueTask.status, 'open')
  assert.equal(uniqueTask.version, uniqueVersion)

  const snapshot = service.snapshot()
  assert.equal(snapshot.board.summary.stale, 2)
  assert.ok(snapshot.board.staleTaskIds.includes(oldTask.id))
  assert.ok(snapshot.tasks.find(task => task.id === oldTask.id).health.stale)

  const primary = await service.agentState('session-p')
  assert.equal(primary.board.summary.stale, 2)
  assert.equal(primary.board.stale.total, 2)
  assert.ok(primary.board.possibleCovered.tasks.some(row => row.taskId === oldTask.id))

  await owner('limits.update', { staleTaskMs: 7 * 24 * 60 * 60 * 1000 }, {
    matrixRevision: service.state.matrix.revision,
  })
  const afterRaise = await service.agentBoard('session-p', { stale: true })
  assert.equal(afterRaise.matched, 1, 'the covered task remains stale, but the unique no-progress task clears')
  assert.equal(afterRaise.tasks[0].taskId, oldTask.id)
  assert.equal((await service.agentBoard('session-p', { seatId: seatF })).tasks[0].health.stale, false)
})

test('supersede permissions, reason and replacedBy validation are enforced', async () => {
  const { service, owner, tool, seatF, seatR, seatP } = await setup()
  const task = await owner('task.create', { title: '前端：校验任务', seatId: seatF }, bindingExpected(service, seatF))
  const entity = service.state.tasks.find(item => item.id === task.taskId)
  await assert.rejects(
    tool('session-f', 'matrix_task', { action: 'supersede', taskId: entity.id, reason: 'x' }),
    error => error.code === 'permission_denied',
  )
  await assert.rejects(
    tool('session-r', 'matrix_task', { action: 'supersede', taskId: entity.id, reason: 'x' }),
    error => error.code === 'permission_denied',
  )
  await assert.rejects(
    owner('task.supersede', { taskId: entity.id }),
    error => error.code === 'invalid_request',
  )
  await assert.rejects(
    owner('task.supersede', { taskId: entity.id, reason: 'self replacement', replacedBy: entity.id }),
    error => error.code === 'invalid_request',
  )
  await assert.rejects(
    owner('task.supersede', { taskId: entity.id, reason: 'missing replacement', replacedBy: 'task_missing' }),
    error => error.code === 'task_not_found',
  )
  assert.equal(service.state.tasks.find(item => item.id === entity.id).status, 'open')
  const byPrimary = await tool('session-p', 'matrix_task', {
    action: 'supersede',
    taskId: entity.id,
    reason: '主控清理陈旧任务',
  })
  assert.equal(byPrimary.result.status, 'superseded')
  assert.equal(byPrimary.result.supersededBy, 'agent')
  assert.equal(byPrimary.result.supersededBySeatId, seatP)
})

test('a superseded subtask settles the parent rollup', async () => {
  const { service, owner } = await setup()
  const parent = await owner('task.create', { title: '父任务：两个子任务' })
  const split = await owner('task.split', {
    taskId: parent.taskId,
    version: 1,
    subtasks: [{ title: '子任务 A' }, { title: '子任务 B' }],
  })
  assert.equal(split.subtasks.length, 2)
  const [childA, childB] = split.subtasks.map(item => service.state.tasks.find(task => task.id === item.taskId))
  await owner('task.supersede', { taskId: childA.id, reason: '子任务 A 已被后续工作覆盖' })
  const afterOne = service.state.tasks.find(task => task.id === parent.taskId)
  assert.notEqual(afterOne.status, 'done', 'a parent must stay open while an unsettled child remains')
  await owner('task.accept', { taskId: childB.id, version: childB.version })
  const settledParent = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(settledParent.status, 'done')
  assert.equal(settledParent.acceptance, 'accepted')
  assert.equal(settledParent.acceptedBy, 'subtasks')
  assert.equal(childA.status, 'superseded')
  await assert.rejects(
    owner('task.supersede', { taskId: parent.taskId, reason: 'parent has subtasks' }),
    error => error.code === 'task_has_subtasks',
  )
})

test('matrix_state and matrix_board stay inside the active group and never leak another group', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'session-matrix-v170-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const projectA = join(root, 'project-a')
  const projectB = join(root, 'project-b')
  await Promise.all([mkdir(projectA), mkdir(projectB)])
  const bridge = new FakeBridge()
  const hub = new MatrixHub({ store: new MemoryStore(), bridge, clock: makeClock().clock })
  await hub.init()
  const hubOwner = async (groupId, command, payload = {}, expected = {}) => {
    const envelope = { protocol: 1, operationId: nextOp(), groupId, command, expected, payload }
    if (!command.startsWith('group.')) {
      const snapshot = await hub.bootstrap({ groupId })
      envelope.matrixId = snapshot.matrix?.id
    }
    return (await hub.executeOwner(envelope)).result
  }
  const createGroup = (name, projectPath) => hubOwner(undefined, 'group.create', {
    name, projectPath, seatLabels: ['主控', '成员'], primaryLabel: '主控',
  })
  const groupA = await createGroup('Project A', projectA)
  const groupB = await createGroup('Project B', projectB)
  const bindGroup = async (groupId, projectPath, prefix) => {
    const out = {}
    for (const seat of (await hub.bootstrap({ groupId })).seats) {
      const sessionId = `${prefix}-${seat.label}`
      bridge.addSession(sessionId, projectPath)
      out[seat.label] = { seatId: seat.id, sessionId }
      const current = await hub.bootstrap({ groupId })
      const currentSeat = current.seats.find(item => item.id === seat.id)
      await hubOwner(groupId, 'binding.bind', { seatId: seat.id, sessionId }, {
        matrixRevision: current.matrix.revision,
        bindingEpoch: currentSeat.bindingEpoch,
      })
    }
    return out
  }
  const boundA = await bindGroup(groupA.groupId, projectA, 'session-a')
  const boundB = await bindGroup(groupB.groupId, projectB, 'session-b')
  const taskA = await hubOwner(groupA.groupId, 'task.create', { title: 'A 项目任务' })
  await hubOwner(groupB.groupId, 'task.create', { title: 'B 项目任务' })

  const stateA = await hub.agentState(boundA['主控'].sessionId)
  assert.equal(stateA.groupId, groupA.groupId)
  assert.equal(stateA.board.summary.total, 1)
  assert.deepEqual(stateA.board.unfinished.tasks.map(task => task.taskId), [taskA.taskId])
  assert.equal((await hub.agentState(boundB['主控'].sessionId)).board.unfinished.tasks[0].title, 'B 项目任务')

  const boardA = await hub.agentBoard(boundA['主控'].sessionId, { status: 'all' })
  assert.equal(boardA.groupId, groupA.groupId)
  assert.deepEqual(boardA.tasks.map(task => task.taskId), [taskA.taskId])
  await assert.rejects(
    hub.agentBoard(boundA['成员'].sessionId, {}),
    error => error.code === 'permission_denied',
  )
  await assert.rejects(
    hub.agentBoard(boundA['主控'].sessionId, { seatId: boundB['成员'].seatId }),
    error => error.code === 'seat_not_found',
  )
})

test('matrix_board and matrix_task supersede schemas are registered for bound agents', async () => {
  const tools = await readFile(new URL('../plugin/host/tools.js', import.meta.url), 'utf8')
  assert.match(tools, /name: 'matrix_board'/)
  assert.match(tools, /register\(define\(BOARD_TOOL\)\)/)
  assert.match(tools, /enum: \[[^\]]*'split', 'report', 'supersede', 'setExternalRefs'\]/)
  assert.match(tools, /reason: \{ type: 'string'/)
  assert.match(tools, /replacedBy: \{ type: 'string'/)
  assert.match(tools, /reason: args\?\.reason, replacedBy: args\?\.replacedBy/)
  const docs = await readFile(new URL('../plugin/host/service.js', import.meta.url), 'utf8')
  assert.match(docs, /async agentBoard\(sessionId, args = \{\}\)/)
})

test('owner can edit persona for an existing bound seat without recreating the session', async () => {
  const { service, bridge, owner, seatF } = await setup()
  const persona = '你是资深前端工程师，负责界面实现、交互验证与可访问性检查。'
  const updated = await owner('seat.persona', {
    seatId: seatF,
    persona,
  }, bindingExpected(service, seatF))
  assert.equal(updated.seatId, seatF)
  assert.equal(updated.persona, persona)
  assert.equal(updated.personaApplied, true)
  assert.equal(updated.personaMessageId, 'persona-1')
  assert.equal(updated.bindingId, service.state.seats.find(seat => seat.id === seatF).activeBindingId)
  assert.equal(service.state.seats.find(seat => seat.id === seatF).persona, persona)
  assert.equal(bridge.personas.length, 1)
  assert.deepEqual(bridge.personas[0], { sessionId: 'session-f', label: '前端', persona })
  assert.ok(service.state.audit.some(entry => entry.kind === 'seat.persona_updated'
    && entry.data.seatId === seatF
    && entry.data.personaApplied === true))
  assert.equal((await service.agentState('session-f')).seat.persona, persona)

  const unbound = await owner('seat.create', { label: '待绑定' })
  const stored = await owner('seat.persona', { seatId: unbound.seatId, persona: '新席位的人设。' }, {
    matrixRevision: service.state.matrix.revision,
  })
  assert.equal(stored.personaApplied, false)
  assert.equal(service.state.seats.find(seat => seat.id === unbound.seatId).persona, '新席位的人设。')
  assert.equal(bridge.personas.length, 1, 'unbound seat persona edits must not touch a session')

  const reloaded = new MatrixService({
    store: new MemoryStore(structuredClone(service.state)), bridge, clock: () => Date.now(),
  })
  await reloaded.init()
  assert.equal(reloaded.state.seats.find(seat => seat.id === seatF).persona, persona)
})

test('workspace file artifacts record SHA-256 and cannot escape the group project', async (t) => {
  const { service, owner, tool, seatF } = await setup()
  const root = await mkdtemp(join(tmpdir(), 'session-matrix-v170-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project')
  await mkdir(project)
  const content = 'verified evidence\n'
  await writeFile(join(project, 'evidence.txt'), content)
  await writeFile(join(root, 'outside.txt'), 'outside secret\n')
  await symlink(join(root, 'outside.txt'), join(project, 'link-outside.txt'))
  service.projectPath = project
  const expected = createHash('sha256').update(content).digest('hex')
  const task = await owner('task.create', {
    title: '前端：带文件证据的任务',
    seatId: seatF,
  }, bindingExpected(service, seatF))
  await tool('session-p', 'matrix_task', {
    action: 'report',
    taskId: task.taskId,
    artifactRefs: [{ kind: 'file', path: 'evidence.txt' }],
  })
  const entity = service.state.tasks.find(item => item.id === task.taskId)
  assert.deepEqual(entity.artifactRefs, [{
    kind: 'file', path: 'evidence.txt', sha256: expected, bytes: Buffer.byteLength(content),
  }])
  assert.equal(entity.status, 'open')

  await writeFile(join(project, 'other.txt'), 'other evidence\n')
  const added = await owner('task.addArtifact', {
    taskId: entity.id,
    version: entity.version,
    artifactRefs: [{ kind: 'file', path: './other.txt' }],
  })
  assert.equal(added.added.length, 1)
  assert.equal(added.added[0].path, 'other.txt')
  assert.equal(added.artifactRefs.length, 2)
  assert.equal(added.added[0].sha256, createHash('sha256').update('other evidence\n').digest('hex'))
  assert.ok(service.state.audit.some(entry => entry.kind === 'task.artifact_added' && entry.data.taskId === entity.id))
  const versionBeforeReport = entity.version
  const duplicateReport = await tool('session-p', 'matrix_task', {
    action: 'report',
    taskId: entity.id,
    artifactRefs: [{ kind: 'file', path: 'evidence.txt' }],
  })
  assert.equal(duplicateReport.result.version, versionBeforeReport + 1)
  assert.equal(entity.artifactRefs.filter(ref => ref.path === 'evidence.txt').length, 1, 'duplicate file refs are ignored')

  for (const badPath of ['../outside.txt', 'link-outside.txt', join(project, 'evidence.txt'), 'missing.txt']) {
    await assert.rejects(
      owner('task.addArtifact', {
        taskId: entity.id,
        artifactRefs: [{ kind: 'file', path: badPath }],
      }),
      error => error.code === 'invalid_request',
      `unsafe file path must be rejected: ${badPath}`,
    )
  }
  const outsideTask = await owner('task.create', { title: '无项目目录任务' })
  service.projectPath = null
  await assert.rejects(
    tool('session-p', 'matrix_task', {
      action: 'report',
      taskId: outsideTask.taskId,
      artifactRefs: [{ kind: 'file', path: 'evidence.txt' }],
    }),
    error => error.code === 'invalid_request',
  )
})
