import { MatrixError, messageText } from './util.js'

const SESSION_READ_TIMEOUT_MS = 15000
const HISTORY_PAGE_SIZE = 100
const MAX_HISTORY_PAGES = 500
const SESSION_LIST_TTL_MS = 1500
const PANE_SNAPSHOT_TTL_MS = 2000
const PANE_READ_TIMEOUT_MS = 8000
const TIMELINE_MAX_TREES = 100
const TIMELINE_MAX_TASKS = 1000

function timeoutSignal(ms = SESSION_READ_TIMEOUT_MS) {
  return AbortSignal.timeout(ms)
}

/**
 * Narrow Host-side integration with DSH. Session creation is limited to the
 * explicit, validated member-provisioning path; no method creates a child
 * Agent, forks a Session, or changes a default model.
 */
export class DshBridge {
  constructor(ctx, logger) {
    this.ctx = ctx
    this.logger = logger
    this.sessionListCache = null
    this.sessionListInFlight = null
    this.sessionListVersion = 0
    this.paneCache = new Map()
    this.paneInFlight = new Map()
  }

  sessionController() {
    const service = this.ctx.get('sessionController')
    if (!service) throw new MatrixError('session_service_unavailable', 'DSH session controller is not available.')
    return service
  }

  async sessionList({ fresh = false, timeoutMs = SESSION_READ_TIMEOUT_MS } = {}) {
    if (!fresh) {
      if (this.sessionListCache && Date.now() - this.sessionListCache.at < SESSION_LIST_TTL_MS) {
        return this.sessionListCache.items
      }
      if (this.sessionListInFlight) return this.sessionListInFlight
    }
    const version = this.sessionListVersion
    const request = (async () => {
      try {
        const controller = this.sessionController()
        const result = await controller.list({}, timeoutSignal(timeoutMs))
        const items = Array.isArray(result?.items) ? result.items : []
        if (version === this.sessionListVersion) this.sessionListCache = { at: Date.now(), items }
        return items
      } catch (error) {
        if (this.sessionListCache) {
          this.logger?.warn?.('session-matrix: session list failed; using cached rows', error)
          return this.sessionListCache.items
        }
        throw error
      }
    })()
    if (fresh) return request
    const tracked = request.finally(() => {
      if (this.sessionListInFlight === tracked) this.sessionListInFlight = null
    })
    this.sessionListInFlight = tracked
    return tracked
  }

  invalidateSessionList() {
    this.sessionListVersion += 1
    this.sessionListCache = null
    this.sessionListInFlight = null
  }

  /**
   * Read one Session's Timeline projection without activating or resuming the
   * Session. The projection is registered by the optional DSH Timeline plugin;
   * when that plugin is disabled the value is absent and this returns a typed
   * unavailable result instead of failing the Matrix request. Only the tree
   * and task identity/title/status fields Matrix mirrors are extracted; reports,
   * discussions and task details never leave DSH through this method.
   */
  async readTimelineSession(sessionId, { treeIds = null, timeoutMs = SESSION_READ_TIMEOUT_MS } = {}) {
    const controller = this.ctx.get('sessionController')
    if (!controller || typeof controller.projections !== 'function') {
      return { ok: false, reason: 'timeline_unavailable' }
    }
    let result
    try {
      result = await controller.projections({ sessionId }, timeoutSignal(timeoutMs))
    } catch (error) {
      return {
        ok: false,
        reason: 'read_failed',
        error: String(error?.message ?? error).slice(0, 200),
      }
    }
    if (!result) return { ok: false, reason: 'session_not_found' }
    if (result.kind !== 'sequenced') return { ok: false, reason: 'projection_migration_required' }
    const timeline = result.values?.timeline
    if (!timeline || typeof timeline !== 'object' || !Array.isArray(timeline.trees)) {
      return { ok: false, reason: 'timeline_unavailable' }
    }
    const wanted = Array.isArray(treeIds) && treeIds.length > 0 ? new Set(treeIds) : null
    const trees = []
    let truncated = false
    for (const tree of timeline.trees) {
      if (!tree || typeof tree !== 'object' || typeof tree.id !== 'string') continue
      if (wanted && !wanted.has(tree.id)) continue
      if (trees.length >= TIMELINE_MAX_TREES) {
        truncated = true
        break
      }
      const tasks = []
      for (const task of Array.isArray(tree.tasks) ? tree.tasks : []) {
        if (!task || typeof task !== 'object' || typeof task.id !== 'string') continue
        if (tasks.length >= TIMELINE_MAX_TASKS) {
          truncated = true
          break
        }
        tasks.push({
          id: task.id,
          title: typeof task.title === 'string' ? task.title : '',
          status: typeof task.status === 'string' ? task.status : null,
          parent: typeof task.parent === 'string' ? task.parent : null,
          priority: typeof task.priority === 'string' ? task.priority : null,
        })
      }
      trees.push({
        id: tree.id,
        title: typeof tree.title === 'string' ? tree.title : '',
        tasks,
      })
    }
    return {
      ok: true,
      asOfSeq: Number.isInteger(result.asOfSeq) ? result.asOfSeq : null,
      trees,
      truncated,
    }
  }

