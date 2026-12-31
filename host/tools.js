import { MatrixError } from './util.js'

function jsonOutput(value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

const STATE_OUTPUT = {
  schema: { type: 'object' },
  render: (_args, value) => jsonOutput(value),
}

const SEND_OUTPUT = {
  schema: { type: 'object' },
  render: (_args, value) => jsonOutput(value),
}

const STATE_TOOL = {
  name: 'matrix_state',
  host: 'independent',
  description: 'Read this session’s current Session Matrix seat, role, persona, active peers and assigned task summary. claimableTasks lists unassigned open tasks with settled dependencies that this seat may claim, filtered by its seat label/role; use matrix_task action=claim with a taskId from this list to claim one. activeAssignment means a non-superseded assignment on a non-terminal task; activeWork is the narrower set that blocks claiming (open/in_progress/blocked, not accepted, not a split parent). Terminal done/cancelled/superseded tasks never show activeWork or activeAssignment. The primary additionally receives the whole current group’s board summary plus unfinished, activeWork, pendingAcceptance and stale task sections; use matrix_board for filtered full results. The designated review seat also sees reviewTasks awaiting decision. The owner manages bindings; the primary may provision a new member session through matrix_member in automatic mode.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: STATE_OUTPUT,
  async execute(_args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    return { ok: true, state: await exec.service.agentState(exec.agent.id) }
  },
}

const BOARD_TOOL = {
  name: 'matrix_board',
  host: 'independent',
  description: 'Read the whole task board of the current Matrix group. Only the primary seat may call this tool; members are denied and only see their own tasks in matrix_state. Supports filters by status, seatId, unassigned and stale. Defaults to unfinished tasks. Results are limited to the current group; no other project group is readable.',
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['open', 'in_progress', 'blocked', 'review', 'done', 'cancelled', 'superseded', 'unfinished', 'all'],
        description: 'Filter by task status. unfinished excludes done/cancelled/superseded and accepted tasks. all includes terminal tasks.',
      },
      seatId: { type: 'string', description: 'Filter to tasks that have ever been assigned to this seat (including superseded assignment history). Does not filter by any other group.' },
      unassigned: { type: 'boolean', description: 'When true, only unfinished tasks with no active assignment.' },
      stale: { type: 'boolean', description: 'When true, only tasks with derived health warnings (no recent progress or possibly covered by a later task).' },
      includeTerminal: { type: 'boolean', description: 'When status is omitted, include terminal tasks. Default false.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Page size for tasks. Default 100.' },
      offset: { type: 'integer', minimum: 0, maximum: 1000000, description: 'Page offset for tasks. Default 0.' },
    },
    additionalProperties: false,
  },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => jsonOutput(value),
  },
  async execute(args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    const board = await exec.service.agentBoard(exec.agent.id, args ?? {})
    return { ok: true, board }
  },
}

