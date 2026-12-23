import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DshBridge } from '../plugin/host/bridge.js'
import { MatrixHub } from '../plugin/host/groups.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const nextOp = () => `op-v180-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.workspaces = []
  }
  addSession(sessionId, cwd) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd,
    })
  }
  addWorkspace(id, title, path, sessionIds) {
    this.workspaces.push({ id, title, path, sessionIds })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    const session = this.sessions.get(sessionId)
    if (!session) return { eligible: false, reason: 'Session does not exist.' }
    if (session.parentSessionId || session.origin) return { eligible: false, reason: 'Not ordinary top level.' }
    return { eligible: true, session: { sessionId, running: session.running, cwd: session.cwd } }
  }
  async describeSessionWorkspace(sessionId) {
    const workspace = this.workspaces.find(item => item.sessionIds.includes(sessionId))
    return workspace ? { id: workspace.id, title: workspace.title, path: workspace.path } : null
  }
  async followupAuto() {}
  async promptHuman() { return { accepted: true } }
  async paneSnapshot() { return [] }
}

function rawTask(id, title, status, extra = {}) {
  const at = '2026-12-20T00:00:00.000Z'
  return {
    id,
    title,
    description: '',
    status,
    acceptance: 'pending',
    version: 1,
    dependencies: [],
    assignments: [],
    artifactRefs: [],
    notes: [],
    alerts: [],
    acceptanceHistory: [],
    stage: null,
    lastReportedAt: null,
    lastProgressAt: at,
    createdAt: at,
    updatedAt: at,
    ...extra,
  }
}

async function createGroup(hub, name, projectPath, sessionIds) {
  const created = await hub.executeOwner({
    protocol: 1,
    operationId: nextOp(),
    command: 'group.create',
    payload: { name, projectPath, seatLabels: ['主控', '前端', '审查'], primaryLabel: '主控', reviewerLabel: '审查' },
    expected: {},
  })
  const service = hub.services.get(created.result.groupId)
  const seats = new Map(service.state.seats.map(seat => [seat.label, seat]))
  for (const [label, sessionId] of Object.entries(sessionIds)) {
    const seat = seats.get(label)
    await hub.executeOwner({
      protocol: 1,
      operationId: nextOp(),
      groupId: created.result.groupId,
      command: 'binding.bind',
      payload: { seatId: seat.id, sessionId },
      expected: {
        matrixRevision: service.state.matrix.revision,
        bindingEpoch: seat.bindingEpoch,
      },
    })
  }
  return { groupId: created.result.groupId, service, seats }
}

test('DshBridge resolves a session workspace only through registry membership', async () => {
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'workspaceRegistry') return null
      return {
        list() {
          return [
            { id: 'ws-a', title: 'Alpha', path: '/tmp/alpha', sessionIds: ['session-1'] },
            { id: 'ws-b', title: 'Beta', path: '/tmp/beta', sessionIds: [] },
          ]
        },
      }
    },
  })
  assert.deepEqual(await bridge.describeSessionWorkspace('session-1'), {
    id: 'ws-a', title: 'Alpha', path: '/tmp/alpha',
  })
  assert.equal(await bridge.describeSessionWorkspace('session-2'), null)
})

