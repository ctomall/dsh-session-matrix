import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MatrixHub } from '../host/groups.js'
import { MatrixService } from '../host/service.js'
import { MemoryStore } from '../host/store.js'

let sequence = 0
const nextOp = () => `op-v133-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.cancels = []
  }
  addSession(sessionId, cwd, extra = {}) {
    this.sessions.set(sessionId, {
      sessionId,
      running: false,
      agentAvailable: true,
      blank: false,
      parentSessionId: null,
      origin: null,
      cwd,
      ...extra,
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
  async followupAuto(sessionId, message) {
    this.followups.push({ sessionId, message })
  }
  async cancelSession(sessionId, keepInbox) {
    this.cancels.push({ sessionId, keepInbox })
    return true
  }
  async queueSnapshot() { return { nextTurn: [], nextStep: [] } }
  async paneSnapshot() { return [] }
}

async function createProjects(t) {
  const root = await mkdtemp(join(tmpdir(), 'session-matrix-v133-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const a = join(root, 'project-a')
  const b = join(root, 'project-b')
  const c = join(root, 'project-c')
  await Promise.all([mkdir(a), mkdir(b), mkdir(c)])
  return { root, a, b, c }
}

async function ownerOnService(service, command, payload = {}, expected = {}) {
  const result = await service.executeOwner({
    protocol: 1,
    operationId: nextOp(),
    matrixId: service.state.matrix?.id,
    command,
    expected,
    payload,
  })
  return result.result
}

async function hubOwner(hub, groupId, command, payload = {}, expected = {}) {
  const envelope = {
    protocol: 1,
    operationId: nextOp(),
    groupId,
    command,
    expected,
    payload,
  }
  if (!command.startsWith('group.')) {
    const snapshot = await hub.bootstrap({ groupId })
    envelope.matrixId = snapshot.matrix?.id
  }
  const output = await hub.executeOwner(envelope)
  return output.result
}

async function bindSeat(hub, groupId, seatId, sessionId) {
  const snapshot = await hub.bootstrap({ groupId })
  const seat = snapshot.seats.find(item => item.id === seatId)
  assert.ok(seat)
  return hubOwner(hub, groupId, 'binding.bind', { seatId, sessionId }, {
    matrixRevision: snapshot.matrix.revision,
    bindingEpoch: seat.bindingEpoch,
  })
}

async function createGroup(hub, name, projectPath, labels = ['主控', '成员', '审查']) {
  return hubOwner(hub, undefined, 'group.create', {
    name,
    projectPath,
    seatLabels: labels,
    primaryLabel: labels[0],
    reviewerLabel: labels.at(-1),
  })
}

async function bindGroupSessions(hub, bridge, groupId, projectPath, prefix) {
  const snapshot = await hub.bootstrap({ groupId })
  const sessionIds = []
  for (const seat of snapshot.seats) {
    const sessionId = `${prefix}-${seat.label}`
    bridge.addSession(sessionId, projectPath)
    sessionIds.push(sessionId)
    await bindSeat(hub, groupId, seat.id, sessionId)
  }
  return { seats: Object.fromEntries(snapshot.seats.map((seat, index) => [seat.label, { ...seat, sessionId: sessionIds[index] }])), sessionIds }
}

async function setAuto(hub, groupId) {
  const snapshot = await hub.bootstrap({ groupId })
  return hubOwner(hub, groupId, 'control.set', { mode: 'auto' }, {
    matrixRevision: snapshot.matrix.revision,
    controlEpoch: snapshot.matrix.controlEpoch,
  })
}

test('legacy single-matrix state migrates to the default group and infers its project directory', async () => {
  const bridge = new FakeBridge()
  const legacyStore = new MemoryStore()
  const legacy = new MatrixService({ store: legacyStore, bridge, clock: () => Date.now() })
  await legacy.init()
  await ownerOnService(legacy, 'matrix.create', { name: 'Legacy Project' })
  bridge.addSession('legacy-primary', '/tmp/legacy-project')
  bridge.addSession('legacy-member', '/tmp/legacy-project')
  const primary = (await ownerOnService(legacy, 'seat.create', { label: '主控' })).seatId
  const member = (await ownerOnService(legacy, 'seat.create', { label: '成员' })).seatId
  await ownerOnService(legacy, 'binding.bind', { seatId: primary, sessionId: 'legacy-primary' }, {
    matrixRevision: legacy.state.matrix.revision, bindingEpoch: 0,
  })
  await ownerOnService(legacy, 'binding.bind', { seatId: member, sessionId: 'legacy-member' }, {
    matrixRevision: legacy.state.matrix.revision, bindingEpoch: 0,
  })
  await ownerOnService(legacy, 'primary.set', { seatId: primary }, {
    matrixRevision: legacy.state.matrix.revision, controlEpoch: legacy.state.matrix.controlEpoch,
  })
  await ownerOnService(legacy, 'task.create', { title: '迁移后的任务' })
  await ownerOnService(legacy, 'doc.publishText', { title: '迁移资料', text: '旧项目的共享资料' })
  const migratedTask = legacy.state.tasks[0]
  const migratedDoc = legacy.state.docs[0]

  const bridge2 = new FakeBridge()
  bridge2.addSession('legacy-primary', '/tmp/legacy-project')
  bridge2.addSession('legacy-member', '/tmp/legacy-project')
  const store = new MemoryStore(structuredClone(legacyStore.value))
  const hub = new MatrixHub({ store, bridge: bridge2, clock: () => Date.now() })
  await hub.init()

  assert.equal(hub.groups.length, 1)
  assert.equal(hub.registry.defaultGroupId, 'group_default')
  assert.equal(hub.groups[0].name, 'Legacy Project')
  assert.equal(hub.groups[0].projectPath, '/tmp/legacy-project')
  const snapshot = await hub.bootstrap()
  assert.equal(snapshot.groupId, 'group_default')
  assert.equal(snapshot.group.name, 'Legacy Project')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].id, migratedTask.id)
  assert.equal(snapshot.docs.length, 1)
  assert.equal(snapshot.docs[0].id, migratedDoc.id)
  assert.equal(snapshot.seats.length, 2)
  assert.equal(snapshot.matrix.controlMode, 'manual')
  assert.ok(snapshot.groups.some(group => group.id === 'group_default'))
  assert.deepEqual(snapshot.sessions.map(session => session.sessionId).sort(), ['legacy-member', 'legacy-primary'])
})

test('two groups isolate tasks, docs, sessions and tools by project binding', async t => {
  const { a, b } = await createProjects(t)
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const hub = new MatrixHub({ store, bridge, clock: () => Date.now() })
  await hub.init()
  const groupA = await createGroup(hub, 'Project A', a)
  const groupB = await createGroup(hub, 'Project B', b)
  assert.notEqual(groupA.groupId, groupB.groupId)
  assert.equal(groupA.primarySeatId != null, true)
  assert.equal(groupA.reviewerSeatId != null, true)

  const boundA = await bindGroupSessions(hub, bridge, groupA.groupId, a, 'a')
  const boundB = await bindGroupSessions(hub, bridge, groupB.groupId, b, 'b')
  await setAuto(hub, groupA.groupId)
  await setAuto(hub, groupB.groupId)
  const snapshotA = await hub.bootstrap({ groupId: groupA.groupId })
  const snapshotB = await hub.bootstrap({ groupId: groupB.groupId })
  assert.deepEqual(snapshotA.sessions.map(session => session.sessionId).sort(), boundA.sessionIds.slice().sort())
  assert.deepEqual(snapshotB.sessions.map(session => session.sessionId).sort(), boundB.sessionIds.slice().sort())

  const primaryA = boundA.seats['主控']
  const primaryB = boundB.seats['主控']
  const taskA = await hub.executeAgentTool({
    sessionId: primaryA.sessionId, callId: 'create-a', turn: 1, name: 'matrix_task',
    args: { action: 'create', title: 'A 项目独占任务' },
  })
  const taskB = await hub.executeAgentTool({
    sessionId: primaryB.sessionId, callId: 'create-b', turn: 2, name: 'matrix_task',
    args: { action: 'create', title: 'B 项目独占任务' },
  })
  const taskAId = taskA.result.taskId
  const taskBId = taskB.result.taskId
  assert.ok(taskAId && taskBId && taskAId !== taskBId)

  const afterA = await hub.bootstrap({ groupId: groupA.groupId })
  const afterB = await hub.bootstrap({ groupId: groupB.groupId })
  assert.deepEqual(afterA.tasks.map(task => task.title), ['A 项目独占任务'])
  assert.deepEqual(afterB.tasks.map(task => task.title), ['B 项目独占任务'])

  const stateA = await hub.agentState(primaryA.sessionId)
  assert.equal(stateA.groupId, groupA.groupId)
  assert.equal(stateA.groupName, 'Project A')
  await assert.rejects(
    hub.executeAgentTool({
      sessionId: primaryB.sessionId, callId: 'cross-task', turn: 3, name: 'matrix_task',
      args: { action: 'report', taskId: taskAId, status: 'review', report: '跨团体汇报不应成功。' },
    }),
    error => error.code === 'task_not_found' || error.code === 'task_not_assigned',
  )
  await assert.rejects(
    hub.executeAgentTool({
      sessionId: 'unbound-session', callId: 'unbound', turn: 1, name: 'matrix_task',
      args: { action: 'create', title: '不应创建' },
    }),
    error => error.code === 'target_not_bound',
  )

  await hubOwner(hub, groupA.groupId, 'doc.publishText', { title: 'A 资料', text: '只属于 A' })
  const docA = (await hub.bootstrap({ groupId: groupA.groupId })).docs[0]
  const docB = (await hub.bootstrap({ groupId: groupB.groupId })).docs
  assert.equal(docA.title, 'A 资料')
  assert.equal(docB.length, 0)
  assert.equal((await hub.readDoc(docA.id, 1)).doc.title, 'A 资料')

  const extraSeat = await hubOwner(hub, groupB.groupId, 'seat.create', { label: '额外' })
  await assert.rejects(
    bindSeat(hub, groupB.groupId, extraSeat.seatId, primaryA.sessionId),
    error => error.code === 'session_already_bound',
  )
  bridge.addSession('wrong-project', b)
  const extraA = await hubOwner(hub, groupA.groupId, 'seat.create', { label: '额外 A' })
  await assert.rejects(
    bindSeat(hub, groupA.groupId, extraA.seatId, 'wrong-project'),
    error => error.code === 'session_project_mismatch',
  )
  await assert.rejects(
    hubOwner(hub, groupA.groupId, 'group.update', { groupId: groupA.groupId, projectPath: b }),
    error => error.code === 'group_project_exists',
  )
})

test('group update tracks bindings project path and renames the matrix', async t => {
  const { a, b, c } = await createProjects(t)
  const bridge = new FakeBridge()
  const hub = new MatrixHub({ store: new MemoryStore(), bridge, clock: () => Date.now() })
  await hub.init()
  const group = await createGroup(hub, 'Project A', a)
  await bindGroupSessions(hub, bridge, group.groupId, a, 'a')
  await assert.rejects(
    hubOwner(hub, group.groupId, 'group.update', { groupId: group.groupId, projectPath: c }),
    error => error.code === 'session_project_mismatch',
  )
  await hubOwner(hub, group.groupId, 'group.update', { groupId: group.groupId, name: 'Project A Renamed' })
  const snapshot = await hub.bootstrap({ groupId: group.groupId })
  assert.equal(snapshot.group.name, 'Project A Renamed')
  assert.equal(snapshot.matrix.name, 'Project A Renamed')
  assert.equal(snapshot.group.projectPath, a)
  assert.equal((await hubOwner(hub, group.groupId, 'group.create', {
    name: 'Project B', projectPath: b, seatLabels: [],
  })).projectPath, b)
})

test('group archiving blocks owner operations and automatic scans until restored', async t => {
  const { a } = await createProjects(t)
  const bridge = new FakeBridge()
  const hub = new MatrixHub({ store: new MemoryStore(), bridge, clock: () => Date.now() })
  await hub.init()
  const group = await createGroup(hub, 'Archivable', a)
  const archived = await hubOwner(hub, group.groupId, 'group.archive', { groupId: group.groupId })
  assert.ok(archived.archivedAt)
  const snapshot = await hub.bootstrap({ groupId: group.groupId })
  assert.ok(snapshot.group.archivedAt)
  await assert.rejects(
    hubOwner(hub, group.groupId, 'task.create', { title: '归档后不可创建' }),
    error => error.code === 'group_archived',
  )
  const scans = await hub.sweepAutoClaims()
  assert.equal(scans.groups.some(entry => entry.groupId === group.groupId), false)
  const restored = await hubOwner(hub, group.groupId, 'group.restore', { groupId: group.groupId })
  assert.equal(restored.archivedAt, null)
  const created = await hubOwner(hub, group.groupId, 'task.create', { title: '恢复后可创建' })
  assert.ok(created.taskId)
})

test('group.create is idempotent and auto claims run independently per group', async t => {
  const { a, b } = await createProjects(t)
  const bridge = new FakeBridge()
  const hub = new MatrixHub({ store: new MemoryStore(), bridge, clock: () => Date.now() })
  await hub.init()
  const operationId = nextOp()
  const payload = {
    name: 'Project A', projectPath: a, seatLabels: ['主控', '成员', '审查'],
    primaryLabel: '主控', reviewerLabel: '审查',
  }
  const first = await hub.executeOwner({ protocol: 1, operationId, command: 'group.create', payload })
  const second = await hub.executeOwner({ protocol: 1, operationId, command: 'group.create', payload })
  assert.equal(first.replayed, false)
  assert.equal(second.replayed, true)
  assert.equal(first.result.groupId, second.result.groupId)
  assert.equal(hub.groups.filter(group => group.name === 'Project A').length, 1)
  const groupB = await createGroup(hub, 'Project B', b)
  await bindGroupSessions(hub, bridge, first.result.groupId, a, 'group-a')
  await bindGroupSessions(hub, bridge, groupB.groupId, b, 'group-b')
  await setAuto(hub, first.result.groupId)
  await setAuto(hub, groupB.groupId)
  await hubOwner(hub, first.result.groupId, 'task.create', { title: 'Generic task A' })
  await hubOwner(hub, groupB.groupId, 'task.create', { title: 'Generic task B' })

  const scan = await hub.sweepAutoClaims()
  const byGroup = new Map(scan.groups.map(entry => [entry.groupId, entry]))
  assert.equal(byGroup.get(first.result.groupId).claimed.length, 1)
  assert.equal(byGroup.get(groupB.groupId).claimed.length, 1)
  const snapshotA = await hub.bootstrap({ groupId: first.result.groupId })
  const snapshotB = await hub.bootstrap({ groupId: groupB.groupId })
  assert.equal(snapshotA.tasks.find(task => task.title === 'Generic task A').assignments.length, 1)
  assert.equal(snapshotA.tasks.find(task => task.title === 'Generic task A').assignments[0].claimedBy, 'auto')
  assert.equal(snapshotB.tasks.find(task => task.title === 'Generic task B').assignments[0].claimedBy, 'auto')
})
