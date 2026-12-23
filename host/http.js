import { WebSocketServer } from 'ws'
import { MatrixError, newId, normalizeText, sha256 } from './util.js'

const BASE = '/session-matrix/api/v1'
const STREAM = '/session-matrix/api/v1/stream'
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

function sendJson(response, status, body) {
  if (response.writableEnded) return
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

function httpStatus(error) {
  const code = error?.code
  if (['invalid_request', 'message_too_long', 'unknown_command', 'protocol_version_unsupported', 'invalid_target', 'external_ref_unsupported'].includes(code)) return 400
  if (['permission_denied', 'human_only_action', 'owner_required', 'not_reviewer'].includes(code)) return 403
  if (['matrix_not_found', 'matrix_missing', 'seat_not_found', 'task_not_found', 'doc_not_found', 'doc_revision_not_found', 'message_not_found', 'chain_not_found', 'upload_not_found'].includes(code)) return 404
  if (code === 'group_not_found') return 404
  if (['rate_limited', 'hop_budget_exhausted', 'message_budget_exhausted', 'wake_budget_exhausted', 'concurrency_limited', 'queue_full'].includes(code)) return 429
  if ([
    'revision_conflict', 'epoch_conflict', 'control_mode_conflict', 'binding_epoch_conflict', 'operation_payload_mismatch',
    'operation_in_progress', 'operation_interrupted', 'task_version_conflict', 'dependency_unmet', 'doc_revision_conflict',
    'seat_held', 'target_busy', 'primary_required', 'manual_control_active', 'chain_tripped', 'delivery_uncertain',
    'seat_already_bound', 'seat_not_bound', 'session_already_bound', 'binding_unchanged', 'message_not_held',
    'confirmation_required', 'confirmation_invalid', 'confirmation_used', 'confirmation_expired',
    'confirmation_superseded', 'confirmation_stale', 'upload_digest_mismatch', 'doc_withdrawn',
    'task_already_assigned', 'task_not_assigned', 'task_not_open', 'task_not_claimable',
    'no_claimable_task', 'member_busy', 'task_not_in_review', 'task_already_accepted', 'task_acceptance_not_pending',
    'task_has_subtasks', 'task_has_parent', 'task_in_review',
    'queue_authorization_invalid', 'queue_not_queued', 'queue_not_head', 'queue_frozen',
    'queue_budget_exhausted',
    'group_name_exists', 'group_project_exists', 'group_project_missing',
    'group_archived', 'group_busy', 'project_verification_failed', 'session_project_mismatch', 'external_ref_conflict',
    'group_limit_reached',
  ].includes(code)) return 409
  if (['upgrade_already_running', 'upgrade_not_available', 'upgrade_target_invalid', 'upgrade_integrity_failed'].includes(code)) return 409
  if (code === 'upgrade_unavailable') return 503
  if (code === 'upgrade_failed') return 502
  if (['matrix_exists', 'session_ineligible', 'session_not_live'].includes(code)) return 409
  if (code === 'attachment_not_text') return 415
  if (code === 'reconcile_failed') return 502
  if (code === 'dispatch_persist_failed' || code === 'acceptance_persist_failed') return 503
  return 500
}

function errorBody(error) {
  const err = error instanceof MatrixError ? error : new MatrixError('internal_error', error?.message ?? 'Unexpected error')
  return {
    ok: false,
    error: {
      code: err.code,
      message: err.message,
      retryable: false,
      details: err.details ?? null,
    },
  }
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    request.on('data', chunk => {
      bytes += chunk.length
      if (bytes > limit) {
        reject(new MatrixError('payload_too_large', `Request body exceeds ${limit} bytes.`))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function contentDisposition(name) {
  const safe = String(name ?? 'attachment').replaceAll(/[\r\n"\\]/g, '_')
  return `attachment; filename*=UTF-8''${encodeURIComponent(safe)}`
}

export class MatrixHttp {
  constructor({ webServer, service, bridge, logger, upgrader = null }) {
    this.webServer = webServer
    this.service = service
    this.bridge = bridge
    this.logger = logger
    this.upgrader = upgrader
    this.clients = new Set()
    this.ws = new WebSocketServer({ noServer: true })
    this.broadcastTimer = null
    this.pendingGroups = new Set()
    this.disposed = false
    this.disposers = []
  }

  install() {
    const httpDispose = this.webServer.register({
      kind: 'prefix',
      path: BASE,
      handler: (request, response, peer) => {
        void this.handleHttp(request, response, peer).catch(error => {
          this.logger?.warn?.('session-matrix: HTTP route failure', error)
          if (!response.headersSent) sendJson(response, httpStatus(error), errorBody(error))
          else response.destroy()
        })
      },
    })
    const wsDispose = this.webServer.registerUpgrade({
      path: STREAM,
      handler: (request, socket, head, peer) => this.handleUpgrade(request, socket, head, peer),
    })
    this.disposers.push(httpDispose, wsDispose)
  }

  dispose() {
    this.disposed = true
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer)
    for (const socket of this.clients) {
      try { socket.close(1001, 'plugin unloaded') } catch {}
    }
    this.clients.clear()
    try { this.ws.close() } catch {}
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch {}
    }
  }

  isOwner(peer) {
    return peer?.principal?.kind === 'owner'
  }

  async handleHttp(request, response, peer) {
    if (!this.isOwner(peer)) {
      sendJson(response, peer ? 403 : 401, { ok: false, error: { code: peer ? 'owner_required' : 'unauthenticated', message: 'The Matrix API is owner-only.' } })
      return
    }
    const url = new URL(request.url ?? '/', 'http://dsh.invalid')
    let path = url.pathname
    if (path === BASE) path = '/'
    else if (path.startsWith(`${BASE}/`)) path = path.slice(BASE.length)
    else {
      sendJson(response, 404, { ok: false, error: { code: 'not_found', message: 'Route not found.' } })
      return
    }

    if (request.method === 'GET' && path === '/bootstrap') {
      const startedAt = Date.now()
      const groupId = url.searchParams.get('groupId') || undefined
      const includePanes = url.searchParams.get('panes') !== '0'
      const compact = url.searchParams.get('compact') === '1'
      const pluginStatus = this.upgrader
        ? this.upgrader.status().catch(error => ({
            currentVersion: null,
            source: null,
            latest: null,
            available: false,
            checkRequired: false,
            checkedAt: new Date().toISOString(),
            error: { code: error?.code ?? 'upgrade_unavailable', message: error?.message ?? String(error) },
            upgrade: null,
          }))
        : Promise.resolve(null)
      const [snapshot, plugin] = await Promise.all([
        this.service.bootstrap({ protocolVersion: 1, groupId, includePanes, compact }),
        pluginStatus,
      ])
      if (plugin) snapshot.plugin = plugin
      const elapsed = Date.now() - startedAt
      if (elapsed > 3000) {
        this.logger?.warn?.('session-matrix: slow bootstrap', { ms: elapsed, groupId: groupId ?? null, includePanes })
      }
      sendJson(response, 200, { ok: true, snapshot })
      return
    }
    if (request.method === 'GET' && path === '/session-tasks') {
      const sessionId = url.searchParams.get('sessionId')
      if (!sessionId) throw new MatrixError('invalid_request', 'sessionId is required.')
      const view = await this.service.sessionTaskView(sessionId)
      sendJson(response, 200, { ok: true, view })
      return
    }
    if (request.method === 'GET' && path.startsWith('/messages/')) {
      const messageId = decodeURIComponent(path.slice('/messages/'.length))
      if (!messageId) throw new MatrixError('invalid_request', 'messageId is required.')
      const message = this.service.messageDetail(messageId, url.searchParams.get('groupId') || undefined)
      if (!message) throw new MatrixError('message_not_found', 'Message was not found.', { messageId })
      sendJson(response, 200, { ok: true, message })
      return
    }
    if (request.method === 'GET' && path === '/upgrade') {
      if (!this.upgrader) throw new MatrixError('upgrade_unavailable', '在线升级服务不可用。')
      const upgrade = await this.upgrader.check()
      sendJson(response, 200, { ok: true, upgrade })
      return
    }
    if (request.method === 'POST' && path === '/upgrade') {
      if (!this.upgrader) throw new MatrixError('upgrade_unavailable', '在线升级服务不可用。')
      const upgrade = await this.upgrader.startUpgrade()
      sendJson(response, 200, { ok: true, upgrade })
      return
    }
    if (request.method === 'GET' && path.startsWith('/operations/')) {
      const id = decodeURIComponent(path.slice('/operations/'.length))
      const op = this.service.getOperation(id)
      if (!op) {
        sendJson(response, 404, { ok: false, error: { code: 'operation_not_found', message: 'Operation was not found.' } })
        return
      }
      sendJson(response, 200, { ok: true, operation: op })
      return
    }
    if (request.method === 'POST' && path === '/commands') {
      const raw = await readBody(request, MAX_JSON_BYTES)
      let envelope
      try { envelope = JSON.parse(raw.toString('utf8')) }
      catch { throw new MatrixError('invalid_request', 'Request body is not valid JSON.') }
      const output = await this.service.executeOwner(envelope)
      const revision = this.service.revisionFor?.(envelope)
        ?? this.service.state?.matrix?.revision
        ?? 0
      sendJson(response, 200, {
        ok: true,
        operationId: envelope.operationId,
        replayed: output.replayed,
        revision,
        result: output.result,
      })
      return
    }
    if (request.method === 'GET' && path.startsWith('/docs/')) {
      const match = /^\/docs\/([^/]+)\/revisions\/(\d+)(\/file)?$/.exec(path)
      if (!match) {
        sendJson(response, 404, { ok: false, error: { code: 'not_found', message: 'Document route not found.' } })
        return
      }
      const docId = decodeURIComponent(match[1])
      const revision = Number(match[2])
      const { doc, rev } = await this.service.readDoc(docId, revision)
      if (match[3]) {
        if (rev.kind !== 'attachment') {
          sendJson(response, 409, { ok: false, error: { code: 'not_an_attachment', message: 'This revision is not an attachment.' } })
          return
        }
        response.writeHead(200, {
          'Content-Type': rev.mediaType || 'application/octet-stream',
          'Content-Disposition': contentDisposition(rev.name),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        for await (const chunk of await this.bridge.readFile(rev.attachmentRef, request.signal)) response.write(chunk)
        response.end()
        return
      }
      if (rev.kind === 'text') {
        sendJson(response, 200, { ok: true, docId: doc.id, title: doc.title, revision: rev.n, kind: 'text', text: rev.text, bytes: rev.bytes })
      } else {
        sendJson(response, 200, {
          ok: true, docId: doc.id, title: doc.title, revision: rev.n, kind: 'attachment', name: rev.name,
          mediaType: rev.mediaType, bytes: rev.bytes, sha256: rev.sha256, download: `${BASE}/docs/${encodeURIComponent(doc.id)}/revisions/${rev.n}/file`,
        })
      }
      return
    }
    if (request.method === 'PUT' && path.startsWith('/uploads/')) {
      const uploadId = decodeURIComponent(path.slice('/uploads/'.length))
      if (!uploadId) throw new MatrixError('invalid_request', 'uploadId is required.')
      const operationId = request.headers['x-matrix-operation-id']
      const matrixId = request.headers['x-matrix-matrix-id']
      if (typeof operationId !== 'string' || !operationId) throw new MatrixError('invalid_request', 'x-matrix-operation-id is required.')
      const data = await readBody(request, MAX_UPLOAD_BYTES)
      if (!data.length) throw new MatrixError('invalid_request', 'Upload body is empty.')
      const name = decodeURIComponent(String(request.headers['x-file-name'] ?? 'attachment'))
      const mediaType = String(request.headers['content-type'] ?? 'application/octet-stream')
      const digest = sha256(data)
      const attachmentRef = await this.bridge.storeFile(data, name)
      const payload = { uploadId, attachmentRef, name, bytes: data.length, sha256: digest, mediaType }
      const output = await this.service.executeOwner({
        protocol: 1,
        operationId,
        matrixId: typeof matrixId === 'string' ? matrixId : undefined,
        command: 'uploads.record',
        payload,
      })
      sendJson(response, 200, { ok: true, uploadId, sha256: digest, bytes: data.length, attachmentRef, replayed: output.replayed })
      return
    }
    sendJson(response, 404, { ok: false, error: { code: 'not_found', message: 'Route not found.' } })
  }

  handleUpgrade(request, socket, head, peer) {
    if (!this.isOwner(peer)) {
      try { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n') } catch {}
      socket.destroy()
      return
    }
    this.ws.handleUpgrade(request, socket, head, ws => {
      this.clients.add(ws)
      ws.on('close', () => this.clients.delete(ws))
      ws.on('error', error => this.logger?.warn?.('session-matrix: websocket client error', error))
      ws.on('message', raw => {
        try {
          const message = JSON.parse(String(raw))
          if (message?.op === 'subscribe') {
            const revision = this.service.currentRevision?.(message.groupId)
              ?? this.service.state?.matrix?.revision
              ?? 0
            ws.send(JSON.stringify({ type: 'ready', protocol: 1, revision }))
          }
        } catch {}
      })
      const revision = this.service.currentRevision?.()
        ?? this.service.state?.matrix?.revision
        ?? 0
      ws.send(JSON.stringify({ type: 'hello', protocol: 1, revision }))
    })
  }

  notifyChange(groupId = null) {
    if (this.disposed) return
    this.pendingGroups.add(groupId)
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      const groups = [...this.pendingGroups]
      this.pendingGroups.clear()
      for (const ws of this.clients) {
        if (ws.readyState !== 1) continue
        for (const changedGroupId of groups) {
          const revision = this.service.currentRevision?.(changedGroupId)
            ?? this.service.state?.matrix?.revision
            ?? 0
          try {
            ws.send(JSON.stringify({
              type: 'changed',
              groupId: changedGroupId,
              revision,
            }))
          } catch {}
        }
      }
    }, 40)
    this.broadcastTimer.unref?.()
  }

  broadcastPane(sessionId, activity) {
    if (this.disposed) return
    for (const ws of this.clients) {
      if (ws.readyState !== 1) continue
      try { ws.send(JSON.stringify({ type: 'pane', sessionId, activity })) } catch {}
    }
  }
}
