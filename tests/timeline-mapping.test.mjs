import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DshBridge } from '../plugin/host/bridge.js'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const nextOp = () => `op-timeline-${++sequence}`
const nextCall = () => `call-timeline-${++sequence}`
const NOW = Date.parse('2026-12-22T00:00:00.000Z')

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.timeline = new Map()
    this.timelineCalls = []
    this.timelineThrows = new Set()
  }
  addSession(sessionId, cwd = '/tmp/matrix-timeline') {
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
  async cancelSession(sessionId, keepInbox) { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
  async paneSnapshot() { return [] }
  async readTimelineSession(sessionId, { treeIds = [] } = {}) {
    this.timelineCalls.push({ sessionId, treeIds: [...treeIds] })
    if (this.timelineThrows.has(sessionId)) throw new Error('projection read failed')
    const value = this.timeline.get(sessionId)
    if (!value) return { ok: false, reason: 'timeline_unavailable' }
    if (value.ok === false) return value
    return {
      ...value,
      trees: value.trees.filter(tree => treeIds.includes(tree.id)),
    }
  }
}

function timelineFixture() {
  return {
    ok: true,
    asOfSeq: 42,
    trees: [
      {
        id: 'tree-1',
        title: '交付地图',
        tasks: [
          { id: 'task-a', title: '设计映射', status: 'active', parent: null, priority: 'P1' },
          { id: 'task-b', title: '实现', status: 'done', parent: 'task-a', priority: null },
        ],
      },
      {
        id: 'tree-2',
        title: '另一个树',
        tasks: [{ id: 'task-c', title: '外部任务', status: 'pending', parent: null, priority: null }],
      },
    ],
  }
}

function makeRef(overrides = {}) {
  return {
    system: 'dsh-timeline',
    sessionId: 'session-p',
    treeId: 'tree-1',
    taskId: 'task-a',
    ...overrides,
  }
}

async function setup({ automatic = true } = {}) {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => NOW })
  await service.init()
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: nextOp(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Timeline Mapping' })
  for (const sessionId of ['session-p', 'session-m', 'session-r']) bridge.addSession(sessionId)
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatM = (await owner('seat.create', { label: '成员' })).seatId
  const seatR = (await owner('seat.create', { label: '审查' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatM, 'session-m'], [seatR, 'session-r']]) {
    const seat = service.state.seats.find(item => item.id === seatId)
    await owner('binding.bind', { seatId, sessionId }, {
      matrixRevision: service.state.matrix.revision,
      bindingEpoch: seat.bindingEpoch,
    })
  }
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision,
    controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('reviewer.set', { seatId: seatR }, {
    matrixRevision: service.state.matrix.revision,
    controlEpoch: service.state.matrix.controlEpoch,
  })
  if (automatic) {
    await owner('control.set', { mode: 'auto' }, {
      matrixRevision: service.state.matrix.revision,
      controlEpoch: service.state.matrix.controlEpoch,
    })
  }
  const tool = (sessionId, name, args) => service.executeAgentTool({
    sessionId, callId: nextCall(), turn: 1, name, args,
  })
  return { service, bridge, store, owner, seatP, seatM, seatR, tool }
}

function taskOf(service, taskId) {
  return service.state.tasks.find(task => task.id === taskId)
}

test('owner links a Timeline task, snapshot resolves title/status read-only, and stored refs keep only identity', async () => {
  const { service, bridge, owner } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  const taskId = (await owner('task.create', { title: '矩阵任务' })).taskId
  const saved = await owner('task.setExternalRefs', {
    taskId, version: 1,
    externalRefs: [{
      ...makeRef(),
      resolved: { status: 'resolved', taskTitle: '伪造标题' },
      description: '不应保存',
    }],
  })
  assert.equal(saved.version, 2)
  assert.deepEqual(saved.externalRefs, [makeRef()])
  const persisted = taskOf(service, taskId)
  assert.deepEqual(persisted.externalRefs, [makeRef()])
  assert.equal(JSON.stringify(service.state).includes('伪造标题'), false)

  const snapshot = await service.bootstrap({ includePanes: false })
  const row = snapshot.tasks.find(task => task.id === taskId)
  assert.equal(row.externalRefs.length, 1)
  assert.deepEqual(row.externalRefs[0].resolved, {
    status: 'resolved',
    asOfSeq: 42,
    readAt: new Date(NOW).toISOString(),
    treeTitle: '交付地图',
    taskTitle: '设计映射',
    taskStatus: 'active',
    taskPriority: 'P1',
    parentTaskId: null,
  })
  assert.equal(Object.hasOwn(row.externalRefs[0].resolved, 'description'), false)
  assert.equal(row.status, 'open')
  assert.equal(row.acceptance, 'pending')
  assert.deepEqual(bridge.timelineCalls, [{ sessionId: 'session-p', treeIds: ['tree-1'] }])
})

