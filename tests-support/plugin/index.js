import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { writeFileSync } from 'node:fs'

const PROVIDER = 'matrix-test'
const MODEL = 'scripted'
const SESSIONS = new Map()
const RESOLVE_DELAY_MS = Number(process.env.MATRIX_TEST_RESOLVE_DELAY_MS || 0)
const RESOLVE_SESSION = process.env.MATRIX_TEST_RESOLVE_SESSION || ''
const FOLLOWUP_BLOCK_MS = Number(process.env.MATRIX_TEST_FOLLOWUP_BLOCK_MS || 0)
const FOLLOWUP_SESSION = process.env.MATRIX_TEST_FOLLOWUP_SESSION || ''
const FAULT_MARKER = process.env.MATRIX_TEST_FAULT_MARKER || ''

function textOf(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content.filter(part => part.type === 'text').map(part => part.text).join('')
}

function hasToolResultAfter(messages, index) {
  for (let i = index + 1; i < messages.length; i++) {
    if (messages[i]?.role === 'tool') return true
  }
  return false
}

function hasTool(messages, name) {
  return messages?.tools?.some?.(tool => tool.name === name)
}

class ScriptedAdapter extends LlmAdapter {
  constructor() { super(); this.counter = 0 }

  async resolveModel(provider, model) {
    return { provider, id: model, name: 'Matrix scripted test model' }
  }

  async *stream(options) {
    const messages = Array.isArray(options.messages) ? options.messages : []
    let matrixIndex = -1
    let directiveIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role !== 'user') continue
      const text = textOf(messages[i])
      if (matrixIndex < 0 && text.includes('[Session Matrix')) matrixIndex = i
      if (directiveIndex < 0 && /\[\[(primary_send|doc_read|task_create|task_dispatch|task_reassign|task_split|task_report|member_create) /.test(text)) directiveIndex = i
    }
    let userIndex = Math.max(matrixIndex, directiveIndex)
    if (userIndex < 0) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'user') { userIndex = i; break }
      }
    }
    const userText = userIndex >= 0 ? textOf(messages[userIndex]) : ''
    const matrixPrompt = userText.includes('[Session Matrix')
    if (userIndex < 0) {
      yield* this.text('OK.')
      return
    }
    if (hasToolResultAfter(messages, userIndex)) {
      let lastTool = ''
      for (let i = messages.length - 1; i > userIndex; i--) {
        if (messages[i]?.role === 'tool') { lastTool = textOf(messages[i]); break }
      }
      yield* this.text(`Tool call submitted.${lastTool ? ` Result: ${lastTool.slice(0, 4000)}` : ''}`)
      return
    }
    const primary = /\[\[primary_send ([\s\S]*?)\]\]/.exec(userText)
    if (primary) {
      if (!hasTool(options, 'matrix_send')) {
        yield* this.text('matrix_send is not available in this request.')
        return
      }
      let args
      try { args = JSON.parse(primary[1]) } catch { yield* this.text('Bad primary_send directive.'); return }
      yield* this.toolCall('matrix_send', args)
      return
    }
    const docRead = /\[\[doc_read ([\s\S]*?)\]\]/.exec(userText)
    if (docRead) {
      if (!hasTool(options, 'matrix_doc')) {
        yield* this.text('matrix_doc is not available in this request.')
        return
      }
      let args
      try { args = JSON.parse(docRead[1]) } catch { yield* this.text('Bad doc_read directive.'); return }
      yield* this.toolCall('matrix_doc', { action: 'read', ...args })
      return
    }
    const taskDirective = /\[\[(task_create|task_dispatch|task_reassign|task_split|task_report) ([\s\S]*?)\]\]/.exec(userText)
    if (taskDirective) {
      if (!hasTool(options, 'matrix_task')) {
        yield* this.text('matrix_task is not available in this request.')
        return
      }
      let args
      try { args = JSON.parse(taskDirective[2]) } catch { yield* this.text('Bad task directive.'); return }
      yield* this.toolCall('matrix_task', {
        action: taskDirective[1].slice('task_'.length), ...args,
      })
      return
    }
    const memberCreate = /\[\[member_create ([\s\S]*?)\]\]/.exec(userText)
    if (memberCreate) {
      if (!hasTool(options, 'matrix_member')) {
        yield* this.text('matrix_member is not available in this request.')
        return
      }
      let args
      try { args = JSON.parse(memberCreate[1]) } catch { yield* this.text('Bad member_create directive.'); return }
      yield* this.toolCall('matrix_member', { action: 'create', ...args })
      return
    }
    // Isolated-test reviewer behavior: when Host automatic review flow sends a
    // review handoff, act as a confirming review seat. Production agents make
    // this decision through the normal model/tool loop.
    const autoReview = /\[自动评审\][\s\S]*?任务 ID：(task_[a-z0-9]+)[\s\S]*?任务版本：(\d+)/.exec(userText)
    if (autoReview) {
      if (!hasTool(options, 'matrix_task')) {
        yield* this.text('matrix_task is not available in this request.')
        return
      }
      yield* this.toolCall('matrix_task', {
        action: 'accept', taskId: autoReview[1], taskVersion: Number(autoReview[2]),
      })
      return
    }
    if (userText.includes('SLOW_TEST')) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 4000)
        const abort = () => { clearTimeout(timer); resolve() }
        if (options.signal?.aborted) abort()
        else options.signal?.addEventListener('abort', abort, { once: true })
      })
      if (options.signal?.aborted) return
      yield* this.text('Slow test completed.')
      return
    }
    if (userText.includes('请核对接口回执链') || userText.includes('REPORT_MARKER')) {
      if (!hasTool(options, 'matrix_send')) {
        yield* this.text('matrix_send is not available in this request.')
        return
      }
      yield* this.toolCall('matrix_send', { text: '回执链核对完成，风险摘要已补充。' })
      return
    }
    if (userText.includes('AUTO_REPLY_MARKER')) {
      if (!hasTool(options, 'matrix_send')) {
        yield* this.text('matrix_send is not available in this request.')
        return
      }
      yield* this.toolCall('matrix_send', { text: 'member auto reply' })
      return
    }
    yield* this.text(matrixPrompt ? 'Acknowledged.' : 'OK.')
  }

  async *text(text) {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield* this.usage(text)
    yield { type: 'finish', reason: { kind: 'stop' } }
  }

  async *toolCall(name, args) {
    const id = `call_test_${++this.counter}`
    const serialized = JSON.stringify(args)
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: serialized }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: serialized } }
    yield* this.usage(`${name}:${serialized}`)
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }

  async *usage(text) {
    yield {
      type: 'usage',
      usage: {
        inputTokens: 120 + text.length,
        outputTokens: Math.max(1, Math.ceil(text.length / 4)),
        cacheReadTokens: 64,
      },
    }
  }
}

