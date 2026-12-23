import { DshDomainStore } from './host/store.js'
import { DshBridge } from './host/bridge.js'
import { MatrixHub } from './host/groups.js'
import { MatrixHttp } from './host/http.js'
import { MatrixToolManager } from './host/tools.js'
import { MatrixUpgradeManager } from './host/upgrade.js'
import { messageText } from './host/util.js'

export const name = 'session-matrix'
export const inject = ['webServer', 'storageDomain', 'sessionController']

function publicActivity(event) {
  if (!event) return null
  if (event.type === 'user/message') {
    if (event.data?.source?.kind === 'runtime-context') return null
    return { seq: event.seq, time: event.time, kind: 'user', text: messageText(event.data?.content).slice(0, 600) }
  }
  if (event.type === 'assistant/message') return { seq: event.seq, time: event.time, kind: 'assistant', text: messageText(event.data?.message?.content).slice(0, 600) }
  if (event.type === 'turn/start') return { seq: event.seq, time: event.time, kind: 'turn-start', turn: event.data?.turn }
  if (event.type === 'turn/end') return { seq: event.seq, time: event.time, kind: 'turn-end', turn: event.data?.turn, reason: event.data?.reason?.kind ?? 'unknown' }
  if (event.type === 'tool/call') return { seq: event.seq, time: event.time, kind: 'tool-call', name: event.data?.name }
  if (event.type === 'tool/result') return { seq: event.seq, time: event.time, kind: 'tool-result', isError: !!event.data?.error }
  return null
}

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const activationStartedAt = Date.now()
  let http = null
  let toolManager = null
  let service = null
  let bridge = null
  let store = null
  const disposers = []
  let timeoutTimer = null
  let claimTimer = null
  let reviewTimer = null
  try {
    store = new DshDomainStore(ctx)
    await store.open()
    bridge = new DshBridge(ctx, logger)
    const invalidateSessionList = () => bridge?.invalidateSessionList()
    for (const eventName of ['session/created', 'session/disposed', 'api-session/added', 'api-session/removed', 'api-session/status']) {
      disposers.push(ctx.on(eventName, invalidateSessionList))
    }
    service = new MatrixHub({
      store,
      bridge,
      logger,
      onChange: (groupId) => http?.notifyChange(groupId),
      onBindingChange: async (sessionId, binding, active) => {
        await toolManager?.onBindingChange(sessionId, binding, active)
      },
    })
    await service.init()
    const upgrader = new MatrixUpgradeManager({
      getPluginManager: () => ctx.get('pluginManager'),
      logger,
    })
    http = new MatrixHttp({ webServer: ctx.webServer, service, bridge, logger, upgrader })
    http.install()
    toolManager = new MatrixToolManager({ ctx, service, bridge, logger })
    await toolManager.start()

    disposers.push(ctx.on('session/event', (session, event) => {
      try {
        service.onSessionEventSync(session.id, event)
        if (event.type === 'user/message') void service.handleUserMessage(session.id, event.data, event.seq)
        else if (event.type === 'turn/end') void service.handleTurnEnd(session.id, event.data.turn, event.data.reason, event.seq)
        if (service._bindingForSession(session.id)) {
          const activity = publicActivity(event)
          if (activity) http.broadcastPane(session.id, activity)
        }
      } catch (error) {
        logger?.warn?.('session-matrix: session event handling failed', error)
      }
    }))
    disposers.push(ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (!agent || !message) return
      void service.handleInboxInserted(agent.id, message).catch(error => logger?.warn?.('session-matrix: inbox insert handling failed', error))
    }))
    disposers.push(ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      if (!agent || !message) return
      service.onInboxClaimedSync(agent.id, message, turn)
      void service.handleInboxClaimed(agent.id, message, turn).catch(error => logger?.warn?.('session-matrix: inbox claim handling failed', error))
    }))
    disposers.push(ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      if (!agent || !message) return
      service.onInboxDiscardedSync(agent.id, message)
      void service.handleInboxDiscarded(agent.id, message).catch(error => logger?.warn?.('session-matrix: inbox discard handling failed', error))
    }))
    timeoutTimer = setInterval(() => {
      void service.sweepTaskTimeouts().catch(error => logger?.warn?.('session-matrix: task timeout scan failed', error))
    }, 5000)
    timeoutTimer.unref?.()
    if (process.env.SESSION_MATRIX_AUTO_CLAIM !== '0') {
      claimTimer = setInterval(() => {
        void service.sweepAutoClaims().catch(error => logger?.warn?.('session-matrix: automatic claim scan failed', error))
      }, 5000)
      claimTimer.unref?.()
    }
    if (process.env.SESSION_MATRIX_AUTO_REVIEW !== '0') {
      reviewTimer = setInterval(() => {
        void service.sweepReviewHandoffs().catch(error => logger?.warn?.('session-matrix: review handoff scan failed', error))
      }, 5000)
      reviewTimer.unref?.()
    }

    ctx.effect(() => async () => {
      if (timeoutTimer) clearInterval(timeoutTimer)
      if (claimTimer) clearInterval(claimTimer)
      if (reviewTimer) clearInterval(reviewTimer)
      for (const dispose of disposers.splice(0)) {
        try { dispose?.() } catch {}
      }
      http?.dispose()
      await toolManager?.stop()
      await service?.close()
    }, 'session-matrix: host resources')
    const activationMs = Date.now() - activationStartedAt
    if (activationMs > 1500) {
      logger?.warn?.('session-matrix: slow host activation', { ms: activationMs })
    }
  } catch (error) {
    if (timeoutTimer) clearInterval(timeoutTimer)
    if (claimTimer) clearInterval(claimTimer)
    if (reviewTimer) clearInterval(reviewTimer)
    for (const dispose of disposers.splice(0)) {
      try { dispose?.() } catch {}
    }
    http?.dispose()
    await toolManager?.stop().catch(() => {})
    await service?.close().catch(() => {})
    throw error
  }
}