test('Timeline completion never closes or accepts a Matrix task; acceptance stays with owner/reviewer', async () => {
  const { service, bridge, owner } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  const taskId = (await owner('task.create', { title: '等待验收' })).taskId
  await owner('task.setExternalRefs', { taskId, version: 1, externalRefs: [makeRef()] })
  const fixture = bridge.timeline.get('session-p')
  fixture.trees[0].tasks[0].status = 'done'
  const snapshot = await service.bootstrap({ includePanes: false })
  const row = snapshot.tasks.find(task => task.id === taskId)
  assert.equal(row.externalRefs[0].resolved.taskStatus, 'done')
  assert.equal(row.status, 'open')
  assert.equal(row.acceptance, 'pending')
  assert.equal(taskOf(service, taskId).status, 'open')
  assert.equal(taskOf(service, taskId).acceptance, 'pending')

  const accepted = await owner('task.accept', { taskId, version: taskOf(service, taskId).version })
  assert.equal(accepted.acceptance, 'accepted')
  assert.equal(taskOf(service, taskId).status, 'done')
})

test('external refs reject unsupported systems, malformed or excessive entries, unbound sessions, duplicate owners and stale versions', async () => {
  const { service, bridge, owner } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  const taskId = (await owner('task.create', { title: '校验任务' })).taskId
  const otherId = (await owner('task.create', { title: '另一个任务' })).taskId

  await assert.rejects(
    owner('task.setExternalRefs', { taskId, version: 1, externalRefs: [makeRef({ system: 'other' })] }),
    error => error.code === 'external_ref_unsupported',
  )
  await assert.rejects(
    owner('task.setExternalRefs', { taskId, version: 1, externalRefs: [{ system: 'dsh-timeline', sessionId: 'session-p' }] }),
    error => error.code === 'invalid_request',
  )
  await assert.rejects(
    owner('task.setExternalRefs', { taskId, version: 1, externalRefs: [makeRef({ sessionId: 'session-x' })] }),
    error => error.code === 'session_not_bound',
  )
  await assert.rejects(
    owner('task.setExternalRefs', {
      taskId, version: 1,
      externalRefs: Array.from({ length: 9 }, (_, index) => makeRef({ taskId: `task-${index}` })),
    }),
    error => error.code === 'invalid_request',
  )
  const deduped = await owner('task.setExternalRefs', {
    taskId, version: 1, externalRefs: [makeRef(), makeRef()],
  })
  assert.equal(deduped.version, 2)
  assert.deepEqual(deduped.externalRefs, [makeRef()])
  await assert.rejects(
    owner('task.setExternalRefs', { taskId: otherId, version: 1, externalRefs: [makeRef()] }),
    error => error.code === 'external_ref_conflict' && error.details.existingTaskId === taskId,
  )
  await assert.rejects(
    owner('task.setExternalRefs', { taskId, version: 1, externalRefs: [makeRef({ treeId: 'tree-2' })] }),
    error => error.code === 'task_version_conflict',
  )
  const cleared = await owner('task.setExternalRefs', { taskId, version: 2, externalRefs: [] })
  assert.equal(cleared.version, 3)
  assert.deepEqual(cleared.externalRefs, [])
  const moved = await owner('task.setExternalRefs', { taskId: otherId, version: 1, externalRefs: [makeRef()] })
  assert.equal(moved.version, 2)
  assert.deepEqual(taskOf(service, otherId).externalRefs, [makeRef()])
})