const SEND_TOOL = {
  name: 'matrix_send',
  host: 'independent',
  description: 'Send a directed message to another seat in the current Matrix chain. The owner controls automatic mode; a primary may message members, a member may reply only to the primary. This is not a user authorization and cannot change configuration or permissions.',
  parameters: {
    type: 'object',
    properties: {
      targetSeatId: { type: 'string', description: 'Target seat id. Required for a primary seat; members reply to the primary.' },
      text: { type: 'string', description: 'Message text to deliver as a Matrix cross-session message.' },
      replyTo: { type: 'string', description: 'Optional Matrix message id from the current turn to answer.' },
      taskId: { type: 'string', description: 'Optional task id in this matrix.' },
      docRefs: {
        type: 'array',
        items: {
          type: 'object',
          properties: { docId: { type: 'string' }, revision: { type: 'integer' } },
          required: ['docId', 'revision'],
          additionalProperties: false,
        },
        description: 'Optional shared document revisions to reference.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
  output: SEND_OUTPUT,
  async execute(args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    const sessionId = exec.agent.id
    const turn = exec.service.currentTurnFor(sessionId)
    if (turn == null) throw new MatrixError('no_active_chain', 'No current Matrix turn is available.')
    const out = await exec.service.executeAgentTool({
      sessionId,
      callId: exec.rootCallId ?? exec.callId,
      turn,
      name: 'matrix_send',
      args: {
        targetSeatId: args?.targetSeatId,
        text: args?.text,
        replyTo: args?.replyTo,
        taskId: args?.taskId,
        docRefs: args?.docRefs,
      },
    })
    return { ok: true, ...out.result }
  },
}

const DOC_TOOL = {
  name: 'matrix_doc',
  host: 'independent',
  description: 'List or read shared Session Matrix documents. Documents are matrix-scoped, versioned and can be withdrawn by their owner. Withdrawn revisions cannot be read.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'read'], description: 'List active documents or read one revision.' },
      docId: { type: 'string', description: 'Document id for read.' },
      revision: { type: 'integer', description: 'Optional fixed revision number; omitted means the document current revision.' },
      maxBytes: { type: 'integer', description: 'Optional upper bound for a text attachment read. Clamped to the server-configured limit.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => jsonOutput(value),
  },
  async execute(args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    const result = await exec.service.agentToolDoc(exec.agent.id, {
      action: args?.action, docId: args?.docId, revision: args?.revision, maxBytes: args?.maxBytes,
    })
    return { ok: true, ...result }
  },
}

const TASK_TOOL = {
  name: 'matrix_task',
  host: 'independent',
  description: 'Create, dispatch, reassign, claim, accept, split, report or supersede Session Matrix tasks, or link read-only DSH Timeline references. Only the primary may create, dispatch, reassign, split, supersede or setExternalRefs; a member may claim one unassigned open task with settled dependencies in any active bound turn, and may report only an active assignment to its seat. A task may declare requiredRole (matched to a seat label); members may claim only tasks that target them or whose requiredRole matches their seat label, and matrix_state.claimableTasks lists the matching pool. Idle members may also be assigned matching tasks automatically by the Host in auto mode. The designated review seat may accept a task in review after review; that is the only agent-side acceptance. The human owner may also accept or return. A primary may create and dispatch in one call by passing seatId. When seatId is omitted on create, the server tries to infer the unique bound non-primary seat whose label prefixes the title or matches requiredRole; set autoDispatch:false to skip that immediate inference (automatic member claiming still applies in auto mode). The primary can dispatch from a directly prompted turn even without an existing Matrix message chain. A new assignment always returns acceptance to pending. Splitting replaces a top-level task with a parent container and 2-20 independently assigned/accepted subtasks; the parent derives status and acceptance from them and is not directly dispatchable, claimable or reviewable. For split, set autoProvision:true to create or bind one ordinary member for each requiredRole that has no bound seat (up to 8 new members per split, primary and automatic mode only); an existing bound role seat is reused, an existing unbound seat is bound, and subtasks are left for normal role-targeted auto-claim. Subtasks may provide persona and agentPreset for an auto-provisioned member; otherwise a role persona is generated. action=report accepts report text; a member submitting status=review must include it. The report is stored on the task immediately, appears on the task board and in the reviewer handoff, so the primary does not need to relay it. action=supersede requires a reason and records the actor/time plus optional replacedBy task id; superseded tasks are terminal, count as settled for dependencies and auto-claim, and never count as active work. It does not accept work; acceptance remains with the reviewer/owner. externalRefs link a Matrix task to a DSH Timeline task in a session bound to this group; the Host reads the Timeline title/status for display only and never writes to or accepts from Timeline.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'dispatch', 'reassign', 'claim', 'accept', 'split', 'report', 'supersede', 'setExternalRefs'], description: 'Task operation.' },
      title: { type: 'string', description: 'Task title for create.' },
      description: { type: 'string', description: 'Task description for create.' },
      dependencies: { type: 'array', items: { type: 'string' }, description: 'Optional prerequisite task ids.' },
      subtasks: {
        type: 'array',
        minItems: 2,
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Subtask title.' },
            description: { type: 'string', description: 'Optional subtask description.' },
            seatId: { type: 'string', description: 'Optional target seat to dispatch the subtask immediately.' },
            requiredRole: { type: 'string', maxLength: 80, description: 'Optional seat-label role required to claim this subtask.' },
            persona: { type: 'string', maxLength: 8000, description: 'Optional persona for autoProvision when this subtask requires a member that does not exist yet.' },
            agentPreset: { type: 'string', maxLength: 160, description: 'Optional DSH agent preset for an auto-provisioned member.' },
          },
          required: ['title'],
          additionalProperties: false,
        },
        description: 'For split only: 2-20 subtask specs. Each becomes a child task; a spec with seatId is created and dispatched immediately.',
      },
      autoProvision: { type: 'boolean', description: 'For split only: when true, the primary may create/bind members for missing requiredRole seats (automatic mode, up to 8 new members). Subtasks without a role are unchanged.' },
      taskId: { type: 'string', description: 'Task id for dispatch, reassign, claim, accept, report or supersede. Omit on claim to take the oldest claimable task allowed for this seat; accept and supersede require a task id.' },
      requiredRole: { type: 'string', maxLength: 80, description: 'For create: optional seat label/role required to claim the task. Members claiming or auto-claiming must match this role; an explicit seatId still dispatches directly.' },
      externalRefs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            system: { type: 'string', enum: ['dsh-timeline'] },
            sessionId: { type: 'string', description: 'DSH session that owns the Timeline tree; must be bound to a seat in this group.' },
            treeId: { type: 'string', description: 'Timeline task tree id.' },
            taskId: { type: 'string', description: 'Timeline task id inside the tree.' },
          },
          required: ['system', 'sessionId', 'treeId', 'taskId'],
          additionalProperties: false,
        },
        description: 'For create or setExternalRefs: read-only DSH Timeline references. Replaces the task externalRefs list on setExternalRefs (empty array clears). Links are stored in Matrix only; Timeline titles/statuses are read back on demand.',
      },
      status: { type: 'string', enum: ['in_progress', 'blocked', 'review', 'done'], description: 'Reported work state. Members cannot report done.' },
      reason: { type: 'string', description: 'Required reason for action=supersede.' },
      replacedBy: { type: 'string', description: 'Optional replacement task id for action=supersede; must be an existing task in this group and not the same task.' },
      seatId: { type: 'string', description: 'Target seat id for create, dispatch or reassign. When present on create, the task is created and dispatched immediately.' },
      autoDispatch: { type: 'boolean', description: 'For create only: default true. When seatId is omitted, infer the unique bound non-primary seat whose label prefixes the title. Set false to leave the task unassigned.' },
      text: { type: 'string', description: 'Optional message text for create-with-dispatch, dispatch or reassign.' },
      report: { type: 'string', maxLength: 8000, description: 'For report: the member’s own progress or completion report. Required when a member reports status=review; it is written directly to the task board and reviewer handoff.' },
      taskVersion: { type: 'integer', description: 'Optional task version guard for dispatch, reassign or review-seat accept.' },
      docRefs: {
        type: 'array',
        items: {
          type: 'object',
          properties: { docId: { type: 'string' }, revision: { type: 'integer' } },
          required: ['docId', 'revision'],
          additionalProperties: false,
        },
        description: 'Optional shared document revisions to reference in a dispatch message.',
      },
      artifactRefs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            docId: { type: 'string' },
            revision: { type: 'integer' },
            kind: { type: 'string', enum: ['file'], description: 'Use file for a workspace file reference.' },
            path: { type: 'string', description: 'Path relative to the current group project directory (file refs only).' },
          },
          additionalProperties: false,
        },
        description: 'Optional artifact references for report: either {docId, revision} shared-document revisions or {kind:"file", path:"relative/path"} workspace files. Workspace paths must stay inside the current group project directory; the Host records byte length and SHA-256 without copying file contents into the task.',
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => jsonOutput(value),
  },
  async execute(args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    const sessionId = exec.agent.id
    const turn = exec.service.currentTurnFor(sessionId)
    const out = await exec.service.executeAgentTool({
      sessionId,
      callId: exec.rootCallId ?? exec.callId,
      turn: turn ?? -1,
      name: 'matrix_task',
      args: {
        action: args?.action, title: args?.title, description: args?.description, dependencies: args?.dependencies,
        subtasks: args?.subtasks,
        autoProvision: args?.autoProvision,
        taskId: args?.taskId, status: args?.status, artifactRefs: args?.artifactRefs,
        externalRefs: args?.externalRefs,
        seatId: args?.seatId, requiredRole: args?.requiredRole, autoDispatch: args?.autoDispatch, text: args?.text,
        report: args?.report,
        taskVersion: args?.taskVersion, docRefs: args?.docRefs,
        reason: args?.reason, replacedBy: args?.replacedBy,
      },
    })
    return { ok: true, ...out.result }
  },
}

