import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import { ScopedStore } from './store.js'
import { MatrixService } from './service.js'
import { MatrixError, newId, nowIso, normalizeText, sha256, stableStringify } from './util.js'

const GROUPS_KEY = 'groups'
const DEFAULT_GROUP_ID = 'group_default'
const DEFAULT_GROUP_STATE_KEY = 'current'
const GROUP_STATE_PREFIX = 'group:'
const REGISTRY_SCHEMA_VERSION = 1
const MAX_GROUPS = 50
const MAX_ADMIN_OPERATIONS = 200

const ACTIVE_AUTO_STATUSES = new Set(['dispatching', 'accepted', 'inbox', 'claimed', 'committed', 'uncertain'])
const ACTIVE_EVENT_MESSAGE_STATUSES = new Set([...ACTIVE_AUTO_STATUSES, 'queued'])
const BUSY_MESSAGE_STATUSES = new Set([
  ...ACTIVE_AUTO_STATUSES, 'queued', 'held',
])

function groupNow(clock) {
  return nowIso(clock)
}

function normalizeGroupName(value) {
  return normalizeText(value, 'name', 120)
}

function normalizeProjectPathInput(value) {
  const raw = normalizeText(value, 'projectPath', 500)
  if (!isAbsolute(raw)) throw new MatrixError('invalid_request', 'projectPath must be an absolute directory path.')
  return resolvePath(raw)
}

function registryHash(groupId, command, payload, expected) {
  return sha256(stableStringify({ groupId: groupId ?? null, command, payload, expected }))
}

function operationError(operation) {
  return new MatrixError(
    operation.error?.code ?? 'operation_failed',
    operation.error?.message ?? 'The group operation failed.',
    operation.error?.details,
  )
}

function compactSnapshotMessage(message) {
  const evidence = Array.isArray(message.evidence) ? message.evidence : []
  return {
    id: message.id,
    deliveryId: message.deliveryId,
    chainId: message.chainId,
    hop: message.hop,
    origin: message.origin,
    originSeatId: message.originSeatId,
    targetSeatId: message.targetSeatId,
    taskId: message.taskId ?? null,
    docRefs: message.docRefs ?? [],
    text: message.text,
    status: message.status,
    createdAt: message.createdAt,
    queuedAt: message.queuedAt,
    requiresManualRelease: message.requiresManualRelease === true,
    freezeReason: message.freezeReason ?? null,
    evidence: evidence.slice(-4),
    evidenceTotal: evidence.length,
  }
}