test('primary links refs only in automatic mode; member is denied; create accepts refs', async () => {
  const { service, bridge, owner, seatM, tool } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  const taskId = (await owner('task.create', { title: '主控关联' })).taskId
  const linked = await tool('session-p', 'matrix_task', {
    action: 'setExternalRefs', taskId, taskVersion: 1, externalRefs: [makeRef()],
  })
  assert.equal(linked.result.version, 2)
  assert.deepEqual(linked.result.externalRefs, [makeRef()])
  await assert.rejects(
    tool('session-m', 'matrix_task', {
      action: 'setExternalRefs', taskId: taskOf(service, taskId).version, externalRefs: [makeRef()],
    }),
    error => error.code === 'permission_denied',
  )
  const createdByPrimary = await tool('session-p', 'matrix_task', {
    action: 'create', title: '主控创建并关联', autoDispatch: false,
    externalRefs: [makeRef({ treeId: 'tree-2', taskId: 'task-c' })],
  })
  assert.deepEqual(createdByPrimary.result.externalRefs, [makeRef({ treeId: 'tree-2', taskId: 'task-c' })])
  assert.deepEqual(taskOf(service, createdByPrimary.result.taskId).externalRefs, [
    makeRef({ treeId: 'tree-2', taskId: 'task-c' }),
  ])
  const createdByOwner = await owner('task.create', {
    title: '人工创建并关联', externalRefs: [makeRef({ treeId: 'tree-1', taskId: 'task-b' })],
  })
  assert.deepEqual(taskOf(service, createdByOwner.taskId).externalRefs, [
    makeRef({ treeId: 'tree-1', taskId: 'task-b' }),
  ])

  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: service.state.matrix.revision,
    controlEpoch: service.state.matrix.controlEpoch,
  })
  await assert.rejects(
    tool('session-p', 'matrix_task', {
      action: 'setExternalRefs', taskId, taskVersion: taskOf(service, taskId).version, externalRefs: [],
    }),
    error => error.code === 'manual_control_active',
  )
  assert.ok(seatM)
})

test('resolution failures stay per-ref, never fail snapshot, and unbound sessions are not read', async () => {
  const { service, bridge, owner, seatM } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  bridge.timelineThrows.add('session-m')
  const taskId = (await owner('task.create', { title: '多引用任务' })).taskId
  await owner('task.setExternalRefs', {
    taskId, version: 1,
    externalRefs: [
      makeRef({ treeId: 'tree-missing' }),
      makeRef({ treeId: 'tree-1', taskId: 'task-missing' }),
      makeRef({ treeId: 'tree-2', taskId: 'task-c', sessionId: 'session-m' }),
    ],
  })
  let snapshot = await service.bootstrap({ includePanes: false })
  let refs = snapshot.tasks.find(task => task.id === taskId).externalRefs
  assert.deepEqual(refs.map(ref => ref.resolved.reason), [
    'tree_not_found', 'task_not_found', 'read_failed',
  ])
  assert.equal(refs[2].resolved.error, 'projection read failed')
  assert.deepEqual(taskOf(service, taskId).externalRefs.map(ref => ref.system), ['dsh-timeline', 'dsh-timeline', 'dsh-timeline'])

  bridge.timelineCalls.length = 0
  const seat = service.state.seats.find(item => item.id === seatM)
  await owner('binding.unbind', { seatId: seatM }, {
    matrixRevision: service.state.matrix.revision,
    bindingEpoch: seat.bindingEpoch,
  })
  snapshot = await service.bootstrap({ includePanes: false })
  refs = snapshot.tasks.find(task => task.id === taskId).externalRefs
  assert.equal(refs[2].resolved.status, 'unavailable')
  assert.equal(refs[2].resolved.reason, 'session_not_bound')
  assert.equal(bridge.timelineCalls.some(call => call.sessionId === 'session-m'), false)

  bridge.timelineThrows.delete('session-m')
  assert.deepEqual(bridge.timelineCalls, [{ sessionId: 'session-p', treeIds: ['tree-missing', 'tree-1'] }])
})

test('matrix_board and matrix_state expose resolved refs and old tasks without externalRefs remain compatible across reload', async () => {
  const { service, bridge, store, owner, seatM } = await setup()
  bridge.timeline.set('session-p', timelineFixture())
  bridge.timeline.set('session-m', timelineFixture())
  const legacyId = (await owner('task.create', { title: '旧任务' })).taskId
  delete taskOf(service, legacyId).externalRefs
  let snapshot = await service.bootstrap({ includePanes: false })
  assert.deepEqual(snapshot.tasks.find(task => task.id === legacyId).externalRefs, [])

  const memberTaskId = (await owner('task.create', {
    title: '成员任务', seatId: seatM,
    externalRefs: [makeRef({ sessionId: 'session-m' })],
  })).taskId
  const board = await service.agentBoard('session-p', { status: 'all' })
  const boardRow = board.tasks.find(task => task.taskId === memberTaskId)
  assert.equal(boardRow.externalRefs[0].resolved.taskTitle, '设计映射')
  const primaryState = await service.agentState('session-p')
  const summaryBoardRow = primaryState.board.unfinished.tasks.find(task => task.taskId === memberTaskId)
  assert.equal(summaryBoardRow.externalRefs[0].resolved.status, 'resolved')
  assert.equal(summaryBoardRow.externalRefs[0].resolved.taskTitle, '设计映射')
  const state = await service.agentState('session-m')
  const stateRow = state.tasks.find(task => task.taskId === memberTaskId)
  assert.equal(stateRow.externalRefs[0].resolved.status, 'resolved')

  const reloaded = new MatrixService({ store, bridge, clock: () => NOW })
  await reloaded.init()
  snapshot = await reloaded.bootstrap({ includePanes: false })
  const legacy = snapshot.tasks.find(task => task.id === legacyId)
  assert.deepEqual(legacy.externalRefs, [])
  const memberTask = snapshot.tasks.find(task => task.id === memberTaskId)
  assert.deepEqual(memberTask.externalRefs[0].resolved && {
    status: memberTask.externalRefs[0].resolved.status,
    taskTitle: memberTask.externalRefs[0].resolved.taskTitle,
    taskStatus: memberTask.externalRefs[0].resolved.taskStatus,
  }, { status: 'resolved', taskTitle: '设计映射', taskStatus: 'active' })
  assert.equal(service.state.schemaVersion, 3)
})