const MEMBER_TOOL = {
  name: 'matrix_member',
  host: 'independent',
  description: 'Provision a new member seat for this Matrix group. In automatic control, the primary seat may create one independent ordinary DSH session in the current group project workspace, bind it as a new seat, and write a persistent role persona as the session’s developer instructions. The primary should write the persona according to the task: responsibility, scope, working style and constraints. Use action=presets to list available DSH agent presets; agentPreset is optional and defaults to the DSH default. This tool does not modify existing seats or sessions, does not dispatch a task, and does not change models or configuration.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['create', 'presets'], description: 'Provision a new member session or list DSH agent presets.' },
      label: { type: 'string', description: 'Unique member seat label/role for create. This becomes the seat label and the new session title.' },
      persona: { type: 'string', description: 'Persistent persona instructions for create. Write the role, responsibilities, working style and task-relevant constraints.' },
      agentPreset: { type: 'string', description: 'Optional DSH agent preset id for create. Omit for the DSH default; use action=presets to inspect available ids.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  output: {
    schema: { type: 'object' },
    render: (_args, value) => jsonOutput(value),
  },
  async execute(args, exec) {
    if (!exec.agent) throw new MatrixError('no_agent', 'This tool needs an agent context.')
    const sessionId = exec.agent.id
    const turn = exec.service.currentTurnFor(sessionId)
    const out = await exec.service.executeAgentTool({
      sessionId,
      callId: exec.rootCallId ?? exec.callId,
      turn: turn ?? -1,
      name: 'matrix_member',
      args: {
        action: args?.action,
        label: args?.label,
        persona: args?.persona,
        agentPreset: args?.agentPreset,
      },
    })
    return { ok: true, ...out.result }
  },
}