  async describeSessions({ fresh = false, timeoutMs } = {}) {
    try {
      const items = await this.sessionList({ fresh, timeoutMs })
      return items.map(item => {
        const usage = item.projections?.values?.tokenUsage
        const tokenUsage = usage ? {
          uncachedInputTokens: Number(usage.uncachedInputTokens) || 0,
          cacheReadTokens: Number(usage.cacheReadTokens) || 0,
          cacheWriteTokens: Number(usage.cacheWriteTokens) || 0,
          outputTokens: Number(usage.outputTokens) || 0,
        } : null
        return {
          sessionId: item.sessionId,
          running: !!item.running,
          agentAvailable: !!item.agentAvailable,
          blank: !!item.blank,
          parentSessionId: item.parentSessionId ?? null,
          origin: item.origin ?? null,
          cwd: item.cwd ?? null,
          formatStatus: item.formatStatus ?? null,
          tokenUsage,
        }
      })
    } catch (error) {
      this.logger?.warn?.('session-matrix: session list failed', error)
      throw error
    }
  }

  async describeSessionEligibility(sessionId, { fresh = true } = {}) {
    const items = await this.sessionList({ fresh })
    const item = items.find(entry => entry.sessionId === sessionId)
    if (!item) return { eligible: false, reason: 'Session does not exist or is not visible.' }
    if (item.parentSessionId || item.origin) {
      return { eligible: false, reason: 'Only an existing ordinary top-level session can be bound.' }
    }
    return { eligible: true, session: { sessionId: item.sessionId, running: !!item.running, cwd: item.cwd ?? null } }
  }

  /**
   * Resolve the DSH Workspace that accounts for a Session. The Workspace
   * registry is the authority here: a Session with only a matching cwd but no
   * membership must stay "not in a workspace", so this never falls back to the
   * Session cwd or a directory guess.
   */
  async describeSessionWorkspace(sessionId) {
    const registry = this.ctx.get('workspaceRegistry')
    if (!registry || typeof registry.list !== 'function') return null
    for (const workspace of registry.list()) {
      if (!workspace || !Array.isArray(workspace.sessionIds)) continue
      if (!workspace.sessionIds.includes(sessionId)) continue
      return {
        id: workspace.id,
        title: workspace.title ?? null,
        path: this.workspaceMainDirectory(workspace, registry),
      }
    }
    return null
  }

  /**
   * DSH 0.3 stored a workspace's directory directly. DSH 0.4 moved it to the
   * default environment, so resolve both shapes without guessing from a
   * session's cwd.
   */
  workspaceMainDirectory(workspace, registry = this.ctx.get('workspaceRegistry')) {
    if (typeof workspace?.path === 'string' && workspace.path) return workspace.path
    if (!workspace?.defaultEnvironmentId || !registry?.environments) return null
    try {
      if (typeof registry.environments.mainDirectory === 'function') {
        const path = registry.environments.mainDirectory(workspace.defaultEnvironmentId)
        return typeof path === 'string' && path ? path : null
      }
      const environment = registry.environments.get?.(workspace.defaultEnvironmentId)
      const path = environment?.resources?.[0]?.path
      return typeof path === 'string' && path ? path : null
    } catch {
      return null
    }
  }

