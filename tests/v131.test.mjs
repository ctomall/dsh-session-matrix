import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let counter = 0
const nextOp = () => `op-v131-${++counter}`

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
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession() { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
}

function makeClock() {
  let now = 1_800_200_000_000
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
  await owner('matrix.create', { name: 'Task Split' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatF = (await owner('seat.create', { label: '前端' })).seatId
  const seatB = (await owner('seat.create', { label: '后端' })).seatId
  const seatR = (await owner('seat.create', { label: '审查' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatF, 'session-f'], [seatB, 'session-b'], [seatR, 'session-r']]) {
    const seat = service.state.seats.find(item => item.id === seatId)
    await owner('binding.bind', { seatId, sessionId }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  }
  let snap = service._publicSnapshot()
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  snap = service._publicSnapshot()
  await owner('reviewer.set', { seatId: seatR }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  snap = service._publicSnapshot()
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  return { service, bridge, owner, seatP, seatF, seatB, seatR }
}

async function expectCode(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code)
    return true
  })
}

test('owner split creates ordered subtasks, inherits parent dependencies and dispatches each one', async () => {
  const { service, owner, seatF, seatB } = await setup()
  const prerequisite = await owner('task.create', { title: '前置任务' })
  await owner('task.accept', { taskId: prerequisite.taskId })
  const parent = await owner('task.create', { title: '父任务', description: '整项工作', dependencies: [prerequisite.taskId] })
  const split = await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [
      { title: '前端子任务', seatId: seatF },
      { title: '后端子任务', seatId: seatB, description: '接口与验证' },
    ],
  })
  const parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  const children = service.state.tasks.filter(task => task.parentTaskId === parent.taskId)
  assert.equal(split.taskId, parent.taskId)
  assert.equal(split.subtasks.length, 2)
  assert.ok(split.subtasks.every(item => item.dispatch?.ok))
  assert.equal(parentTask.splitBy, 'owner')
  assert.ok(parentTask.splitAt)
  assert.equal(parentTask.assignments.length, 0)
  assert.equal(parentTask.status, 'in_progress')
  assert.equal(children.length, 2)
  assert.deepEqual(children.map(child => child.subtaskOrder), [1, 2])
  assert.deepEqual(children.map(child => child.title), ['前端子任务', '后端子任务'])
  assert.ok(children.every(child => child.parentTaskId === parentTask.id))
  assert.ok(children.every(child => child.dependencies.length === 1 && child.dependencies[0] === prerequisite.taskId))
  assert.equal(service._isTaskClaimable(parentTask), false)
  assert.equal(service._isTaskClaimable(children[0]), false) // already assigned by split
  assert.equal(children[0].assignments.length, 1)
  assert.equal(children[1].assignments.length, 1)
})

test('primary split works through matrix_task and members cannot split', async () => {
  const { service, owner, seatP, seatF, seatB } = await setup()
  const parent = await owner('task.create', { title: '主控拆分父任务', autoDispatch: false })
  const result = await service.executeAgentTool({
    sessionId: 'session-p', callId: 'primary-split-1', turn: 1, name: 'matrix_task',
    args: {
      action: 'split', taskId: parent.taskId,
      subtasks: [
        { title: '主控拆出的前端子任务', seatId: seatF },
        { title: '主控拆出的后端子任务', seatId: seatB },
      ],
    },
  })
  assert.equal(result.result.splitBy, undefined)
  assert.equal(result.result.subtasks.length, 2)
  assert.ok(result.result.subtasks.every(item => item.dispatch?.ok))
  const parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.splitBy, 'agent')
  assert.equal(service._hasSubtasks(parentTask.id), true)
  assert.equal(parentTask.assignments.length, 0)

  const another = await owner('task.create', { title: '成员不可拆分', autoDispatch: false })
  await expectCode(service.executeAgentTool({
    sessionId: 'session-f', callId: 'member-split-1', turn: 1, name: 'matrix_task',
    args: { action: 'split', taskId: another.taskId, subtasks: [{ title: 'A' }, { title: 'B' }] },
  }), 'permission_denied')
  const unchanged = service.state.tasks.find(task => task.id === another.taskId)
  assert.equal(service._hasSubtasks(unchanged.id), false)
  assert.equal(service.state.tasks.filter(task => task.parentTaskId === another.taskId).length, 0)
})

test('splitting an assigned parent supersedes its assignment and redirects reports', async () => {
  const { service, owner, seatF } = await setup()
  const seat = service.state.seats.find(item => item.id === seatF)
  const parent = await owner('task.create', {
    title: '已分派可拆分父任务', seatId: seatF,
  }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  const split = await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '拆分子任务 A' }, { title: '拆分子任务 B' }],
  })
  assert.equal(split.supersededAssignments.length, 1)
  const parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.assignments.filter(item => !item.supersededAt).length, 0)
  assert.equal(parentTask.assignments[0].supersededReason, 'split')
  await expectCode(service.executeAgentTool({
    sessionId: 'session-f', callId: 'report-split-parent', turn: 1, name: 'matrix_task',
    args: { action: 'report', taskId: parent.taskId, status: 'review', report: '父任务已拆分，不应直接汇报。' },
  }), 'task_has_subtasks')
  await expectCode(owner('task.update', {
    taskId: parent.taskId, status: 'in_progress',
  }, {}), 'task_has_subtasks')
})