function projectionContext(projection) {
  const calls = { projections: [] }
  const ctx = {
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async projections(request, signal) {
          calls.projections.push({ request, hasSignal: signal instanceof AbortSignal })
          if (projection instanceof Error) throw projection
          return projection
        },
      }
    },
  }
  return { bridge: new DshBridge(ctx), calls }
}

test('DshBridge reads only the Timeline tree/task identity fields through the non-activating projection API', async () => {
  const projection = {
    kind: 'sequenced',
    asOfSeq: 17,
    values: {
      timeline: {
        trees: [
          {
            id: 'tree-1',
            title: '交付地图',
            description: '不应外泄',
            tasks: [
              {
                id: 'task-a', title: '设计映射', status: 'active', parent: null, priority: 'P1',
                description: '内部细节', details: '长文', note: '备注', history: [{ at: 1 }],
              },
              { id: 'task-b', title: '另一任务', status: 'pending', parent: 'task-a', priority: null },
            ],
            createdAt: 1,
          },
          {
            id: 'tree-2',
            title: '不需要的树',
            tasks: [{ id: 'task-c', title: '不应返回', status: 'pending', parent: null, priority: null }],
          },
        ],
        reports: [{ id: 'report-1', body: '不应外泄的报告' }],
        annotations: [{ id: 'note-1', text: '讨论' }],
      },
      other: { secret: true },
    },
  }
  const { bridge, calls } = projectionContext(projection)
  const value = await bridge.readTimelineSession('session-p', { treeIds: ['tree-1'] })
  assert.equal(value.ok, true)
  assert.equal(value.asOfSeq, 17)
  assert.equal(value.truncated, false)
  assert.deepEqual(value.trees, [{
    id: 'tree-1',
    title: '交付地图',
    tasks: [
      { id: 'task-a', title: '设计映射', status: 'active', parent: null, priority: 'P1' },
      { id: 'task-b', title: '另一任务', status: 'pending', parent: 'task-a', priority: null },
    ],
  }])
  assert.equal(JSON.stringify(value).includes('不应外泄'), false)
  assert.equal(JSON.stringify(value).includes('内部细节'), false)
  assert.deepEqual(calls.projections, [{ request: { sessionId: 'session-p' }, hasSignal: true }])
})

test('DshBridge reports unavailable/absent/migration/failure Timeline reads instead of throwing', async () => {
  let { bridge } = projectionContext(null)
  assert.deepEqual(await bridge.readTimelineSession('session-x'), { ok: false, reason: 'session_not_found' })
  ;({ bridge } = projectionContext({ kind: 'migration-required', values: {} }))
  assert.deepEqual(await bridge.readTimelineSession('session-x'), { ok: false, reason: 'projection_migration_required' })
  ;({ bridge } = projectionContext({ kind: 'sequenced', asOfSeq: 1, values: {} }))
  assert.deepEqual(await bridge.readTimelineSession('session-x'), { ok: false, reason: 'timeline_unavailable' })
  ;({ bridge } = projectionContext(new Error('projection exploded')))
  assert.deepEqual(await bridge.readTimelineSession('session-x'), {
    ok: false, reason: 'read_failed', error: 'projection exploded',
  })
  const controllerless = new DshBridge({ get: () => null })
  assert.deepEqual(await controllerless.readTimelineSession('session-x'), { ok: false, reason: 'timeline_unavailable' })
  const noProjections = new DshBridge({ get: () => ({}) })
  assert.deepEqual(await noProjections.readTimelineSession('session-x'), { ok: false, reason: 'timeline_unavailable' })
})