function compactSnapshotTask(task) {
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    acceptance: task.acceptance,
    version: task.version,
    requiredRole: task.requiredRole ?? null,
    reports: Array.isArray(task.reports) ? task.reports.slice(-10) : [],
    latestReport: Array.isArray(task.reports) && task.reports.length ? task.reports[task.reports.length - 1] : null,
    reportCount: Array.isArray(task.reports) ? task.reports.length : 0,
    dependencies: task.dependencies ?? [],
    assignments: (task.assignments ?? []).map(assignment => ({
      id: assignment.id,
      seatId: assignment.seatId,
      messageId: assignment.messageId ?? null,
      claimedBy: assignment.claimedBy ?? null,
      supersededAt: assignment.supersededAt ?? null,
      createdAt: assignment.createdAt ?? null,
    })),
    artifactRefs: task.artifactRefs ?? [],
    externalRefs: task.externalRefs ?? [],
    alerts: task.alerts ?? [],
    health: task.health ?? null,
    lastProgressAt: task.lastProgressAt ?? null,
    lastReportedAt: task.lastReportedAt ?? null,
    supersededAt: task.supersededAt ?? null,
    supersededBy: task.supersededBy ?? null,
    supersededBySeatId: task.supersededBySeatId ?? null,
    supersededReason: task.supersededReason ?? null,
    replacedBy: task.replacedBy ?? null,
    supersededFromStatus: task.supersededFromStatus ?? null,
    parentTaskId: task.parentTaskId ?? null,
    subtaskOrder: task.subtaskOrder ?? null,
    claimSeatId: task.claimSeatId ?? null,
    acceptedBy: task.acceptedBy ?? null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function compactSnapshotChain(chain) {
  return { id: chain.id, state: chain.state, breaker: chain.breaker ?? null }
}

/**
 * One DSH Host can coordinate several project groups. Each group has its own
 * MatrixService state, seats, bindings, tasks, docs, messages, reviews and
 * automatic-scheduling scans. Tools and owner commands route by the session
 * binding / group id, never by a global ambient matrix.
 */
export class MatrixHub {
  constructor({ store, bridge, clock = Date.now, onChange, onBindingChange, logger }) {
    this.store = store
    this.bridge = bridge
    this.clock = clock
    this.onChange = onChange
    this.onBindingChange = onBindingChange
    this.logger = logger
    this.registry = null
    this.groups = []
    this.services = new Map()
    this.sessionGroups = new Map()
    this.tail = Promise.resolve()
    this.ready = false
  }

  async init() {
    if (this.ready) return
    let registry = await this.store.load(GROUPS_KEY)
    let changed = false
    if (!registry) {
      const legacy = await this.store.load(DEFAULT_GROUP_STATE_KEY)
      registry = this._migrateLegacyRegistry(legacy)
      changed = true
    } else {
      registry = this._normalizeRegistry(registry)
    }
    this.registry = registry
    this.groups = registry.groups
    for (const operation of Object.values(this.registry.operations)) {
      if (operation.status !== 'in_progress') continue
      operation.status = 'failed'
      operation.error = { code: 'operation_interrupted', message: 'Host restarted while the group operation was not settled.' }
      operation.finishedAt = groupNow(this.clock)
      changed = true
    }
    if (changed) await this._saveRegistry()
    await Promise.all(this.groups.map(group => this._loadGroup(group)))
    await this._inferProjectPaths()
    this._rebuildSessionIndex()
    this.ready = true
  }

  _migrateLegacyRegistry(legacy) {
    const now = groupNow(this.clock)
    const matrix = legacy?.matrix
    return {
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      defaultGroupId: DEFAULT_GROUP_ID,
      groups: [{
        id: DEFAULT_GROUP_ID,
        name: matrix?.name ? normalizeGroupName(matrix.name) : 'Session Matrix',
        projectPath: null,
        stateKey: DEFAULT_GROUP_STATE_KEY,
        createdAt: matrix?.createdAt ?? now,
        updatedAt: now,
        archivedAt: null,
      }],
      operations: {},
      audit: [],
    }
  }

  _normalizeRegistry(raw) {
    const now = groupNow(this.clock)
    const registry = raw && typeof raw === 'object' ? raw : {}
    const groups = Array.isArray(registry.groups) ? registry.groups : []
    if (!groups.length) return this._migrateLegacyRegistry(null)
    const ids = new Set()
    const stateKeys = new Set()
    const normalized = groups.map(group => {
      if (!group || typeof group !== 'object') throw new MatrixError('group_registry_corrupt', 'A group registry entry is invalid.')
      const id = typeof group.id === 'string' && group.id ? group.id : null
      if (!id || ids.has(id)) throw new MatrixError('group_registry_corrupt', 'Group ids in the registry must be unique.')
      ids.add(id)
      const stateKey = typeof group.stateKey === 'string' && group.stateKey ? group.stateKey : `${GROUP_STATE_PREFIX}${id}`
      if (stateKeys.has(stateKey)) throw new MatrixError('group_registry_corrupt', 'Group state keys in the registry must be unique.')
      stateKeys.add(stateKey)
      return {
        id,
        name: typeof group.name === 'string' && group.name.trim() ? group.name.slice(0, 120) : 'Session Matrix',
        projectPath: typeof group.projectPath === 'string' && group.projectPath ? resolvePath(group.projectPath) : null,
        stateKey,
        createdAt: group.createdAt ?? now,
        updatedAt: group.updatedAt ?? group.createdAt ?? now,
        archivedAt: group.archivedAt ?? null,
      }
    })
    const defaultGroupId = normalized.some(group => group.id === registry.defaultGroupId)
      ? registry.defaultGroupId
      : normalized[0].id
    return {
      schemaVersion: REGISTRY_SCHEMA_VERSION,
      defaultGroupId,
      groups: normalized,
      operations: registry.operations && typeof registry.operations === 'object' ? registry.operations : {},
      audit: Array.isArray(registry.audit) ? registry.audit.slice(-500) : [],
    }
  }

  _serviceForGroup(group) {
    return new MatrixService({
      store: new ScopedStore(this.store, group.stateKey),
      bridge: this.bridge,
      clock: this.clock,
      logger: this.logger,
      projectPath: group.projectPath,
      onChange: () => this.onChange?.(group.id),
      onBindingChange: async (sessionId, binding, active) => {
        await this._onBindingChange(group.id, sessionId, binding, active)
      },
    })
  }

  async _loadGroup(group) {
    const service = this._serviceForGroup(group)
    await service.init()
    this.services.set(group.id, service)
    service.projectPath = group.projectPath ? resolvePath(group.projectPath) : null
  }

  async _inferProjectPaths() {
    const candidates = this.groups.filter(group => !group.projectPath)
    if (!candidates.length || !this.bridge?.describeSessions) return
    let sessions
    try {
      sessions = await this.bridge.describeSessions({ fresh: true, timeoutMs: 3000 })
    } catch (error) {
      this.logger?.warn?.('session-matrix: could not inspect session cwd for group project paths', error)
      return
    }
    const bySession = new Map((Array.isArray(sessions) ? sessions : []).map(session => [session.sessionId, session]))
    let changed = false
    for (const group of candidates) {
      const service = this.services.get(group.id)
      const active = (service?.state.bindings ?? []).filter(binding => !binding.endedAt)
      if (!active.length) continue
      const cwds = new Set()
      let usable = true
      for (const binding of active) {
        const cwd = bySession.get(binding.sessionId)?.cwd
        if (!cwd) { usable = false; break }
        cwds.add(resolvePath(cwd))
      }
      if (!usable || cwds.size !== 1) {
        this.logger?.warn?.('session-matrix: group bindings span multiple project directories; projectPath left unset', {
          groupId: group.id, cwdCount: cwds.size,
        })
        continue
      }
      const [projectPath] = cwds
      if (this.groups.some(other => other.id !== group.id && other.projectPath === projectPath)) {
        this.logger?.warn?.('session-matrix: inferred project path is already used by another group', { groupId: group.id, projectPath })
        continue
      }
      group.projectPath = projectPath
      group.updatedAt = groupNow(this.clock)
      service.projectPath = projectPath
      changed = true
    }
    if (changed) await this._saveRegistry()
  }

  _rebuildSessionIndex() {
    this.sessionGroups.clear()
    for (const group of this.groups) {
      const service = this.services.get(group.id)
      for (const binding of service?.state.bindings ?? []) {
        if (binding.endedAt) continue
        if (!this.sessionGroups.has(binding.sessionId)) this.sessionGroups.set(binding.sessionId, group.id)
      }
    }
  }

  async _onBindingChange(groupId, sessionId, binding, active) {
    if (active) {
      const existing = this.sessionGroups.get(sessionId)
      if (existing && existing !== groupId) {
        this.logger?.warn?.('session-matrix: session is active in more than one group', { sessionId, existing, groupId })
      } else {
        this.sessionGroups.set(sessionId, groupId)
      }
    } else if (this.sessionGroups.get(sessionId) === groupId) {
      this.sessionGroups.delete(sessionId)
    }
    await this.onBindingChange?.(sessionId, binding, active)
  }

  async _saveRegistry() {
    await this.store.save(this.registry, GROUPS_KEY)
  }

  _enqueue(work) {
    const run = this.tail.then(work, work)
    this.tail = run.then(() => undefined, () => undefined)
    return run
  }

  _groupById(groupId) {
    const group = this.groups.find(item => item.id === groupId)
    if (!group) throw new MatrixError('group_not_found', 'Group was not found.', { groupId })
    return group
  }

  _defaultGroup() {
    const defaultGroup = this.groups.find(group => group.id === this.registry.defaultGroupId)
    if (defaultGroup) return defaultGroup
    const active = this.groups.find(group => !group.archivedAt)
    if (active) return active
    if (this.groups[0]) return this.groups[0]
    throw new MatrixError('group_not_found', 'No group has been created.')
  }

  _groupForMatrixId(matrixId) {
    for (const group of this.groups) {
      const service = this.services.get(group.id)
      if (service?.state.matrix?.id === matrixId) return group
    }
    return null
  }

  _serviceForGroupId(groupId) {
    const group = this._groupById(groupId)
    const service = this.services.get(group.id)
    if (!service) throw new MatrixError('group_not_found', 'Group does not have a live service.', { groupId })
    return { group, service }
  }

  _groupForCommand(envelope) {
    if (envelope.groupId != null && envelope.groupId !== '') {
      const { group, service } = this._serviceForGroupId(String(envelope.groupId))
      if (envelope.matrixId && service.state.matrix?.id && envelope.matrixId !== service.state.matrix.id) {
        throw new MatrixError('matrix_not_found', 'Matrix does not belong to the selected group.', {
          groupId: group.id, matrixId: envelope.matrixId,
        })
      }
      return { group, service }
    }
    if (envelope.matrixId) {
      const group = this._groupForMatrixId(envelope.matrixId)
      if (!group) throw new MatrixError('matrix_not_found', 'Matrix was not found.')
      return { group, service: this.services.get(group.id) }
    }
    const group = this._defaultGroup()
    return { group, service: this.services.get(group.id) }
  }

  _activeGroupForSession(sessionId) {
    const groupId = this.sessionGroups.get(sessionId)
    if (groupId) {
      const group = this.groups.find(item => item.id === groupId)
      const service = this.services.get(groupId)
      if (group && service?.state.bindings.some(binding => binding.sessionId === sessionId && !binding.endedAt)) {
        return { group, service }
      }
      this.sessionGroups.delete(sessionId)
    }
    for (const group of this.groups) {
      const service = this.services.get(group.id)
      const found = service?._bindingForSession(sessionId)
      if (found) {
        this.sessionGroups.set(sessionId, group.id)
        return { group, service }
      }
    }
    return null
  }

  _serviceForEvent(sessionId) {
    const active = this._activeGroupForSession(sessionId)
    if (active) return active
    for (const group of this.groups) {
      const service = this.services.get(group.id)
      const hasMessage = Object.values(service?.state.messages ?? {}).some(message =>
        message.targetSessionId === sessionId && ACTIVE_EVENT_MESSAGE_STATUSES.has(message.status))
      if (hasMessage) return { group, service }
    }
    return null
  }

  _groupSummary(group) {
    const service = this.services.get(group.id)
    const state = service?.state
    const tasks = state?.tasks ?? []
    const messages = Object.values(state?.messages ?? {})
    const bindings = (state?.bindings ?? []).filter(binding => !binding.endedAt)
    const board = service?.boardSummary?.() ?? null
    const activity = [
      ...tasks.map(task => task.updatedAt),
      ...messages.map(message => message.createdAt),
    ].filter(Boolean).sort()
    return {
      id: group.id,
      name: group.name,
      projectPath: group.projectPath ?? null,
      archivedAt: group.archivedAt ?? null,
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
      matrixId: state?.matrix?.id ?? null,
      revision: state?.matrix?.revision ?? 0,
      controlMode: state?.matrix?.controlMode ?? null,
      seatCount: state?.seats?.length ?? 0,
      boundSeatCount: bindings.length,
      taskCount: tasks.length,
      openTaskCount: tasks.filter(task => task.status === 'open' && task.acceptance !== 'accepted').length,
      pendingReviewCount: tasks.filter(task => task.status === 'review' && task.acceptance !== 'accepted').length,
      unfinishedTaskCount: board?.unfinished ?? tasks.filter(task => !['done', 'cancelled', 'superseded'].includes(task.status) && task.acceptance !== 'accepted').length,
      activeWorkTaskCount: board?.activeWork ?? 0,
      staleTaskCount: board?.stale ?? 0,
      supersededTaskCount: board?.superseded ?? tasks.filter(task => task.status === 'superseded').length,
      queuedMessageCount: messages.filter(message => message.status === 'queued').length,
      activeAutoCount: messages.filter(message => message.origin === 'agent' && ACTIVE_AUTO_STATUSES.has(message.status)).length,
      lastActivityAt: activity.at(-1) ?? null,
    }
  }

  _listGroupSummaries() {
    return this.groups.map(group => this._groupSummary(group))
  }

  _targetGroup(groupId) {
    if (groupId != null && groupId !== '') return this._groupById(String(groupId))
    return this._defaultGroup()
  }

  async bootstrap(extra = {}) {
    const { groupId, compact = false, ...rest } = extra
    const group = this._targetGroup(groupId)
    const service = this.services.get(group.id)
    if (!service) throw new MatrixError('group_not_found', 'Group does not have a live service.', { groupId: group.id })
    const snapshot = await service.bootstrap({ ...rest, protocolVersion: 1 })
    snapshot.groupId = group.id
    snapshot.group = this._groupSummary(group)
    snapshot.groups = this._listGroupSummaries()
    snapshot.scanEnvironment = this._scanEnvironment()
    if (group.projectPath && Array.isArray(snapshot.sessions)) {
      const projectPath = resolvePath(group.projectPath)
      snapshot.sessions = snapshot.sessions.filter(session => session.cwd && resolvePath(session.cwd) === projectPath)
    }
    if (compact) {
      snapshot.messages = (snapshot.messages ?? []).map(compactSnapshotMessage)
      snapshot.chains = (snapshot.chains ?? []).map(compactSnapshotChain)
      snapshot.tasks = (snapshot.tasks ?? []).map(compactSnapshotTask)
    }
    return snapshot
  }

  messageDetail(messageId, groupId) {
    let groups = this.groups
    if (groupId) groups = [this._groupById(groupId)]
    for (const group of groups) {
      const service = this.services.get(group.id)
      const message = service?.state.messages?.[messageId]
      if (!message) continue
      return {
        ...structuredClone(message),
        evidenceTotal: Array.isArray(message.evidence) ? message.evidence.length : 0,
      }
    }
    return null
  }

  snapshot(groupId) {
    const group = this._targetGroup(groupId)
    const service = this.services.get(group.id)
    return {
      ...(service?.snapshot() ?? {}),
      groupId: group.id,
      group: this._groupSummary(group),
      groups: this._listGroupSummaries(),
      scanEnvironment: this._scanEnvironment(),
    }
  }

  /**
   * Session-scoped read-only entry for the conversation View. The current
   * Session's DSH Workspace decides the project; a group is considered bound to
   * that workspace only when its canonical projectPath equals the workspace
   * path. No group selector and no cross-group task query exist here.
   */
  async sessionTaskView(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new MatrixError('invalid_request', 'sessionId is required.')
    }
    const workspace = typeof this.bridge?.describeSessionWorkspace === 'function'
      ? await this.bridge.describeSessionWorkspace(sessionId)
      : null
    const empty = {
      protocolVersion: 1,
      sessionId,
      state: 'no_workspace',
      workspace: null,
      group: null,
      matrix: null,
      seats: [],
      viewer: null,
      board: null,
      tasks: [],
    }
    if (!workspace?.path) return empty

    let projectPath
    try {
      projectPath = resolvePath(workspace.path)
    } catch {
      return empty
    }
    const candidates = this.groups.filter(group => {
      if (!group.projectPath || group.archivedAt) return false
      try {
        return resolvePath(group.projectPath) === projectPath
      } catch {
        return false
      }
    })
    const group = candidates[0]
      ?? this.groups.find(item => !!item.archivedAt && !!item.projectPath && resolvePath(item.projectPath) === projectPath)
      ?? null
    if (!group) {
      return { ...empty, state: 'no_group', workspace }
    }
    if (group.archivedAt) {
      return {
        ...empty,
        state: 'archived',
        workspace,
        group: this._groupSummary(group),
      }
    }
    const service = this.services.get(group.id)
    if (!service) {
      return { ...empty, state: 'no_group', workspace }
    }
    return {
      protocolVersion: 1,
      sessionId,
      state: 'ready',
      workspace,
      group: this._groupSummary(group),
      ...service.sessionTaskEntry(sessionId),
    }
  }

  _scanEnvironment() {
    return {
      autoClaimDisabledByEnv: process.env.SESSION_MATRIX_AUTO_CLAIM === '0',
      autoReviewDisabledByEnv: process.env.SESSION_MATRIX_AUTO_REVIEW === '0',
    }
  }

  getOperation(operationId) {
    const admin = this.registry.operations[operationId]
    if (admin) return admin
    for (const service of this.services.values()) {
      const found = service.getOperation(operationId)
      if (found) return found
    }
    return null
  }

  currentRevision(groupId) {
    try {
      const group = this._targetGroup(groupId)
      return this.services.get(group.id)?.state.matrix?.revision ?? 0
    } catch {
      return 0
    }
  }

  revisionFor(envelope) {
    if (!envelope) return this.currentRevision()
    try {
      const { service } = this._groupForCommand(envelope)
      return service?.state.matrix?.revision ?? 0
    } catch {
      return 0
    }
  }

  async executeOwner(envelope) {
    if (!envelope || typeof envelope !== 'object') throw new MatrixError('invalid_request', 'Expected a command envelope.')
    if (envelope.protocol != null && envelope.protocol !== 1) throw new MatrixError('protocol_version_unsupported', 'Unsupported Matrix protocol version.')
    if (typeof envelope.operationId !== 'string' || !envelope.operationId) throw new MatrixError('invalid_request', 'operationId is required.')
    const command = String(envelope.command ?? '')
    if (command.startsWith('group.')) return this._executeGroupAdmin(envelope)
    return this._enqueue(async () => {
      const { group, service } = this._groupForCommand(envelope)
      if (group.archivedAt) throw new MatrixError('group_archived', 'This group is archived and is read-only.', { groupId: group.id })
      if (command === 'binding.bind' || command === 'binding.rebind') {
        const sessionId = envelope.payload?.sessionId
        if (typeof sessionId === 'string' && sessionId) {
          const owner = this._activeGroupForSession(sessionId)
          if (owner && owner.group.id !== group.id) {
            throw new MatrixError('session_already_bound', 'The session is already active in another group.', {
              sessionId, groupId: owner.group.id,
            })
          }
        }
      }
      return service.executeOwner(envelope)
    })
  }

  async _executeGroupAdmin(envelope) {
    const command = envelope.command
    const payload = envelope.payload ?? {}
    const expected = envelope.expected ?? {}
    const groupId = envelope.groupId ?? payload.groupId ?? null
    const hash = registryHash(groupId, command, payload, expected)
    return this._enqueue(async () => {
      const existing = this.registry.operations[envelope.operationId]
      if (existing) {
        if (existing.hash !== hash) throw new MatrixError('operation_payload_mismatch', 'Operation id was reused with a different payload.')
        if (existing.status === 'done') return { result: existing.result, replayed: true }
        if (existing.status === 'in_progress') throw new MatrixError('operation_in_progress', 'Operation is already in progress.')
        throw operationError(existing)
      }
      const operation = {
        id: envelope.operationId,
        hash,
        status: 'in_progress',
        createdAt: groupNow(this.clock),
      }
      this.registry.operations[operation.id] = operation
      await this._saveRegistry()
      try {
        const result = await this._runGroupCommand(command, payload, expected, envelope)
        operation.status = 'done'
        operation.result = result
        operation.finishedAt = groupNow(this.clock)
        this._trimAdminOperations()
        await this._saveRegistry()
        this.onChange?.(result?.groupId ?? groupId ?? undefined)
        return { result, replayed: false }
      } catch (error) {
        const err = error instanceof MatrixError
          ? error
          : new MatrixError('internal_error', error?.message ?? 'Unexpected error')
        operation.status = 'failed'
        operation.error = { code: err.code, message: err.message, details: err.details }
        operation.finishedAt = groupNow(this.clock)
        this._trimAdminOperations()
        await this._saveRegistry()
        throw err
      }
    })
  }

  _trimAdminOperations() {
    const completed = Object.values(this.registry.operations)
      .filter(operation => operation.status !== 'in_progress')
      .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)))
    for (const operation of completed.slice(0, Math.max(0, completed.length - MAX_ADMIN_OPERATIONS))) {
      delete this.registry.operations[operation.id]
    }
  }

  _auditGroup(kind, actor, data = {}) {
    this.registry.audit.push({ kind, actor, data, at: groupNow(this.clock) })
    if (this.registry.audit.length > 500) this.registry.audit.splice(0, this.registry.audit.length - 500)
  }

  _assertUniqueGroupName(name, exceptId = null) {
    const lowered = name.toLowerCase()
    if (this.groups.some(group => group.id !== exceptId && group.name.toLowerCase() === lowered)) {
      throw new MatrixError('group_name_exists', 'A group with this name already exists.', { name })
    }
  }

  _assertUniqueProjectPath(projectPath, exceptId = null) {
    if (this.groups.some(group => group.id !== exceptId && group.projectPath === projectPath)) {
      throw new MatrixError('group_project_exists', 'This project directory is already assigned to another group.', { projectPath })
    }
  }

  async _canonicalProjectPath(value) {
    const candidate = normalizeProjectPathInput(value)
    let info
    try {
      info = await stat(candidate)
    } catch {
      throw new MatrixError('group_project_missing', 'The project directory was not found.', { projectPath: candidate })
    }
    if (!info.isDirectory()) throw new MatrixError('invalid_request', 'projectPath must point to a directory.', { projectPath: candidate })
    try {
      return await realpath(candidate)
    } catch {
      return candidate
    }
  }

  async _assertBindingsInProject(service, projectPath) {
    const active = (service.state.bindings ?? []).filter(binding => !binding.endedAt)
    if (!active.length) return
    if (!this.bridge?.describeSessions) {
      throw new MatrixError('project_verification_failed', 'Cannot verify bound sessions without the session reader.')
    }
    let sessions
    try {
      sessions = await this.bridge.describeSessions({ fresh: true })
    } catch (error) {
      throw new MatrixError('project_verification_failed', 'Could not inspect bound sessions.', { reason: error?.message ?? String(error) })
    }
    const bySession = new Map((Array.isArray(sessions) ? sessions : []).map(session => [session.sessionId, session]))
    for (const binding of active) {
      const cwd = bySession.get(binding.sessionId)?.cwd
      if (!cwd || resolvePath(cwd) !== resolvePath(projectPath)) {
        throw new MatrixError('session_project_mismatch', 'An active seat is bound to a session outside the new project directory.', {
          projectPath, sessionId: binding.sessionId, sessionCwd: cwd ?? null, seatId: binding.seatId,
        })
      }
    }
  }

  async _runGroupCommand(command, payload, expected, envelope) {
    if (command === 'group.list') {
      return { defaultGroupId: this.registry.defaultGroupId, groups: this._listGroupSummaries() }
    }
    if (command === 'group.create') {
      const name = normalizeGroupName(payload.name)
      const projectPath = await this._canonicalProjectPath(payload.projectPath)
      this._assertUniqueGroupName(name)
      this._assertUniqueProjectPath(projectPath)
      if (this.groups.length >= MAX_GROUPS) {
        throw new MatrixError('group_limit_reached', 'The maximum number of groups has been reached.', { limit: MAX_GROUPS })
      }
      const seatLabels = payload.seatLabels == null ? [] : payload.seatLabels
      if (!Array.isArray(seatLabels)) throw new MatrixError('invalid_request', 'seatLabels must be an array.')
      const primaryLabel = payload.primaryLabel == null ? null : payload.primaryLabel
      const reviewerLabel = payload.reviewerLabel == null ? null : payload.reviewerLabel
      const now = groupNow(this.clock)
      const id = newId('group')
      const group = {
        id,
        name,
        projectPath,
        stateKey: `${GROUP_STATE_PREFIX}${id}`,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      }
      const service = this._serviceForGroup(group)
      this.services.set(id, service)
      try {
        await service.init()
        const initialized = await service.initializeGroup({ name, seatLabels, primaryLabel, reviewerLabel })
        this.groups.push(group)
        this.registry.groups = this.groups
        this._auditGroup('group.created', 'owner', { groupId: id, name, projectPath })
        await this._saveRegistry()
        return {
          groupId: id,
          name,
          projectPath,
          ...initialized,
        }
      } catch (error) {
        this.services.delete(id)
        await service.close().catch(() => {})
        throw error
      }
    }
    const groupId = payload.groupId ?? envelope.groupId
    const group = this._groupById(groupId)
    const service = this.services.get(group.id)
    if (!service) throw new MatrixError('group_not_found', 'Group does not have a live service.', { groupId: group.id })
    if (command === 'group.update') {
      const name = payload.name != null ? normalizeGroupName(payload.name) : group.name
      let projectPath = group.projectPath
      if (payload.projectPath != null) {
        projectPath = await this._canonicalProjectPath(payload.projectPath)
        if (projectPath !== group.projectPath) {
          this._assertUniqueProjectPath(projectPath, group.id)
          await this._assertBindingsInProject(service, projectPath)
        }
      }
      if (name.toLowerCase() !== group.name.toLowerCase()) this._assertUniqueGroupName(name, group.id)
      group.name = name
      group.projectPath = projectPath
      group.updatedAt = groupNow(this.clock)
      service.projectPath = projectPath
      if (service.state.matrix && service.state.matrix.name !== name) await service.renameMatrixForGroup(name)
      this._auditGroup('group.updated', 'owner', { groupId: group.id, name, projectPath })
      await this._saveRegistry()
      return { groupId: group.id, name: group.name, projectPath: group.projectPath }
    }
    if (command === 'group.archive') {
      if (group.archivedAt) return { groupId: group.id, archivedAt: group.archivedAt, alreadyArchived: true }
      const busyMessages = Object.values(service.state.messages).filter(message => BUSY_MESSAGE_STATUSES.has(message.status))
      if (busyMessages.length) {
        throw new MatrixError('group_busy', 'The group still has active or queued messages.', { groupId: group.id, count: busyMessages.length })
      }
      if (this.bridge?.describeSessions) {
        try {
          const sessions = await this.bridge.describeSessions({ fresh: true })
          const running = (service.state.bindings ?? [])
            .filter(binding => !binding.endedAt)
            .filter(binding => sessions.find(session => session.sessionId === binding.sessionId)?.running)
          if (running.length) {
            throw new MatrixError('group_busy', 'A bound session in this group is still running.', { groupId: group.id, sessionIds: running.map(binding => binding.sessionId) })
          }
        } catch (error) {
          if (error instanceof MatrixError) throw error
          throw new MatrixError('group_busy', 'Could not verify that the group is idle.', { reason: error?.message ?? String(error) })
        }
      }
      group.archivedAt = groupNow(this.clock)
      group.updatedAt = group.archivedAt
      this._auditGroup('group.archived', 'owner', { groupId: group.id })
      await this._saveRegistry()
      return { groupId: group.id, archivedAt: group.archivedAt, alreadyArchived: false }
    }
    if (command === 'group.restore') {
      if (!group.archivedAt) return { groupId: group.id, archivedAt: null, alreadyActive: true }
      group.archivedAt = null
      group.updatedAt = groupNow(this.clock)
      this._auditGroup('group.restored', 'owner', { groupId: group.id })
      await this._saveRegistry()
      return { groupId: group.id, archivedAt: null, alreadyActive: false }
    }
    throw new MatrixError('unknown_command', `Unknown group command: ${command}`)
  }

  _bindingForSession(sessionId) {
    const active = this._activeGroupForSession(sessionId)
    if (!active) return null
    return active.service._bindingForSession(sessionId)
  }

  _requireSessionGroup(sessionId, { events = false } = {}) {
    const found = events ? this._serviceForEvent(sessionId) : this._activeGroupForSession(sessionId)
    if (!found) throw new MatrixError('target_not_bound', 'This session is not actively bound to a Matrix seat.')
    return found
  }

  currentTurnFor(sessionId) {
    const service = this._activeGroupForSession(sessionId)?.service
    return service?.currentTurnFor(sessionId) ?? null
  }

  async agentState(sessionId) {
    const { group, service } = this._requireSessionGroup(sessionId)
    const state = await service.agentState(sessionId)
    return { ...state, groupId: group.id, groupName: group.name }
  }

  async agentBoard(sessionId, args = {}) {
    const { group, service } = this._requireSessionGroup(sessionId)
    if (group.archivedAt) throw new MatrixError('group_archived', 'This group is archived and is read-only.', { groupId: group.id })
    const board = await service.agentBoard(sessionId, args)
    return { ...board, groupId: group.id, groupName: group.name }
  }

  async executeAgentTool(input) {
    return this._enqueue(async () => {
      const { group, service } = this._requireSessionGroup(input.sessionId)
      if (group.archivedAt) throw new MatrixError('group_archived', 'This group is archived and is read-only.', { groupId: group.id })
      return service.executeAgentTool(input)
    })
  }

  async agentToolDoc(sessionId, args) {
    const { group, service } = this._requireSessionGroup(sessionId)
    if (group.archivedAt) throw new MatrixError('group_archived', 'This group is archived and is read-only.', { groupId: group.id })
    return service.agentToolDoc(sessionId, args)
  }

  async readDoc(docId, revision) {
    for (const service of this.services.values()) {
      try {
        return await service.readDoc(docId, revision)
      } catch (error) {
        if (error?.code !== 'doc_not_found') throw error
      }
    }
    throw new MatrixError('doc_not_found', 'Document was not found.', { docId })
  }

  onSessionEventSync(sessionId, event) {
    const found = this._serviceForEvent(sessionId)
    found?.service.onSessionEventSync(sessionId, event)
  }

  async handleUserMessage(sessionId, dshMessage, seq) {
    const found = this._serviceForEvent(sessionId)
    if (found) await found.service.handleUserMessage(sessionId, dshMessage, seq)
  }

  async handleTurnEnd(sessionId, turn, reason, seq) {
    const found = this._serviceForEvent(sessionId)
    if (found) await found.service.handleTurnEnd(sessionId, turn, reason, seq)
  }

  async handleInboxInserted(sessionId, dshMessage) {
    const found = this._serviceForEvent(sessionId)
    if (found) await found.service.handleInboxInserted(sessionId, dshMessage)
  }

  onInboxClaimedSync(sessionId, dshMessage, turn) {
    const found = this._serviceForEvent(sessionId)
    found?.service.onInboxClaimedSync(sessionId, dshMessage, turn)
  }

  async handleInboxClaimed(sessionId, dshMessage, turn) {
    const found = this._serviceForEvent(sessionId)
    if (found) await found.service.handleInboxClaimed(sessionId, dshMessage, turn)
  }

  onInboxDiscardedSync(sessionId, dshMessage) {
    const found = this._serviceForEvent(sessionId)
    found?.service.onInboxDiscardedSync(sessionId, dshMessage)
  }

  async handleInboxDiscarded(sessionId, dshMessage) {
    const found = this._serviceForEvent(sessionId)
    if (found) await found.service.handleInboxDiscarded(sessionId, dshMessage)
  }

  async sweepTaskTimeouts() {
    return this._enqueue(async () => {
      const results = []
      for (const group of this.groups) {
        if (group.archivedAt) continue
        const service = this.services.get(group.id)
        if (!service) continue
        try {
          results.push({ groupId: group.id, ...(await service.sweepTaskTimeouts()) })
        } catch (error) {
          this.logger?.warn?.('session-matrix: group timeout scan failed', { groupId: group.id, error })
        }
      }
      return { groups: results }
    })
  }

  async sweepAutoClaims() {
    return this._enqueue(async () => {
      const results = []
      for (const group of this.groups) {
        if (group.archivedAt) continue
        const service = this.services.get(group.id)
        if (!service) continue
        try {
          results.push({ groupId: group.id, ...(await service.sweepAutoClaims()) })
        } catch (error) {
          this.logger?.warn?.('session-matrix: group claim scan failed', { groupId: group.id, error })
        }
      }
      return { groups: results }
    })
  }

  async sweepReviewHandoffs() {
    return this._enqueue(async () => {
      const results = []
      for (const group of this.groups) {
        if (group.archivedAt) continue
        const service = this.services.get(group.id)
        if (!service) continue
        try {
          results.push({ groupId: group.id, ...(await service.sweepReviewHandoffs()) })
        } catch (error) {
          this.logger?.warn?.('session-matrix: group review scan failed', { groupId: group.id, error })
        }
      }
      return { groups: results }
    })
  }

  async close() {
    await this.tail.catch(() => {})
    for (const service of this.services.values()) {
      await service.close().catch(() => {})
    }
    this.services.clear()
    await this.store.close()
  }
}
