import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { MatrixService } from '../host/service.js'
import { DshBridge } from '../host/bridge.js'
import { MemoryStore } from '../host/store.js'

const PROJECT = '/tmp/session-matrix-v1100-project'
let sequence = 0
const op = () => `op-v1100-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.followups = []
    this.created = []
    this.failLabels = new Set()
    this.sequence = 0
  }
  addSession(sessionId, cwd = PROJECT) {
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd,
    })
  }
  async describeSessions() { return [...this.sessions.values()] }
  async describeSessionEligibility(sessionId) {
    const session = this.sessions.get(sessionId)
    if (!session) return { eligible: false, reason: 'Session does not exist.' }
    return { eligible: true, session: { sessionId, running: session.running, cwd: session.cwd } }
  }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async promptHuman() { return { accepted: true } }
  async cancelSession() { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
  async listAgentPresets() {
    return { available: true, defaultAgentPreset: 'standard', presets: [] }
  }
  async createProjectSession(request) {
    if (this.failLabels.has(request.label)) throw new Error('simulated session creation failure')
    this.sequence += 1
    const sessionId = `session-member-${this.sequence}`
    this.sessions.set(sessionId, {
      sessionId, running: false, agentAvailable: true, blank: false,
      parentSessionId: null, origin: null, cwd: request.projectPath,
    })
    this.created.push({ ...request, sessionId })
    return {
      sessionId,
      agentPreset: request.agentPreset ?? 'standard',
      workspaceId: 'workspace-project',
      titleApplied: true,
      personaMessageId: `message-persona-${this.sequence}`,
      personaSeq: 3,
    }
  }
}

async function setup({ projectPath = PROJECT } = {}) {
  const bridge = new FakeBridge()
  const bindingChanges = []
  const store = new MemoryStore()
  const service = new MatrixService({
    store, bridge, clock: () => Date.now(), projectPath,
    onBindingChange: async (sessionId, binding, active) => {
      bindingChanges.push({ sessionId, binding, active })
    },
  })
  await service.init()
  bridge.addSession('session-p')
  bridge.addSession('session-m')
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Auto Provisioning' })
  const seatP = (await owner('seat.create', { label: '主控' })).seatId
  const seatM = (await owner('seat.create', { label: '研究' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatM, 'session-m']]) {
    await owner('binding.bind', { seatId, sessionId }, {
      matrixRevision: service.state.matrix.revision,
      bindingEpoch: service.state.seats.find(seat => seat.id === seatId).bindingEpoch,
    })
  }
  await owner('primary.set', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  await owner('control.set', { mode: 'auto' }, {
    matrixRevision: service.state.matrix.revision, controlEpoch: service.state.matrix.controlEpoch,
  })
  bindingChanges.length = 0
  return { service, bridge, owner, seatP, seatM, bindingChanges }
}

async function tool(service, args, callId = `call-${++sequence}`) {
  return (await service.executeAgentTool({
    sessionId: 'session-p', callId, turn: -1, name: 'matrix_task', args,
  })).result
}

test('split autoProvision creates missing role members, reuses bound roles and binds an existing unbound seat', async () => {
  const { service, bridge, owner, bindingChanges } = await setup()
  const designSeat = (await owner('seat.create', { label: '设计' })).seatId
  const parent = await owner('task.create', { title: '大任务拆解' })
  const out = await tool(service, {
    action: 'split', taskId: parent.taskId, autoProvision: true,
    subtasks: [
      { title: '前端页面', requiredRole: '前端', persona: '你是资深前端工程师。' },
      { title: '后端接口', requiredRole: '后端' },
      { title: '研究方案', requiredRole: '研究' },
      { title: '设计评审', requiredRole: '设计', persona: '你是资深设计师。' },
    ],
  })
  const provision = out.autoProvision
  assert.equal(provision.members.length, 4)
  assert.equal(provision.members.find(item => item.role === '前端').status, 'created')
  assert.equal(provision.members.find(item => item.role === '后端').status, 'created')
  assert.equal(provision.members.find(item => item.role === '研究').status, 'existing')
  assert.equal(provision.members.find(item => item.role === '设计').status, 'bound_existing')
  assert.equal(provision.members.find(item => item.role === '设计').seatId, designSeat)
  assert.equal(provision.skipped.length, 0)
  assert.equal(bridge.created.length, 3)
  assert.equal(bindingChanges.length, 3)
  const seats = new Map(service.state.seats.map(seat => [seat.label, seat]))
  assert.equal(seats.size, 5)
  assert.equal(seats.get('前端').persona, '你是资深前端工程师。')
  assert.match(seats.get('后端').persona, /你是本项目的「后端」成员/)
  assert.match(seats.get('后端').persona, /后端接口/)
  assert.equal(seats.get('设计').persona, '你是资深设计师。')
  for (const role of ['前端', '后端', '研究', '设计']) {
    const seat = seats.get(role)
    assert.ok(service._activeBindingOf(seat), `${role} must have an active binding`)
    const child = service.state.tasks.find(task => task.parentTaskId === parent.taskId && task.requiredRole === role)
    assert.ok(child, `${role} subtask should exist`)
    assert.equal(child.claimSeatId, seat.id)
    assert.equal(child.assignments.length, 0, 'auto-provisioned subtasks wait for normal auto-claim')
  }
  assert.equal(Object.keys(service.state.messages).length, 0)

  const swept = await service.sweepAutoClaims()
  assert.equal(swept.claimed.length, 2)
  const claimedSeats = new Set(swept.claimed.map(item => item.seatId))
  const provisionedSeatIds = new Set([seats.get('前端').id, seats.get('后端').id, seats.get('设计').id])
  assert.ok([...claimedSeats].some(seatId => provisionedSeatIds.has(seatId)), 'at least one newly provisioned/bound member should claim a task')
  for (const item of swept.claimed) {
    const child = service.state.tasks.find(task => task.id === item.taskId)
    assert.equal(item.seatId, child.claimSeatId)
  }
})

test('autoProvision reports missing roles and does not create members for a parent with an inherited claim target', async () => {
  const { service, owner, seatM } = await setup()
  const noRole = await owner('task.create', { title: '无职务拆解' })
  const noRoleSplit = await tool(service, {
    action: 'split', taskId: noRole.taskId, autoProvision: true,
    subtasks: [{ title: '子任务甲' }, { title: '子任务乙' }],
  })
  assert.equal(noRoleSplit.autoProvision.members.length, 0)
  assert.equal(noRoleSplit.autoProvision.skipped[0].reason, 'no_required_roles')

  const seat = service.state.seats.find(item => item.id === seatM)
  const inherited = await owner('task.create', {
    title: '已分派父任务', seatId: seatM,
  }, { matrixRevision: service.state.matrix.revision, bindingEpoch: seat.bindingEpoch })
  const inheritedSplit = await tool(service, {
    action: 'split', taskId: inherited.taskId, autoProvision: true,
    subtasks: [
      { title: '前端子任务', requiredRole: '前端' },
      { title: '后端子任务', requiredRole: '后端' },
    ],
  })
  assert.equal(inheritedSplit.autoProvision.members.length, 0)
  assert.equal(inheritedSplit.autoProvision.skipped[0].reason, 'parent_claim_target')
  assert.equal(service.state.seats.some(item => item.label === '前端'), false)
  for (const child of service.state.tasks.filter(task => task.parentTaskId === inherited.taskId)) {
    assert.equal(child.claimSeatId, seatM)
  }
})

test('autoProvision keeps the split usable when one member creation fails', async () => {
  const { service, bridge, owner } = await setup()
  bridge.failLabels.add('后端')
  const parent = await owner('task.create', { title: '部分失败的拆解' })
  const out = await tool(service, {
    action: 'split', taskId: parent.taskId, autoProvision: true,
    subtasks: [
      { title: '前端实现', requiredRole: '前端' },
      { title: '后端实现', requiredRole: '后端' },
    ],
  })
  assert.equal(out.subtasks.length, 2)
  assert.equal(out.autoProvision.members.length, 1)
  assert.equal(out.autoProvision.members[0].role, '前端')
  const failed = out.autoProvision.skipped.find(item => item.role === '后端')
  assert.equal(failed.reason, 'provision_failed')
  assert.equal(failed.error.code, 'provision_failed')
  assert.equal(service.state.seats.some(item => item.label === '前端'), true)
  assert.equal(service.state.seats.some(item => item.label === '后端'), false)
  const backendChild = service.state.tasks.find(task => task.parentTaskId === parent.taskId && task.requiredRole === '后端')
  assert.ok(backendChild)
  assert.ok(!backendChild.claimSeatId)
})

test('autoProvision caps new members per split and requires a project directory', async () => {
  const { service, owner } = await setup()
  const parent = await owner('task.create', { title: '九角色拆解' })
  const subtasks = Array.from({ length: 9 }, (_, index) => ({
    title: `角色${index + 1}任务`, requiredRole: `角色${index + 1}`,
  }))
  const out = await tool(service, {
    action: 'split', taskId: parent.taskId, autoProvision: true, subtasks,
  })
  assert.equal(out.autoProvision.members.length, 8)
  const skipped = out.autoProvision.skipped.find(item => item.reason === 'limit_reached')
  assert.ok(skipped)
  assert.equal(skipped.role, '角色9')

  const noProject = await setup({ projectPath: null })
  const parent2 = await noProject.owner('task.create', { title: '无项目拆解' })
  await assert.rejects(
    tool(noProject.service, {
      action: 'split', taskId: parent2.taskId, autoProvision: true,
      subtasks: [{ title: '前端任务', requiredRole: '前端' }, { title: '后端任务', requiredRole: '后端' }],
    }),
    error => error.code === 'project_not_configured',
  )
  assert.equal(noProject.service.state.tasks.some(task => task.parentTaskId === parent2.taskId), false)
})

test('matrix_task schema exposes split autoProvision and per-subtask provisioning fields', async () => {
  const tools = await readFile(new URL('../host/tools.js', import.meta.url), 'utf8')
  assert.match(tools, /autoProvision: \{ type: 'boolean'/)
  assert.match(tools, /persona: \{ type: 'string', maxLength: 8000/)
  assert.match(tools, /agentPreset: \{ type: 'string', maxLength: 160/)
  assert.match(tools, /autoProvision: args\?\.autoProvision/)
})

test('DshBridge resolves a DSH 0.4 workspace path from its default environment', async () => {
  const registry = {
    list() {
      return [{ id: 'ws-04', title: 'Alpha', sessionIds: ['session-1'], defaultEnvironmentId: 'env-1' }]
    },
    environments: {
      mainDirectory(id) {
        assert.equal(id, 'env-1')
        return '/tmp/alpha'
      },
    },
  }
  const bridge = new DshBridge({ get(name) { return name === 'workspaceRegistry' ? registry : null } })
  assert.deepEqual(await bridge.describeSessionWorkspace('session-1'), {
    id: 'ws-04', title: 'Alpha', path: '/tmp/alpha',
  })
})