/** Installs the small Matrix tool set only on sessions that have an active seat binding. */
export class MatrixToolManager {
  constructor({ ctx, service, bridge, logger }) {
    this.ctx = ctx
    this.service = service
    this.bridge = bridge
    this.logger = logger
    this.installed = new Map()
    this.offCreated = null
    this.offDisposed = null
  }

  async start() {
    this.offCreated = this.ctx.on('agent/created', payload => {
      const agent = payload?.agent
      if (!agent) return
      try { this.installForAgent(agent) } catch (error) { this.logger?.warn?.('session-matrix: tool install on create failed', error) }
    })
    this.offDisposed = this.ctx.on('agent/disposed', payload => {
      const id = payload?.agent?.id
      if (id) this.installed.delete(id)
    })
    for (const agent of this.ctx.get('agents')?.list?.() ?? []) {
      try { this.installForAgent(agent) } catch (error) { this.logger?.warn?.('session-matrix: tool install on startup failed', error) }
    }
  }

  async stop() {
    this.offCreated?.()
    this.offDisposed?.()
    for (const entry of this.installed.values()) this.disposeEntry(entry)
    this.installed.clear()
  }

  disposeEntry(entry) {
    for (const dispose of entry.disposers) {
      try { dispose?.() } catch {}
    }
  }

  async onBindingChange(sessionId, binding, active) {
    if (!active) {
      const entry = this.installed.get(sessionId)
      if (entry) {
        this.disposeEntry(entry)
        this.installed.delete(sessionId)
      }
      return
    }
    const agent = this.ctx.get('agents')?.get?.(sessionId)
    if (agent) this.installForAgent(agent)
  }

  installForAgent(agent) {
    const found = this.service._bindingForSession(agent.id)
    if (!found) return
    if (this.installed.has(agent.id)) return
    const receiverService = this.service
    // The agent's own scoped context owns these registrations. Keep their
    // disposers here as well, because plugin unload does not dispose agent.ctx.
    const define = tool => ({
      ...tool,
      async execute(args, realExec) {
        const proxy = new Proxy(realExec, {
          get(target, prop, receiver) {
            if (prop === 'service') return receiverService
            return Reflect.get(target, prop, receiver)
          },
        })
        return tool.execute(args, proxy)
      },
    })
    const disposers = []
    try {
      if (!agent.ctx?.tools?.register) {
        this.logger?.warn?.('session-matrix: agent context has no tools registry')
        return
      }
      disposers.push(agent.ctx.tools.register(define(STATE_TOOL)))
      disposers.push(agent.ctx.tools.register(define(BOARD_TOOL)))
      disposers.push(agent.ctx.tools.register(define(SEND_TOOL)))
      disposers.push(agent.ctx.tools.register(define(DOC_TOOL)))
      disposers.push(agent.ctx.tools.register(define(TASK_TOOL)))
      disposers.push(agent.ctx.tools.register(define(MEMBER_TOOL)))
      this.installed.set(agent.id, { bindingId: found.binding.id, disposers })
    } catch (error) {
      this.logger?.warn?.('session-matrix: tool installation failed', error)
      for (const dispose of disposers) {
        try { dispose?.() } catch {}
      }
    }
  }
}