test('subtask acceptance rolls up to the parent and returning a subtask reopens it', async () => {
  const { service, owner } = await setup()
  const parent = await owner('task.create', { title: '汇总父任务', autoDispatch: false })
  await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '子任务 1' }, { title: '子任务 2' }],
  })
  const children = service.state.tasks.filter(task => task.parentTaskId === parent.taskId)
  await owner('task.accept', { taskId: children[0].id })
  let parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.acceptance, 'pending')
  assert.notEqual(parentTask.status, 'done')

  await owner('task.accept', { taskId: children[1].id })
  parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.status, 'done')
  assert.equal(parentTask.acceptance, 'accepted')
  assert.equal(parentTask.acceptedBy, 'subtasks')
  assert.ok(parentTask.acceptanceHistory.some(entry => entry.by === 'subtasks' && entry.acceptance === 'accepted'))

  await owner('task.update', {
    taskId: children[0].id, status: 'in_progress', acceptance: 'returned', version: service.state.tasks.find(task => task.id === children[0].id).version,
  })
  parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.acceptance, 'pending')
  assert.equal(parentTask.acceptedBy, undefined)
  assert.notEqual(parentTask.status, 'done')
  assert.ok(parentTask.acceptanceHistory.some(entry => entry.reason === 'subtask_not_settled'))

  await owner('task.accept', { taskId: children[0].id })
  parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.status, 'done')
  assert.equal(parentTask.acceptance, 'accepted')
  assert.equal(parentTask.acceptedBy, 'subtasks')
})

test('reviewer acceptance of each subtask completes the parent', async () => {
  const { service, owner } = await setup()
  const parent = await owner('task.create', { title: '评审汇总父任务', autoDispatch: false })
  await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '评审子任务 1' }, { title: '评审子任务 2' }],
  })
  const children = service.state.tasks.filter(task => task.parentTaskId === parent.taskId)
  for (const child of children) {
    await owner('task.update', { taskId: child.id, status: 'review', version: child.version })
  }
  for (const [index, child] of children.entries()) {
    const current = service.state.tasks.find(task => task.id === child.id)
    const accepted = await service.executeAgentTool({
      sessionId: 'session-r', callId: `reviewer-accept-child-${index}`, turn: 1, name: 'matrix_task',
      args: { action: 'accept', taskId: child.id, taskVersion: current.version },
    })
    assert.equal(accepted.result.acceptedBy, 'reviewer')
  }
  const parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  assert.equal(parentTask.status, 'done')
  assert.equal(parentTask.acceptance, 'accepted')
  assert.equal(parentTask.acceptedBy, 'subtasks')
  assert.equal(parentTask.acceptanceHistory.some(entry => entry.by === 'subtasks'), true)
})

test('auto-claim skips the parent container and claims its unassigned subtasks', async () => {
  const { service, owner } = await setup()
  const parent = await owner('task.create', { title: '自动领取父任务', autoDispatch: false })
  await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '自动领取子任务 1' }, { title: '自动领取子任务 2' }],
  })
  const claimed = await service.sweepAutoClaims()
  const parentTask = service.state.tasks.find(task => task.id === parent.taskId)
  const children = service.state.tasks.filter(task => task.parentTaskId === parent.taskId)
  assert.ok(claimed.claimed.length >= 1)
  assert.ok(claimed.claimed.every(item => item.taskId !== parentTask.id))
  assert.ok(claimed.claimed.every(item => children.some(child => child.id === item.taskId)))
  assert.equal(parentTask.assignments.filter(item => !item.supersededAt).length, 0)
  assert.equal(children.some(child => child.assignments.some(item => !item.supersededAt)), true)
})

test('subtasks inherit unmet prerequisites and parent/task guards reject container edits', async () => {
  const { service, owner } = await setup()
  const prerequisite = await owner('task.create', { title: '未完成前置', autoDispatch: false })
  const parent = await owner('task.create', { title: '依赖父任务', dependencies: [prerequisite.taskId], autoDispatch: false })
  await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '依赖子任务 A' }, { title: '依赖子任务 B' }],
  })
  const children = service.state.tasks.filter(task => task.parentTaskId === parent.taskId)
  assert.ok(children.every(child => !service._isTaskClaimable(child)))
  await owner('task.accept', { taskId: prerequisite.taskId })
  assert.ok(children.every(child => service._isTaskClaimable(child)))

  await expectCode(owner('task.accept', { taskId: parent.taskId }), 'task_has_subtasks')
  await expectCode(owner('task.dispatch', { taskId: parent.taskId, seatId: service.state.seats[1].id }), 'task_has_subtasks')
  await expectCode(owner('task.split', {
    taskId: children[0].id, subtasks: [{ title: '孙 A' }, { title: '孙 B' }],
  }), 'task_has_parent')
  await expectCode(owner('message.send', {
    seatId: service.state.seats[1].id, text: '给父任务加指派', taskId: parent.taskId,
  }), 'task_has_subtasks')
})

test('agent state reports parent/subtask metadata and excludes parent from review tasks', async () => {
  const { service, owner, seatF } = await setup()
  const seat = service.state.seats.find(item => item.id === seatF)
  const parent = await owner('task.create', {
    title: '状态父任务', seatId: seatF,
  }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  await owner('task.split', {
    taskId: parent.taskId,
    subtasks: [{ title: '状态子任务 A' }, { title: '状态子任务 B' }],
  })
  const state = await service.agentState('session-f')
  assert.ok(Array.isArray(state.tasks))
  const parentState = state.tasks.find(task => task.taskId === parent.taskId)
  assert.equal(parentState?.subtaskCount, 2)
  assert.equal(parentState?.activeAssignment, false)
  assert.equal(state.reviewTasks.some(task => task.taskId === parent.taskId), false)
})