  async listAgentPresets() {
    const service = this.ctx.get('agentPresets')
    if (!service) return { available: false, defaultAgentPreset: null, presets: [] }
    try {
      const roster = await service.remoteExportList?.()
        ?? await service.list?.()
      const presets = Array.isArray(roster?.presets) ? roster.presets : (Array.isArray(roster) ? roster : [])
      return {
        available: true,
        defaultAgentPreset: presets.find(item => item?.isDefault)?.id ?? null,
        presets: presets.map(item => ({
          id: item.id,
          name: item.name ?? null,
          description: item.description ?? null,
          isDefault: !!item.isDefault,
          broken: item.broken ?? null,
        })),
      }
    } catch (error) {
      this.logger?.warn?.('session-matrix: agent preset list failed', error)
      return { available: false, defaultAgentPreset: null, presets: [], error: error?.message ?? String(error) }
    }
  }

  async resolveAgentPreset(agentPreset) {
    const service = this.ctx.get('agentPresets')
    if (!service) {
      throw new MatrixError('agent_presets_unavailable', 'DSH agent preset service is not available.')
    }
    try {
      const preset = await service.resolve(agentPreset)
      if (preset?.broken) {
        throw new MatrixError('agent_preset_broken', `Agent preset "${agentPreset}" failed to activate.`, {
          agentPreset,
          broken: preset.broken,
        })
      }
      return preset
    } catch (error) {
      if (error instanceof MatrixError) throw error
      throw new MatrixError('agent_preset_not_found', `Agent preset "${agentPreset}" was not found.`, {
        agentPreset,
      })
    }
  }

  async injectPersona(sessionId, { label, persona }) {
    // DSH 0.3.0-rc.2 only accepts a developer/message inside an open
    // turn/step. Member sessions are idle when they are created (and usually
    // idle when the owner edits a persona), so appending a synthetic
    // developer/message at the session head corrupts the log on the next
    // load. Persist the persona on the Matrix seat instead; MatrixService
    // includes it in the envelope of every message delivered to that seat.
    // Keep this method as a compatibility seam for callers that report
    // persona application.
    this.logger?.debug?.('session-matrix: persona is delivered with message envelopes', {
      sessionId,
      label,
      personaChars: persona?.length ?? 0,
    })
    return { messageId: null, seq: null, delivery: 'message-envelope' }
  }