export const name = 'session-matrix-test-helper'
export const inject = [
  'webServer', 'agents', 'llm', 'sessionController', 'connection', 'connection.authentication',
  'workspaceRegistry', 'agentDefaultModel', 'sessions',
]

const PRINCIPAL_COOKIE = 'matrix-test-principal'

function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return null
}

function workspaceMainDirectory(ctx, workspace) {
  if (typeof workspace?.path === 'string' && workspace.path) return workspace.path
  if (!workspace?.defaultEnvironmentId || !ctx.workspaceRegistry?.environments) return null
  try {
    const environments = ctx.workspaceRegistry.environments
    if (typeof environments.mainDirectory === 'function') {
      return environments.mainDirectory(workspace.defaultEnvironmentId) ?? null
    }
    return environments.get?.(workspace.defaultEnvironmentId)?.resources?.[0]?.path ?? null
  } catch {
    return null
  }
}

function sendJson(response, status, body) {
  if (response.writableEnded) return
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  // Mounted only in the isolated test profile. This is a deterministic test model,
  // not a production provider and not a subagent runtime.
  const registration = ctx.llm.registerAdapter([PROVIDER], new ScriptedAdapter())
  // Isolated-test fault injection for real process-interruption fixtures.
  // These hooks are mounted only by the test-support package, never by the
  // production plugin. They make otherwise millisecond-wide critical sections
  // observable so an external process can be killed at an exact boundary.
  const controller = ctx.sessionController
  const rawResolveAgent = controller.resolveAgent
  const originalResolveAgent = rawResolveAgent.bind(controller)
  controller.resolveAgent = async (...args) => {
    const [sessionId] = args
    if (RESOLVE_SESSION && sessionId === RESOLVE_SESSION && RESOLVE_DELAY_MS > 0) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, RESOLVE_DELAY_MS))
    }
    const result = await originalResolveAgent(...args)
    if (FOLLOWUP_SESSION && sessionId === FOLLOWUP_SESSION && FOLLOWUP_BLOCK_MS > 0 && result?.agent) {
      const originalAgent = result.agent
      const wrappedAgent = new Proxy(originalAgent, {
        get(target, property, receiver) {
          if (property === 'followup') {
            return message => {
              const outcome = target.followup(message)
              if (FAULT_MARKER) {
                try {
                  writeFileSync(FAULT_MARKER, JSON.stringify({ sessionId, at: Date.now(), messageId: message?.id ?? null }))
                } catch {}
              }
              const deadline = Date.now() + FOLLOWUP_BLOCK_MS
              while (Date.now() < deadline) { /* deliberate event-loop block before Matrix records acceptance */ }
              return outcome
            }
          }
          return Reflect.get(target, property, receiver)
        },
      })
      return { ...result, agent: wrappedAgent }
    }
    return result
  }
  // Test-only credential provider. It issues real distinct non-owner DSH
  // Peers so the Matrix owner-only gate is exercised with a live principal,
  // not merely an anonymous request. Production profiles never mount this.
  const viewerPeers = new Map()
  const authRegistration = ctx.connection.authentication.register({
    authenticate(request) {
      const token = cookieValue(request.headers?.cookie, PRINCIPAL_COOKIE)
      return token ? viewerPeers.get(token) : undefined
    },
  })

  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: '/matrix-test/api/v1',
    handler: async (request, response, peer) => {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(response, 403, { ok: false, error: 'owner_required' })
        return
      }
      const url = new URL(request.url ?? '/', 'http://test.invalid')
      const path = url.pathname.slice('/matrix-test/api/v1'.length)
      try {
        if (request.method === 'POST' && path === '/principals') {
          const body = await readJson(request)
          const subjectId = typeof body.subjectId === 'string' && body.subjectId ? body.subjectId : 'matrix-test-viewer'
          const peer = ctx.connection.createPeer({
            principal: {
              kind: 'share-viewer',
              shareId: typeof body.shareId === 'string' && body.shareId ? body.shareId : 'matrix-test-share',
              actor: { providerId: 'matrix-test', tenantId: 'matrix-test', subjectId },
            },
            interactions: 'none',
          })
          const token = crypto.randomUUID()
          viewerPeers.set(token, peer)
          response.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'set-cookie': `${PRINCIPAL_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax`,
          })
          response.end(JSON.stringify({ ok: true, principal: peer.principal, peerId: peer.id ?? null }))
          return
        }
        if (request.method === 'POST' && path === '/sessions') {
          const body = await readJson(request)
          const sessionId = typeof body.sessionId === 'string' && body.sessionId
            ? body.sessionId
            : `matrix-test-${crypto.randomUUID()}`
          if (typeof body.workspaceId === 'string' && body.workspaceId) {
            try {
              const created = await ctx.sessionController.create({ workspaceId: body.workspaceId })
              if (typeof body.title === 'string' && body.title) {
                await ctx.sessionController.rename({ sessionId: created.sessionId, title: body.title })
              }
              sendJson(response, 200, { ok: true, sessionId: created.sessionId, workspaceId: body.workspaceId })
            } catch (error) {
              sendJson(response, 500, { ok: false, error: error?.message ?? String(error) })
            }
            return
          }
          if (SESSIONS.has(sessionId)) {
            sendJson(response, 200, { ok: true, sessionId, reused: true })
            return
          }
          const existing = ctx.agents.get(sessionId)
          if (existing) {
            SESSIONS.set(sessionId, { handle: null })
            sendJson(response, 200, { ok: true, sessionId, reused: true })
            return
          }
          const handle = await ctx.agents.create({
            sessionId,
            agentOptions: { provider: PROVIDER, model: MODEL },
            meta: { cwd: typeof body.cwd === 'string' && body.cwd ? body.cwd : (process.env.MATRIX_TEST_CWD ?? process.cwd()) },
          })
          try { handle.agent.model.select({ provider: PROVIDER, model: MODEL }) } catch {}
          SESSIONS.set(sessionId, { handle })
          sendJson(response, 200, { ok: true, sessionId })
          return
        }
        if (request.method === 'POST' && path === '/default-model') {
          const body = await readJson(request)
          await ctx.agentDefaultModel.saveSelection({
            provider: typeof body.provider === 'string' && body.provider ? body.provider : PROVIDER,
            model: typeof body.model === 'string' && body.model ? body.model : MODEL,
          })
          sendJson(response, 200, { ok: true, selection: ctx.agentDefaultModel.currentSelection() })
          return
        }
        if (request.method === 'GET' && path === '/workspaces') {
          sendJson(response, 200, {
            ok: true,
            workspaces: ctx.workspaceRegistry.list().map(workspace => ({
              id: workspace.id, path: workspaceMainDirectory(ctx, workspace), title: workspace.title,
              sessionIds: workspace.sessionIds,
            })),
          })
          return
        }
        if (request.method === 'POST' && path === '/workspaces') {
          const body = await readJson(request)
          const workspacePath = typeof body.path === 'string' && body.path
            ? body.path
            : (process.env.MATRIX_TEST_CWD ?? process.cwd())
          let workspace = await ctx.workspaceRegistry.resolveByPath(workspacePath)
          if (!workspace) workspace = await ctx.workspaceRegistry.create(workspacePath, body.title ?? 'Matrix Test Project')
          sendJson(response, 200, {
            ok: true,
            workspace: {
              id: workspace.id, path: workspaceMainDirectory(ctx, workspace), title: workspace.title,
              sessionIds: workspace.sessionIds,
            },
          })
          return
        }
        if (request.method === 'POST' && /^\/sessions\/[^/]+\/prompt$/.test(path)) {
          const sessionId = decodeURIComponent(path.split('/')[2])
          const body = await readJson(request)
          const text = typeof body.text === 'string' ? body.text : ''
          if (!text) {
            sendJson(response, 400, { ok: false, error: 'text_required' })
            return
          }
          const result = await ctx.sessionController.prompt({
            requestId: crypto.randomUUID(),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text }],
          }, AbortSignal.timeout(30000))
          sendJson(response, 200, { ok: true, sessionId, result })
          return
        }
        if (request.method === 'GET' && /^\/sessions\/[^/]+\/events$/.test(path)) {
          const sessionId = decodeURIComponent(path.split('/')[2])
          const page = await ctx.sessionController.events({ address: { kind: 'session', sessionId }, maxMessages: 100 }, AbortSignal.timeout(10000))
          const state = await ctx.sessionController.state({ sessionId }, AbortSignal.timeout(10000)).catch(error => ({ error: error.message }))
          const header = ctx.sessions.get(sessionId)?.header ?? null
          sendJson(response, 200, { ok: true, sessionId, events: page.records, state, header })
          return
        }
        if (request.method === 'GET' && path === '/sessions') {
          const page = await ctx.sessionController.list({}, AbortSignal.timeout(10000))
          sendJson(response, 200, { ok: true, sessions: page.items ?? [] })
          return
        }
        if (request.method === 'GET' && /^\/sessions\/[^/]+\/tools$/.test(path)) {
          const sessionId = decodeURIComponent(path.split('/')[2])
          const agent = ctx.agents.get(sessionId)
          if (!agent) {
            sendJson(response, 404, { ok: false, error: 'session_not_live' })
            return
          }
          let names = []
          try {
            names = agent.ctx.tools.getAll(agent).map(tool => tool.name)
          } catch (error) {
            sendJson(response, 500, { ok: false, error: error?.message ?? String(error) })
            return
          }
          sendJson(response, 200, { ok: true, sessionId, tools: names.sort() })
          return
        }
        sendJson(response, 404, { ok: false, error: 'not_found' })
      } catch (error) {
        logger?.warn?.('session-matrix-test-helper: route error', error)
        sendJson(response, 500, { ok: false, error: error?.message ?? String(error) })
      }
    },
  })

  ctx.effect(() => () => {
    try { controller.resolveAgent = rawResolveAgent } catch {}
    try { dispose() } catch {}
    try { registration.dispose?.() } catch {}
    try { void authRegistration?.() } catch {}
    for (const peer of viewerPeers.values()) {
      try { peer.dispose?.() } catch {}
    }
    viewerPeers.clear()
    for (const { handle } of SESSIONS.values()) {
      try { void handle?.dispose?.() } catch {}
    }
    SESSIONS.clear()
  }, 'session-matrix-test-helper: resources')
}
