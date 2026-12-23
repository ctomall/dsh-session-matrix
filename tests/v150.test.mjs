import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MatrixService } from '../plugin/host/service.js'
import { MemoryStore } from '../plugin/host/store.js'

const PROJECT = '/tmp/session-matrix-v150-project'
let sequence = 0
const op = () => `op-v150-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
    this.created = []
    this.bindings = []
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
  async promptHuman(sessionId, text, requestId) {
    this.prompts.push({ sessionId, text, requestId })
    return { accepted: true }
  }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession() { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
  async listAgentPresets() {
    return {
      available: true,
      defaultAgentPreset: 'standard',
      presets: [
        { id: 'standard', name: 'Standard', isDefault: true, broken: null },
        { id: 'cordis', name: 'Cordis', isDefault: false, broken: null },
      ],
    }
  }
  async createProjectSession(request) {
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

async function setup() {
  const bridge = new FakeBridge()
  const bindingChanges = []
  const store = new MemoryStore()
  const service = new MatrixService({
    store, bridge, clock: () => Date.now(), projectPath: PROJECT,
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
  await owner('matrix.create', { name: 'Member Provisioning' })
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
  return { service, bridge, store, owner, seatP, seatM, bindingChanges }
}

async function provision(service, args, callId = 'member-call-1', sessionId = 'session-p') {
  return service.executeAgentTool({
    sessionId, callId, turn: -1, name: 'matrix_member', args,
  })
}

test('primary provisions a new member session with a unique seat, binding and persona', async () => {
  const { service, bridge, bindingChanges, seatP } = await setup()
  const out = await provision(service, {
    action: 'create',
    label: '前端',
    persona: '你是资深前端工程师，负责界面实现、交互验证与可访问性检查。',
    agentPreset: 'cordis',
  })
  const result = out.result
  assert.equal(result.label, '前端')
  assert.equal(result.persona, '你是资深前端工程师，负责界面实现、交互验证与可访问性检查。')
  assert.equal(result.createdBy, 'agent')
  assert.equal(result.createdBySeatId, seatP)
  assert.equal(result.agentPreset, 'cordis')
  assert.equal(result.sessionId, 'session-member-1')
  assert.equal(result.workspaceId, 'workspace-project')
  assert.equal(result.personaApplied, true)
  assert.equal(bridge.created.length, 1)
  assert.equal(bridge.created[0].projectPath, PROJECT)
  assert.equal(bridge.created[0].title, '前端')
  assert.equal(bridge.created[0].label, '前端')
  assert.equal(bridge.created[0].persona, result.persona)
  assert.equal(bridge.created[0].agentPreset, 'cordis')

  const seat = service.state.seats.find(item => item.id === result.seatId)
  assert.ok(seat)
  assert.equal(seat.createdBy, 'agent')
  assert.equal(seat.createdBySeatId, seatP)
  assert.equal(seat.persona, result.persona)
  assert.equal(seat.agentPreset, 'cordis')
  assert.equal(seat.bindingEpoch, 1)
  const binding = service.state.bindings.find(item => item.id === result.bindingId)
  assert.equal(binding.seatId, seat.id)
  assert.equal(binding.sessionId, 'session-member-1')
  assert.equal(binding.endedAt, null)
  assert.equal(seat.activeBindingId, binding.id)
  assert.equal(bindingChanges.length, 1)
  assert.equal(bindingChanges[0].sessionId, 'session-member-1')
  assert.equal(bindingChanges[0].active, true)
  assert.ok(service.state.audit.some(entry => entry.kind === 'seat.provisioned' && entry.actor === 'agent'
    && entry.data.seatId === result.seatId && entry.data.sessionId === 'session-member-1'))

  const snapshot = service._publicSnapshot()
  const publicSeat = snapshot.seats.find(item => item.id === result.seatId)
  assert.equal(publicSeat.persona, result.persona)
  assert.equal(publicSeat.createdBy, 'agent')
  assert.equal(publicSeat.agentPreset, 'cordis')
  const state = await service.agentState('session-p')
  assert.equal(state.seats.find(item => item.seatId === result.seatId).persona, result.persona)
  assert.equal(state.seats.find(item => item.seatId === result.seatId).createdBy, 'agent')
})

test('only the primary may provision and manual control blocks provisioning', async () => {
  const { service, owner, bridge } = await setup()
  await assert.rejects(
    provision(service, { action: 'create', label: '成员创建', persona: '成员不能创建。' }, 'member-denied', 'session-m'),
    error => error.code === 'permission_denied',
  )
  assert.equal(bridge.created.length, 0)
  const snap = await service.agentState('session-p')
  assert.equal(snap.seats.some(item => item.label === '成员创建'), false)

  const before = service.state.matrix.revision
  await owner('control.set', { mode: 'manual' }, {
    matrixRevision: before, controlEpoch: service.state.matrix.controlEpoch,
  })
  await assert.rejects(
    provision(service, { action: 'create', label: '手动成员', persona: '创建应在自动模式下进行。' }, 'member-manual'),
    error => error.code === 'manual_control_active',
  )
  assert.equal(bridge.created.length, 0)
  const presets = await provision(service, { action: 'presets' }, 'member-presets')
  assert.equal(presets.result.available, true)
  assert.equal(presets.result.defaultAgentPreset, 'standard')
})

test('duplicate labels, empty personas and malformed actions are rejected without creating sessions', async () => {
  const { service, bridge } = await setup()
  await assert.rejects(
    provision(service, { action: 'create', label: '研究', persona: '标签重复。' }, 'duplicate-label'),
    error => error.code === 'seat_label_in_use',
  )
  await assert.rejects(
    provision(service, { action: 'create', label: '空人设', persona: '   ' }, 'empty-persona'),
    error => error.code === 'invalid_request',
  )
  await assert.rejects(
    provision(service, { action: 'delete', label: '无效动作', persona: '人设。' }, 'bad-action'),
    error => error.code === 'invalid_request',
  )
  assert.equal(bridge.created.length, 0)
  assert.equal(service.state.seats.some(item => item.label === '空人设'), false)
})

test('a held primary cannot provision a new member', async () => {
  const { service, owner, bridge, seatP } = await setup()
  const snap = await service.agentState('session-p')
  const seat = service.state.seats.find(item => item.id === seatP)
  await owner('seat.hold', { seatId: seatP }, {
    matrixRevision: service.state.matrix.revision,
    controlEpoch: service.state.matrix.controlEpoch,
    bindingEpoch: seat.bindingEpoch,
  })
  assert.equal(snap.role, 'primary')
  await assert.rejects(
    provision(service, { action: 'create', label: '接管成员', persona: '接管时不能创建。' }, 'held-primary'),
    error => error.code === 'seat_held',
  )
  assert.equal(bridge.created.length, 0)
  assert.equal(service.state.seats.some(item => item.label === '接管成员'), false)
})

test('a provisioned seat is available to the existing automatic task claim path', async () => {
  const { service, owner } = await setup()
  const result = (await provision(service, {
    action: 'create',
    label: '前端',
    persona: '你负责前端实现与验证。',
  })).result
  const task = await owner('task.create', { title: '前端 支付页面适配', description: '支付页面实现。' })
  const claimed = await service.sweepAutoClaims()
  const current = service.state.tasks.find(item => item.id === task.taskId)
  assert.equal(current.assignments.length, 1)
  assert.equal(current.assignments[0].seatId, result.seatId)
  assert.equal(current.assignments[0].claimedBy, 'auto')
  assert.equal(claimed.claimed.length, 1)
  const message = service.state.messages[current.assignments[0].messageId]
  assert.equal(message.targetSeatId, result.seatId)
  assert.equal(message.originSeatId, service.state.matrix.primarySeatId)
})