  async archiveSession(sessionId) {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry?.archiveSession) await registry.archiveSession(sessionId)
    this.invalidateSessionList()
  }

  /**
   * Create one ordinary top-level session for the current group project.
   * When the project is a DSH Workspace, the session is attached to it; a
   * plain directory falls back to the cwd placement supported by DSH.
   */
  async createProjectSession({ projectPath, agentPreset, title, label, persona }) {
    const controller = this.sessionController()
    if (agentPreset) await this.resolveAgentPreset(agentPreset)
    let workspaceId = null
    const workspaces = this.ctx.get('workspaceRegistry')
    if (workspaces?.resolveByPath) {
      try {
        const workspace = await workspaces.resolveByPath(projectPath)
        workspaceId = workspace?.id ?? null
      } catch (error) {
        this.logger?.warn?.('session-matrix: workspace lookup failed; using project directory', error)
      }
    }
    const request = workspaceId
      ? { workspaceId, ...(agentPreset ? { agentPreset } : {}) }
      : { cwd: projectPath, ...(agentPreset ? { agentPreset } : {}) }
    let created
    try {
      created = await controller.create(request)
    } catch (error) {
      throw new MatrixError('session_create_failed', error?.message ?? 'DSH could not create the member session.')
    }
    this.invalidateSessionList()
    const sessionId = created?.sessionId
    if (!sessionId) throw new MatrixError('session_create_failed', 'DSH did not return a session id.')
    let personaRewrite = null
    try {
      if (persona) personaRewrite = await this.injectPersona(sessionId, { label, persona })
      let titleApplied = false
      if (title) {
        try {
          await controller.rename({ sessionId, title })
          titleApplied = true
        } catch (error) {
          this.logger?.warn?.('session-matrix: new member session rename failed', error)
        }
      }
      return {
        sessionId,
        agentPreset: created.agentPreset ?? agentPreset ?? null,
        workspaceId,
        titleApplied,
        personaMessageId: personaRewrite?.messageId ?? null,
        personaSeq: personaRewrite?.seq ?? null,
      }
    } catch (error) {
      try { await this.archiveSession(sessionId) } catch {}
      throw error instanceof MatrixError
        ? error
        : new MatrixError('member_provision_failed', error?.message ?? 'The member session could not be prepared.')
    }
  }

  async promptHuman(sessionId, text, requestId) {
    const controller = this.sessionController()
    try {
      const result = await controller.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, timeoutSignal(30000))
      return result
    } catch (error) {
      throw new MatrixError('delivery_failed', error?.message ?? 'The session rejected the prompt.')
    }
  }

  async resolveAgent(sessionId) {
    const controller = this.sessionController()
    let result
    try {
      result = await controller.resolveAgent(sessionId)
    } catch (error) {
      throw new MatrixError('resume_failed', error?.message ?? 'The session could not be resolved.')
    }
    if (!result?.agent) {
      const code = result?.error?.code ?? 'resume_failed'
      throw new MatrixError(code, result?.error?.message ?? 'The session could not be resolved.')
    }
    return result.agent
  }

  async followupAuto(sessionId, userMessage) {
    const agent = await this.resolveAgent(sessionId)
    try {
      agent.followup(userMessage)
    } catch (error) {
      throw new MatrixError('delivery_failed', error?.message ?? 'The session rejected the automatic message.')
    }
  }

  async cancelSession(sessionId, keepInbox) {
    const agents = this.ctx.get('agents')
    const agent = agents?.get(sessionId)
    if (!agent) throw new MatrixError('session_not_live', 'The session is not live and cannot be cancelled.')
    agent.cancel({ kind: 'user' }, { keepInbox })
    return true
  }

  async readEvents(sessionId, request = {}, timeoutMs = SESSION_READ_TIMEOUT_MS) {
    const controller = this.sessionController()
    const page = await controller.events({
      address: { kind: 'session', sessionId },
      maxMessages: 50,
      ...request,
    }, timeoutSignal(timeoutMs))
    return page
  }

  /**
   * Find a durable Matrix delivery in the complete Session history, not only
   * in the newest page. Matching uses the DSH message id or the delivery id
   * carried by the source. A pagination failure is never reported as absence.
   */
  async findDshMessage(sessionId, dshMessageId, deliveryId) {
    if (!dshMessageId && !deliveryId) return null
    let beforeSeq
    let pages = 0
    let previousEarliest = null
    while (true) {
      pages += 1
      if (pages > MAX_HISTORY_PAGES) {
        throw new MatrixError('history_cursor_stalled', 'Session history exceeded the reconciliation page limit.')
      }
      const request = { maxMessages: HISTORY_PAGE_SIZE }
      if (beforeSeq != null) request.beforeSeq = beforeSeq
      const page = await this.readEvents(sessionId, request)
      const records = page?.records ?? []
      for (const record of records) {
        if (record?.type !== 'event') continue
        const event = record.event
        if (event?.type !== 'user/message') continue
        const source = event.data?.source ?? {}
        if (
          (dshMessageId && event.data?.id === dshMessageId)
          || (deliveryId && (source.deliveryId === deliveryId || source.rpcId === deliveryId))
        ) {
          if (!Number.isInteger(event.seq)) {
            throw new MatrixError('invalid_dsh_evidence', 'The matching session event has no durable sequence number.')
          }
          return { seq: event.seq, event }
        }
      }
      const seqs = records
        .filter(record => record?.type === 'event' && Number.isInteger(record.event?.seq))
        .map(record => record.event.seq)
      if (!page?.hasMore) return null
      if (!seqs.length) {
        throw new MatrixError('history_cursor_stalled', 'Session history reported more records without a usable cursor.')
      }
      const earliest = Math.min(...seqs)
      if (beforeSeq != null && earliest >= beforeSeq) {
        throw new MatrixError('history_cursor_stalled', 'Session history pagination did not move before the previous cursor.')
      }
      if (previousEarliest != null && earliest >= previousEarliest) {
        throw new MatrixError('history_cursor_stalled', 'Session history pagination repeated a cursor.')
      }
      previousEarliest = earliest
      beforeSeq = earliest
    }
  }

  /** Read the live agent inbox without waking or resuming the Session. */
  async queueSnapshot(sessionId) {
    const agents = this.ctx.get('agents')
    const agent = agents?.get?.(sessionId)
    if (!agent) throw new MatrixError('session_not_live', 'The session is not live and its queue cannot be read.')
    const nextTurn = (agent.inbox?.nextTurn ?? []).map(message => message.id)
    const nextStep = (agent.inbox?.nextStep ?? []).map(message => message.id)
    return { nextTurn, nextStep, agentStatus: agent.status ?? null }
  }

  /**
   * Read a bounded prefix of an attachment without loading its whole body.
   * Callers still decide whether the media type is text-like.
   */
  async readAttachmentPrefix(ref, maxBytes, signal) {
    const stream = await this.readFile(ref, signal)
    const chunks = []
    let returnedBytes = 0
    let truncated = false
    for await (const chunk of stream) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (returnedBytes >= maxBytes) {
        truncated = true
        break
      }
      const remaining = maxBytes - returnedBytes
      if (buffer.length > remaining) {
        if (remaining > 0) chunks.push(buffer.subarray(0, remaining))
        returnedBytes += Math.max(0, remaining)
        truncated = true
        break
      }
      chunks.push(buffer)
      returnedBytes += buffer.length
    }
    return { buffer: Buffer.concat(chunks), returnedBytes, truncated }
  }

  async paneSnapshot(seats) {
    if (!Array.isArray(seats)) return []
    const out = await Promise.all(seats.map(async seat => {
      if (!seat.binding) return null
      const sessionId = seat.binding.sessionId
      const pane = await this.sessionPaneSnapshot(sessionId)
      return {
        bindingId: seat.binding.id,
        bindingEpoch: seat.binding.bindingEpoch,
        sessionId,
        ...pane,
      }
    }))
    return out.filter(Boolean)
  }

  async sessionPaneSnapshot(sessionId) {
    const cached = this.paneCache.get(sessionId)
    if (cached && Date.now() - cached.at < PANE_SNAPSHOT_TTL_MS) return cached.value
    const inFlight = this.paneInFlight.get(sessionId)
    if (inFlight) return inFlight
    const request = (async () => {
      let value
      try {
        const page = await this.readEvents(sessionId, { maxMessages: 20 }, PANE_READ_TIMEOUT_MS)
        const records = page?.records ?? []
        value = {
          status: 'snapshot',
          cursor: records.at(-1)?.event?.seq ?? null,
          activities: this.projectActivities(records),
        }
      } catch (error) {
        value = {
          status: 'degraded',
          cursor: null,
          activities: [],
          error: error?.message ?? 'unavailable',
        }
      }
      this.paneCache.set(sessionId, { at: Date.now(), value })
      return value
    })()
    this.paneInFlight.set(sessionId, request)
    request.finally(() => {
      if (this.paneInFlight.get(sessionId) === request) this.paneInFlight.delete(sessionId)
    }).catch(() => {})
    return request
  }

  projectActivities(records) {
    const out = []
    for (const record of records) {
      if (record?.type !== 'event') continue
      const event = record.event
      if (!event) continue
      if (event.type === 'user/message') {
        if (event.data?.source?.kind === 'runtime-context') continue
        out.push({ seq: event.seq, time: event.time, kind: 'user', text: messageText(event.data?.content).slice(0, 600) })
      } else if (event.type === 'assistant/message') {
        out.push({ seq: event.seq, time: event.time, kind: 'assistant', text: messageText(event.data?.message?.content).slice(0, 600) })
      } else if (event.type === 'turn/start') {
        out.push({ seq: event.seq, time: event.time, kind: 'turn-start', turn: event.data?.turn })
      } else if (event.type === 'turn/end') {
        out.push({ seq: event.seq, time: event.time, kind: 'turn-end', turn: event.data?.turn, reason: event.data?.reason?.kind ?? 'unknown' })
      }
    }
    return out.slice(-30)
  }

  async storeFile(data, name) {
    const attachments = this.ctx.get('attachments')
    if (!attachments?.saveFile) throw new MatrixError('attachments_unavailable', 'DSH attachment storage is not available.')
    return attachments.saveFile({ data, name })
  }

  async readFile(ref, signal) {
    const attachments = this.ctx.get('attachments')
    if (!attachments?.readFileStream) throw new MatrixError('attachments_unavailable', 'DSH attachment storage is not available.')
    return attachments.readFileStream(ref, signal)
  }
}