test('session task entry is scoped to the current workspace group and is read-only', async () => {
  const projectA = await realpath(await mkdtemp(join(tmpdir(), 'sm-v180-a-')))
  const projectB = await realpath(await mkdtemp(join(tmpdir(), 'sm-v180-b-')))
  const bridge = new FakeBridge()
  try {
    for (const [sessionId, cwd] of [
      ['session-a-primary', projectA],
      ['session-a-member', projectA],
      ['session-a-reviewer', projectA],
      ['session-a-free', projectA],
      ['session-b-member', projectB],
    ]) bridge.addSession(sessionId, cwd)
    bridge.addWorkspace('ws-a', '项目 A', projectA, [
      'session-a-primary', 'session-a-member', 'session-a-reviewer', 'session-a-free',
    ])
    bridge.addWorkspace('ws-b', '项目 B', projectB, ['session-b-member'])
    bridge.addWorkspace('ws-subdir', 'A 子目录', join(projectA, 'sub'), ['session-sub'])

    const hub = new MatrixHub({ store: new MemoryStore(), bridge })
    await hub.init()
    const a = await createGroup(hub, 'A 团体', projectA, {
      主控: 'session-a-primary',
      前端: 'session-a-member',
      审查: 'session-a-reviewer',
    })
    const b = await createGroup(hub, 'B 团体', projectB, { 主控: 'session-b-member' })

    const memberSeat = a.seats.get('前端')
    const oldAssignment = {
      id: 'assign_a_progress', seatId: memberSeat.id, messageId: 'msg_a_progress',
      claimedBy: null, createdAt: '2020-01-01T00:00:00.000Z',
    }
    a.service.state.tasks.push(
      rawTask('task_a_open', '待处理任务', 'open'),
      rawTask('task_a_progress', '进行中任务', 'in_progress', {
        assignments: [oldAssignment],
        lastProgressAt: '2020-01-01T00:00:00.000Z',
      }),
      rawTask('task_a_review', '待复核任务', 'review'),
      rawTask('task_a_parent', '父任务', 'in_progress'),
      rawTask('task_a_child_done', '子任务已完成', 'done', { parentTaskId: 'task_a_parent', subtaskOrder: 1, acceptance: 'accepted' }),
      rawTask('task_a_child_open', '子任务待处理', 'open', { parentTaskId: 'task_a_parent', subtaskOrder: 2 }),
      rawTask('task_a_cancelled', '已取消任务', 'cancelled'),
    )
    b.service.state.tasks.push(rawTask('task_b_only', 'B 团体任务', 'open'))
    a.service.state.tasks.sort((left, right) => left.id.localeCompare(right.id))
    b.service.state.tasks.sort((left, right) => left.id.localeCompare(right.id))

    const tasksBefore = JSON.stringify(a.service.state.tasks)
    const revisionBefore = a.service.state.matrix.revision
    const view = await hub.sessionTaskView('session-a-member')
    assert.equal(view.protocolVersion, 1)
    assert.equal(view.sessionId, 'session-a-member')
    assert.equal(view.state, 'ready')
    assert.equal(view.workspace.id, 'ws-a')
    assert.equal(view.group.id, a.groupId)
    assert.equal(view.viewer.role, 'member')
    assert.equal(view.viewer.seatId, memberSeat.id)
    assert.equal(view.matrix.primarySeatId, a.seats.get('主控').id)
    assert.equal(view.matrix.effectiveReviewerSeatId, a.seats.get('审查').id)
    assert.deepEqual(
      view.tasks.map(task => task.taskId).sort(),
      ['task_a_cancelled', 'task_a_child_done', 'task_a_child_open', 'task_a_open', 'task_a_parent', 'task_a_progress', 'task_a_review'],
    )
    assert.equal(view.tasks.some(task => task.taskId === 'task_b_only'), false)
    const parent = view.tasks.find(task => task.taskId === 'task_a_parent')
    assert.deepEqual(parent.subtaskProgress, { total: 2, settled: 1, childCount: 2 })
    assert.equal(view.board.summary.stale >= 1, true)
    assert.equal(view.board.summary.byStatus.done, 1)
    assert.equal(view.board.summary.byStatus.cancelled, 1)
    assert.equal(JSON.stringify(a.service.state.tasks), tasksBefore, 'reading the entry must not mutate tasks')
    assert.equal(a.service.state.matrix.revision, revisionBefore, 'reading the entry must not bump the Matrix revision')

    assert.equal((await hub.sessionTaskView('session-a-primary')).viewer.role, 'primary')
    assert.equal((await hub.sessionTaskView('session-a-reviewer')).viewer.role, 'reviewer')
    const free = await hub.sessionTaskView('session-a-free')
    assert.equal(free.state, 'ready')
    assert.equal(free.viewer.role, 'unbound')
    assert.equal(free.tasks.some(task => task.taskId === 'task_a_open'), true)

    const other = await hub.sessionTaskView('session-b-member')
    assert.equal(other.group.id, b.groupId)
    assert.deepEqual(other.tasks.map(task => task.taskId), ['task_b_only'])

    assert.equal((await hub.sessionTaskView('session-sub')).state, 'no_group')
    assert.equal((await hub.sessionTaskView('session-nowhere')).state, 'no_workspace')
    await assert.rejects(hub.sessionTaskView(''), error => error.code === 'invalid_request')

    await hub.executeOwner({
      protocol: 1,
      operationId: nextOp(),
      groupId: b.groupId,
      command: 'group.archive',
      payload: {},
      expected: {},
    })
    const archived = await hub.sessionTaskView('session-b-member')
    assert.equal(archived.state, 'archived')
    assert.equal(archived.group.id, b.groupId)
    assert.deepEqual(archived.tasks, [])

    const http = await readFile(new URL('../plugin/host/http.js', import.meta.url), 'utf8')
    assert.match(http, /path === '\/session-tasks'/)
    assert.match(http, /this\.service\.sessionTaskView\(sessionId\)/)
  } finally {
    await rm(projectA, { recursive: true, force: true })
    await rm(projectB, { recursive: true, force: true })
  }
})
