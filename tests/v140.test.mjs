import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MatrixService, DEFAULT_LIMITS } from '../plugin/host/service.js'
import { MatrixHub } from '../plugin/host/groups.js'
import { MemoryStore } from '../plugin/host/store.js'

let sequence = 0
const op = () => `op-v140-${++sequence}`

class FakeBridge {
  constructor() {
    this.sessions = new Map()
    this.prompts = []
    this.followups = []
  }
  addSession(sessionId, cwd = '/tmp/matrix-test') {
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
  async promptHuman(sessionId, text, requestId) { this.prompts.push({ sessionId, text, requestId }); return { accepted: true } }
  async followupAuto(sessionId, message) { this.followups.push({ sessionId, message }) }
  async cancelSession() { return true }
  async queueSnapshot() { return { nextTurn: [], nextStep: [], agentStatus: 'idle' } }
}

async function setup() {
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const service = new MatrixService({ store, bridge, clock: () => Date.now() })
  await service.init()
  for (const suffix of ['p', 'm', 'm2', 'r']) bridge.addSession(`session-${suffix}`)
  const owner = async (command, payload = {}, expected = {}) => (await service.executeOwner({
    protocol: 1, operationId: op(), matrixId: service.state.matrix?.id, command, expected, payload,
  })).result
  await owner('matrix.create', { name: 'Config Center' })
  const seatP = (await owner('seat.create', { label: 'Primary' })).seatId
  const seatM = (await owner('seat.create', { label: 'Member' })).seatId
  const seatM2 = (await owner('seat.create', { label: 'Member 2' })).seatId
  const seatR = (await owner('seat.create', { label: 'Review' })).seatId
  for (const [seatId, sessionId] of [[seatP, 'session-p'], [seatM, 'session-m'], [seatM2, 'session-m2'], [seatR, 'session-r']]) {
    await owner('binding.bind', { seatId, sessionId }, { matrixRevision: service.state.matrix.revision, bindingEpoch: 0 })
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
  return { service, bridge, store, owner, seatP, seatM, seatR }
}

test('limits.update persists booleans, counts, sizes and timeout thresholds with audit', async () => {
  const { service, bridge, store, owner } = await setup()
  const revisionBefore = service.state.matrix.revision
  const updated = await owner('limits.update', {
    autoClaimEnabled: false,
    autoReviewEnabled: false,
    taskTimeoutAlertsEnabled: false,
    maxAutoConcurrent: 5,
    autoWindowMs: 120000,
    maxMessageChars: 8000,
    maxAttachmentBytes: 5 * 1024 * 1024,
    maxAttachmentReadBytes: 64 * 1024,
    queuedMs: 0,
    startedMs: 30,
    executingMs: 60,
  }, { matrixRevision: revisionBefore })
  assert.equal(service.state.matrix.revision, revisionBefore + 1)
  assert.equal(updated.limits.autoClaimEnabled, false)
  assert.equal(updated.limits.autoReviewEnabled, false)
  assert.equal(updated.limits.taskTimeoutAlertsEnabled, false)
  assert.equal(updated.limits.maxAutoConcurrent, 5)
  assert.equal(updated.limits.autoWindowMs, 120000)
  assert.equal(updated.limits.maxMessageChars, 8000)
  assert.equal(updated.limits.maxAttachmentBytes, 5 * 1024 * 1024)
  assert.equal(updated.limits.maxAttachmentReadBytes, 64 * 1024)
  assert.equal(updated.limits.taskTimeouts.queuedMs, 0)
  assert.equal(updated.limits.taskTimeouts.startedMs, 30)
  assert.equal(updated.limits.taskTimeouts.executingMs, 60)
  assert.ok(service.state.audit.some(entry => entry.kind === 'limits.updated'
    && entry.data.keys.includes('maxAutoConcurrent')))

  const reloaded = new MatrixService({
    store: new MemoryStore(structuredClone(service.state)), bridge, clock: () => Date.now(),
  })
  await reloaded.init()
  assert.equal(reloaded.state.limits.autoClaimEnabled, false)
  assert.equal(reloaded.state.limits.maxAutoConcurrent, 5)
  assert.equal(reloaded.state.limits.taskTimeouts.startedMs, 30)
  assert.equal(reloaded.state.limits.maxAutoConcurrent, service.state.limits.maxAutoConcurrent)
})

test('limits.update rejects unknown, wrong-type, fractional and out-of-range values without changing limits', async () => {
  const { service, owner } = await setup()
  const baseline = structuredClone(service.state.limits)
  const invalid = [
    { unknownSetting: 1 },
    { autoClaimEnabled: 'false' },
    { maxAutoConcurrent: 1.5 },
    { maxAutoConcurrent: 0 },
    { maxAutoConcurrent: 101 },
    { autoWindowMs: 59999 },
    { queuedMs: -1 },
    { maxMessageChars: 99 },
    { maxAttachmentReadBytes: 20 * 1024 * 1024 },
    {},
  ]
  for (const payload of invalid) {
    await assert.rejects(owner('limits.update', payload), error => error.code === 'invalid_request')
  }
  assert.deepEqual(service.state.limits, baseline)
})

test('limits.reset restores every default field', async () => {
  const { service, owner } = await setup()
  await owner('limits.update', {
    autoClaimEnabled: false,
    maxAutoConcurrent: 9,
    maxHop: 12,
    maxMessageChars: 500,
    executingMs: 0,
  })
  assert.equal(service.state.limits.maxAutoConcurrent, 9)
  const reset = await owner('limits.reset')
  assert.deepEqual(reset.limits, DEFAULT_LIMITS)
  assert.deepEqual(service.state.limits, DEFAULT_LIMITS)
  assert.ok(service.state.audit.some(entry => entry.kind === 'limits.reset'))
})

test('autoClaimEnabled false pauses automatic claims until re-enabled', async () => {
  const { service, owner } = await setup()
  await owner('limits.update', { autoClaimEnabled: false })
  await owner('task.create', { title: '配置自动领取' })
  const disabled = await service.sweepAutoClaims()
  assert.equal(disabled.claimed.length, 0)
  assert.equal(disabled.reason, 'auto_claim_disabled')
  await owner('limits.update', { autoClaimEnabled: true })
  const enabled = await service.sweepAutoClaims()
  assert.equal(enabled.claimed.length, 1)
  assert.equal(enabled.reason, 'claimed')
})

test('autoReviewEnabled false pauses review notifications until re-enabled', async () => {
  const { service, owner } = await setup()
  const created = await owner('task.create', { title: '配置自动评审' })
  const task = service.state.tasks.find(item => item.id === created.taskId)
  await owner('task.update', { taskId: task.id, status: 'review', version: task.version })
  await owner('limits.update', { autoReviewEnabled: false })
  const disabled = await service.sweepReviewHandoffs()
  assert.equal(disabled.notified.length, 0)
  assert.equal(disabled.reason, 'auto_review_disabled')
  await owner('limits.update', { autoReviewEnabled: true })
  const enabled = await service.sweepReviewHandoffs()
  assert.equal(enabled.notified.length, 1)
  assert.equal(enabled.reason, 'notified')
})

test('taskTimeoutAlertsEnabled false suppresses new timeout alerts until re-enabled', async () => {
  const { service, owner } = await setup()
  const created = await owner('task.create', { title: '配置超时告警' })
  const task = service.state.tasks.find(item => item.id === created.taskId)
  task.stage = {
    assignmentId: 'assign_config_timeout',
    queuedAt: new Date(Date.now() - 60000).toISOString(),
    startedAt: null,
    executingAt: null,
  }
  await owner('limits.update', { queuedMs: 0, taskTimeoutAlertsEnabled: false })
  const disabled = await owner('task.timeouts.scan')
  assert.equal(disabled.count, 0)
  assert.equal(disabled.reason, 'timeout_alerts_disabled')
  await owner('limits.update', { taskTimeoutAlertsEnabled: true })
  const enabled = await owner('task.timeouts.scan')
  assert.equal(enabled.count, 1)
  assert.equal(enabled.alerts[0].kind, 'queued')
})

test('limits are isolated per group and survive a second group update', async t => {
  const root = await mkdtemp(join(tmpdir(), 'session-matrix-v140-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const a = join(root, 'project-a')
  const b = join(root, 'project-b')
  await Promise.all([mkdir(a), mkdir(b)])
  const bridge = new FakeBridge()
  const store = new MemoryStore()
  const hub = new MatrixHub({ store, bridge, clock: () => Date.now() })
  await hub.init()
  const hubOwner = async (groupId, command, payload = {}, expected = {}) => {
    const envelope = { protocol: 1, operationId: op(), groupId, command, expected, payload }
    if (command !== 'group.create') envelope.matrixId = (await hub.bootstrap({ groupId })).matrix?.id
    return (await hub.executeOwner(envelope)).result
  }
  const groupA = await hubOwner(undefined, 'group.create', {
    name: '配置 A', projectPath: a, seatLabels: ['主控', '审查'], primaryLabel: '主控', reviewerLabel: '审查',
  })
  const groupB = await hubOwner(undefined, 'group.create', {
    name: '配置 B', projectPath: b, seatLabels: ['主控', '审查'], primaryLabel: '主控', reviewerLabel: '审查',
  })
  const snapA = await hub.bootstrap({ groupId: groupA.groupId })
  await hubOwner(groupA.groupId, 'limits.update', { maxAutoConcurrent: 7, autoWindowMs: 180000 }, {
    matrixRevision: snapA.matrix.revision,
  })
  const afterA = await hub.bootstrap({ groupId: groupA.groupId })
  const afterB = await hub.bootstrap({ groupId: groupB.groupId })
  assert.equal(afterA.limits.maxAutoConcurrent, 7)
  assert.equal(afterA.limits.autoWindowMs, 180000)
  assert.equal(afterB.limits.maxAutoConcurrent, DEFAULT_LIMITS.maxAutoConcurrent)
  assert.equal(afterB.limits.autoWindowMs, DEFAULT_LIMITS.autoWindowMs)
  assert.deepEqual(afterA.scanEnvironment, {
    autoClaimDisabledByEnv: process.env.SESSION_MATRIX_AUTO_CLAIM === '0',
    autoReviewDisabledByEnv: process.env.SESSION_MATRIX_AUTO_REVIEW === '0',
  })
})
