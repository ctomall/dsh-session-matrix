window.__ModuleLoader__.load({
  id: '@local/dsh-session-matrix',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef, useMemo, useCallback } = React

    function uid(prefix) {
      const raw = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
      return `${prefix}_${raw.replaceAll('-', '').slice(0, 28)}`
    }

    const CLIENT_INSTANCE = uid('client')
    const HOT_UPDATE_KEY = 'session-matrix-hot-update'

    function readHotUpdateMarker() {
      try { return JSON.parse(window.sessionStorage.getItem(HOT_UPDATE_KEY) || 'null') } catch { return null }
    }

    function writeHotUpdateMarker(marker) {
      try {
        if (marker) window.sessionStorage.setItem(HOT_UPDATE_KEY, JSON.stringify(marker))
        else window.sessionStorage.removeItem(HOT_UPDATE_KEY)
      } catch {}
    }

    function apiBase() {
      const page = new URL('./', window.location.href)
      return new URL('session-matrix/api/v1', page).href.replace(/\/$/, '')
    }

    function wsUrl() {
      const url = new URL('stream', `${apiBase()}/`)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      return url.href
    }

    async function request(path, init = {}) {
      const response = await fetch(`${apiBase()}${path}`, { credentials: 'same-origin', ...init })
      let body = null
      try { body = await response.json() } catch {}
      if (!response.ok || !body?.ok) {
        const error = new Error(body?.error?.message ?? `请求失败（${response.status}）`)
        error.code = body?.error?.code
        error.details = body?.error?.details
        error.status = response.status
        throw error
      }
      return body
    }

    const GROUP_STORAGE_KEY = 'session-matrix-group-id'
    const NAVIGATION_KEY = 'session-matrix-navigation'

    function readStoredGroupId() {
      try { return window.localStorage?.getItem(GROUP_STORAGE_KEY) || null } catch { return null }
    }

    function storeGroupId(groupId) {
      try {
        if (groupId) window.localStorage?.setItem(GROUP_STORAGE_KEY, groupId)
        else window.localStorage?.removeItem(GROUP_STORAGE_KEY)
      } catch {}
    }

    function writeNavigationMarker(marker) {
      try {
        if (marker) window.sessionStorage.setItem(NAVIGATION_KEY, JSON.stringify(marker))
        else window.sessionStorage.removeItem(NAVIGATION_KEY)
      } catch {}
    }

    function takeNavigationMarker() {
      try {
        const raw = window.sessionStorage.getItem(NAVIGATION_KEY)
        window.sessionStorage.removeItem(NAVIGATION_KEY)
        return raw ? JSON.parse(raw) : null
      } catch {
        return null
      }
    }

    /**
     * Navigate from the in-session task entry to the full management panel.
     * The marker only selects a tab/group or opens the existing group form; it
     * never writes Matrix state or sends a message.
     */
    function navigateToMatrix(ctx, options = {}) {
      const tab = ['monitor', 'tasks', 'docs', 'graph', 'config'].includes(options.tab) ? options.tab : 'monitor'
      if (options.groupId) storeGroupId(options.groupId)
      else if (options.clearGroup) storeGroupId(null)
      writeNavigationMarker({
        tab,
        openGroupCreate: !!options.openGroupCreate,
        projectPath: options.projectPath ?? null,
        groupId: options.groupId ?? null,
      })
      try { ctx.layout?.selectPanel?.('session-matrix') } catch {}
    }

    function bootstrapPath(groupId, includePanes = true, compact = true) {
      const params = new URLSearchParams()
      if (groupId) params.set('groupId', groupId)
      if (includePanes === false) params.set('panes', '0')
      if (compact) params.set('compact', '1')
      const query = params.toString()
      return query ? `/bootstrap?${query}` : '/bootstrap'
    }

    function errorText(error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return '请求超时，请稍后重试。'
      return error?.code ? `${error.code}: ${error.message}` : (error?.message ?? '未知错误')
    }

    function shortId(value) {
      return value ? String(value).replace(/^(matrix|seat|binding|msg|del|task|doc|chain)_/, '').slice(0, 10) : '—'
    }

    function shortSessionId(value) {
      if (!value) return '—'
      return `…${String(value).slice(-8)}`
    }

    function fmtTime(value) {
      if (!value) return '—'
      const date = value instanceof Date ? value : new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      return date.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }

    function fmtDateTime(value) {
      if (!value) return '—'
      const date = value instanceof Date ? value : new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      return date.toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      })
    }

    function fmtShortDateTime(value) {
      if (!value) return '—'
      const date = value instanceof Date ? value : new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      return date.toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      })
    }

    function fmtTokens(value) {
      const number = Number(value)
      if (!Number.isFinite(number) || number <= 0) return '0'
      if (number >= 1e9) return `${(number / 1e9).toFixed(1)}B`
      if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`
      if (number >= 1e3) return `${(number / 1e3).toFixed(1)}k`
      return String(Math.round(number))
    }

    function tokenTotal(usage) {
      if (!usage) return 0
      return ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']
        .reduce((sum, key) => sum + (Number.isFinite(Number(usage[key])) ? Number(usage[key]) : 0), 0)
    }

    function eventKindOf(message, primarySeatId) {
      if (message.origin === 'agent' && primarySeatId && message.originSeatId === primarySeatId && message.targetSeatId !== primarySeatId) return 'delegate'
      if (message.origin === 'agent' && primarySeatId && message.targetSeatId === primarySeatId) return 'report'
      return 'message'
    }

    function eventKindLabel(kind) {
      return { message: '消息', report: '回报', delegate: '委派' }[kind] ?? '消息'
    }

    function eventKindTone(kind) {
      return { message: 'neutral', report: 'good', delegate: 'brand' }[kind] ?? 'neutral'
    }

    function messageLabel(origin) {
      return origin === 'human' ? '人工' : '会话'
    }

    function statusLabel(status) {
      return {
        dispatching: '准备发送', accepted: '已交给 DSH', inbox: '已入收件箱', claimed: '已被取走',
        committed: '已写入会话', ended: '轮次结束', ended_before_admission: '未写入日志，轮次结束',
        replied: '已回复', cancelled: '已取消', failed: '失败', uncertain: '待核对', closed_unknown: '已关闭（不明）',
        held: '待放行', queued: '排队中',
      }[status] ?? status
    }

    function taskLabel(status) {
      return { open: '待处理', in_progress: '进行中', blocked: '阻塞', review: '待复核', done: '完成', cancelled: '取消', superseded: '被取代' }[status] ?? status
    }

    function taskStatusTone(status) {
      return {
        open: 'neutral', in_progress: 'brand', blocked: 'warn',
        review: 'warn', done: 'good', cancelled: 'neutral', superseded: 'neutral',
      }[status] ?? 'neutral'
    }

    function acceptanceLabel(value) {
      return { pending: '待验收', accepted: '已验收', returned: '已退回' }[value] ?? value
    }

    function timelineTaskStatusLabel(status) {
      return {
        pending: '待处理', active: '进行中', paused: '已暂停',
        blocked: '阻塞', done: '完成', retired: '已移除',
      }[status] ?? (status ?? '未知')
    }

    function externalRefReasonLabel(reason) {
      return {
        session_not_bound: '引用会话未绑定当前团体',
        session_not_found: '引用会话不存在',
        timeline_unavailable: 'DSH Timeline 不可用',
        projection_migration_required: 'Timeline 投影正在迁移',
        tree_not_found: 'Timeline 任务树不存在',
        task_not_found: 'Timeline 任务不存在',
        read_failed: 'Timeline 读取失败',
      }[reason] ?? (reason ?? '未解析')
    }

    const CONFIG_GROUPS = [
      { key: 'auto', title: '自动调度', hint: '控制自动领取、自动评审、超时告警，以及并发和队列上限。保存后下一次扫描或发送使用新值。' },
      { key: 'chain', title: '自动链预算', hint: '自动链创建时固化的窗口与预算；修改只影响后续新建自动链。' },
      { key: 'content', title: '内容与附件', hint: '限制 Matrix 消息、文本资料、附件和清队确认。' },
      { key: 'timeout', title: '超时告警', hint: '任务入队、开始或执行超过阈值时只产生告警，不自动取消、重派或代替验收；0 秒表示该阶段立即告警。' },
    ]

    const CONFIG_FIELDS = [
      { key: 'autoClaimEnabled', group: 'auto', type: 'toggle', label: '空闲成员自动领取', default: true, hint: '关闭后不自动把未分派任务交给成员；手动领取、分派和验收仍可使用。' },
      { key: 'autoReviewEnabled', group: 'auto', type: 'toggle', label: '自动评审通知', default: true, hint: '关闭后任务进入待复核不会自动通知评审席；owner 仍可人工验收。' },
      { key: 'taskTimeoutAlertsEnabled', group: 'auto', type: 'toggle', label: '任务超时告警', default: true, hint: '关闭后不产生新的入队/开始/执行告警；已有告警保留。' },
      { key: 'staleTaskMs', group: 'auto', type: 'number', label: '任务陈旧阈值', unit: 'seconds', unitLabel: '秒', min: 60, max: 604800, step: 1, default: 43200000, hint: '有活跃指派的任务超过此时间无报告/进展时产生派生健康告警；不自动关任务。' },
      { key: 'maxAutoConcurrent', group: 'auto', type: 'number', label: '自动并发上限', unit: 'raw', unitLabel: '并发', min: 1, max: 100, step: 1, default: 2, hint: '每个团体同时活动的自动消息上限。' },
      { key: 'maxAutoPendingPerTarget', group: 'auto', type: 'number', label: '每目标活动自动消息', unit: 'raw', unitLabel: '条', min: 1, max: 10, step: 1, default: 1, hint: '同一目标同时最多保留的活动自动消息数。' },
      { key: 'maxAutoQueuePerTarget', group: 'auto', type: 'number', label: '每目标自动队列上限', unit: 'raw', unitLabel: '条', min: 1, max: 100, step: 1, default: 8, hint: '同一目标的持久化自动等待队列上限。' },
      { key: 'maxAutoQueueTotal', group: 'auto', type: 'number', label: '自动队列总上限', unit: 'raw', unitLabel: '条', min: 1, max: 1000, step: 1, default: 32, hint: '整个团体的自动等待队列总上限。' },
      { key: 'autoWindowMs', group: 'chain', type: 'number', label: '唤醒窗口长度', unit: 'seconds', unitLabel: '秒', min: 60, max: 86400, step: 1, default: 600, hint: '滚动唤醒预算窗口；已有自动链保留创建时的值。' },
      { key: 'maxAutoWakesPerWindow', group: 'chain', type: 'number', label: '窗口内唤醒配额', unit: 'raw', unitLabel: '次', min: 1, max: 1000, step: 1, default: 12, hint: '窗口内最多预留的自动唤醒次数；已有自动链保留创建时的值。' },
      { key: 'maxHop', group: 'chain', type: 'number', label: '自动链最大跳数', unit: 'raw', unitLabel: '跳', min: 1, max: 64, step: 1, default: 6, hint: '新建自动链的最大跳数；已有链保留原预算。' },
      { key: 'maxAutoMessages', group: 'chain', type: 'number', label: '单链最大消息数', unit: 'raw', unitLabel: '条', min: 1, max: 1000, step: 1, default: 24, hint: '新建自动链的最大消息数；已有链保留原预算。' },
      { key: 'maxAutoTurns', group: 'chain', type: 'number', label: '单链最大轮次', unit: 'raw', unitLabel: '轮', min: 1, max: 1000, step: 1, default: 12, hint: '新建自动链的最大轮次数；已有链保留原预算。' },
      { key: 'repeatedEdgeLimit', group: 'chain', type: 'number', label: '重复消息熔断阈值', unit: 'raw', unitLabel: '次', min: 2, max: 50, step: 1, default: 3, hint: '同一方向、同一文本的重复自动消息达到阈值后熔断。' },
      { key: 'maxMessageChars', group: 'content', type: 'number', label: '单条消息最大字符', unit: 'raw', unitLabel: '字符', min: 100, max: 200000, step: 1, default: 16000, hint: '单条消息会按此上限截断或拒绝。' },
      { key: 'maxDocChars', group: 'content', type: 'number', label: '文本资料最大字符', unit: 'raw', unitLabel: '字符', min: 100, max: 10000000, step: 1, default: 262144, hint: '文本资料单个修订的最大字符数。' },
      { key: 'maxAttachmentBytes', group: 'content', type: 'number', label: '单个附件上限', unit: 'mb', unitLabel: 'MB', min: 0.1, max: 100, step: 0.1, default: 20, hint: '上传附件的单文件大小上限。' },
      { key: 'maxAttachmentReadBytes', group: 'content', type: 'number', label: '单次附件读取上限', unit: 'kb', unitLabel: 'KB', min: 1, max: 10240, step: 1, default: 64, hint: 'matrix_doc 读取文本附件时单次最大读取量。' },
      { key: 'clearConfirmationTtlMs', group: 'content', type: 'number', label: '清队确认有效期', unit: 'seconds', unitLabel: '秒', min: 5, max: 600, step: 1, default: 60, hint: '服务端签发的清队确认默认有效期。' },
      { key: 'queuedMs', group: 'timeout', type: 'number', label: '入队超时', unit: 'seconds', unitLabel: '秒', min: 0, max: 604800, step: 1, default: 300, hint: '自动消息入队后超过此时间产生入队告警。' },
      { key: 'startedMs', group: 'timeout', type: 'number', label: '开始超时', unit: 'seconds', unitLabel: '秒', min: 0, max: 604800, step: 1, default: 120, hint: '消息已开始但未进入执行时超过此时间产生开始告警。' },
      { key: 'executingMs', group: 'timeout', type: 'number', label: '执行超时', unit: 'seconds', unitLabel: '秒', min: 0, max: 604800, step: 1, default: 1800, hint: '执行中超过此时间产生执行告警。' },
    ]

    function configRawValue(limits, field) {
      const source = field.group === 'timeout' ? (limits?.taskTimeouts ?? {}) : (limits ?? {})
      return source[field.key] ?? field.default
    }

    function configDisplayValue(limits, field) {
      const raw = configRawValue(limits, field)
      if (field.type === 'toggle') return !!raw
      const number = Number(raw)
      if (!Number.isFinite(number)) return ''
      if (field.unit === 'seconds') return String(Number((number / 1000).toFixed(3)))
      if (field.unit === 'mb') return String(Number((number / 1048576).toFixed(3)))
      if (field.unit === 'kb') return String(Number((number / 1024).toFixed(3)))
      return String(number)
    }

    function configDraftFromLimits(limits) {
      return Object.fromEntries(CONFIG_FIELDS.map(field => [field.key, configDisplayValue(limits, field)]))
    }

    function statusTone(status) {
      if (['ended', 'replied', 'committed'].includes(status)) return 'good'
      if (['accepted', 'inbox', 'claimed', 'dispatching'].includes(status)) return 'brand'
      if (['uncertain', 'queued', 'held'].includes(status)) return 'warn'
      if (['failed', 'cancelled', 'closed_unknown'].includes(status)) return 'error'
      return 'neutral'
    }

    function statusSentence(status) {
      return {
        dispatching: '准备发送。',
        accepted: '已交给 DSH，等待目标会话接收。',
        inbox: '已进入目标收件箱，等待取走。',
        claimed: '目标会话已取走消息。',
        committed: '消息已写入目标会话。',
        ended: '轮次结束，等待下一步指令。',
        ended_before_admission: '未写入目标会话，轮次已经结束。',
        replied: '目标会话已经回复。',
        cancelled: '投递已取消。',
        failed: '投递失败。',
        uncertain: '投递结果不明，需要人工核对。',
        closed_unknown: '投递已由人工关闭，结果仍然不明。',
        held: '队列已冻结，等待人工放行。',
        queued: '排队等待目标空闲。',
      }[status] ?? (status || '状态未知')
    }

    function evidenceLabel(kind) {
      return {
        intent: '创建意图',
        wake_reserved: '预占唤醒额度',
        wake_reservation_revoked: '撤销唤醒预留',
        wake_reserved_migrated: '迁移唤醒预留',
        accepted: '已交给 DSH',
        dispatch_failed: '交给 DSH 失败',
        dispatch_persist_failed: '发送前持久化失败',
        queued: '进入自动等待队列',
        queue_dispatching: '从队列准备发送',
        queue_released: '队列放行',
        queue_manually_released: '人工放行队列消息',
        queue_dispatch_persist_failed: '队列发送前持久化失败',
        queue_frozen: '队列冻结',
        queue_cancelled: '队列取消',
        inbox_inserted: '已入收件箱',
        requeued: '重新排队',
        claimed: '已被取走',
        committed: '已写入会话',
        turn_ended: '轮次结束',
        discarded: '已丢弃',
        restart_uncertain: '重启后待核对',
        reconciled: '已核对会话日志',
        reconcile_error: '核对会话日志出错',
        reconcile_failed: '核对未通过',
        mark_failed: '人工标记失败',
        close_unknown: '人工关闭不明投递',
      }[kind] ?? kind
    }

    function Icon({ size = 18 }) {
      return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
        <path d="M10 6.5h4M10 17.5h4M6.5 10v4M17.5 10v4" />
      </svg>
    }

    function PanelIcon({ kind, size = 16 }) {
      const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
      if (kind === 'network') return <svg {...common}>
        <circle cx="5.5" cy="5.5" r="2.4" /><circle cx="18.5" cy="5.5" r="2.4" /><circle cx="12" cy="18.5" r="2.4" />
        <path d="M7.2 7.4l3.6 8.8M16.8 7.4l-3.6 8.8M7.9 5.5h8.2" />
      </svg>
      if (kind === 'collab') return <svg {...common}>
        <path d="M4 7h9a5 5 0 0 1 5 5v5" /><path d="M18 17l3 3 3-3" /><circle cx="4" cy="7" r="1.5" />
        <path d="M4 17h5" />
      </svg>
      if (kind === 'tasks') return <svg {...common}>
        <rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 12l2.6 2.6L16 9" />
      </svg>
      if (kind === 'queue') return <svg {...common}>
        <rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h8M8 17h5" />
      </svg>
      return <svg {...common}>
        <path d="M3 12h4l2.2-6 3.6 12 2.2-6h6" />
      </svg>
    }

    function Pill({ children, tone = 'neutral', title }) {
      return <span className={`sm-pill ${tone}`} title={title}>{children}</span>
    }

    function EventDetailPanel({ message, kind, source, target, targetName }) {
      const missingEvidence = message?.evidenceTotal != null && message.evidenceTotal > (message.evidence?.length ?? 0)
      const [detail, setDetail] = useState(null)
      const [loading, setLoading] = useState(false)
      const [error, setError] = useState(null)
      useEffect(() => {
        if (!message || !missingEvidence) {
          setDetail(null)
          setLoading(false)
          setError(null)
          return undefined
        }
        let disposed = false
        setLoading(true)
        setError(null)
        request(`/messages/${encodeURIComponent(message.id)}`)
          .then(body => {
            if (disposed) return
            setDetail(body.message ?? null)
          })
          .catch(err => {
            if (!disposed) setError(errorText(err))
          })
          .finally(() => {
            if (!disposed) setLoading(false)
          })
        return () => { disposed = true }
      }, [message?.id, message?.evidenceTotal, missingEvidence])
      if (!message) return <div className="sm-event-empty">选择事件查看回执链。</div>
      const shown = detail ?? message
      const evidence = Array.isArray(shown.evidence) ? shown.evidence : []
      return <>
        <div className="sm-event-detail-head">
          <div>
            <div className="sm-event-detail-type">
              <span className={`sm-panel-icon ${kind}`}><PanelIcon kind={kind} /></span>
              <strong>{eventKindLabel(kind)}</strong>
              <Pill tone={statusTone(shown.status)}>{statusLabel(shown.status)}</Pill>
            </div>
            <div className="sm-event-detail-meta">{fmtDateTime(shown.createdAt ?? shown.queuedAt)} · 记录于 {targetName} 的矩阵投递 · <span className="sm-mono">{shortId(shown.id)}</span></div>
          </div>
        </div>
        <div className="sm-panel-sub" style={{ marginTop: 10 }}>参与者</div>
        <div className="sm-participants" aria-label="事件参与者">
          <div className="sm-participant source">
            <span className={`sm-participant-avatar ${source.tone}`} aria-hidden="true">{source.initial}</span>
            <div className="sm-participant-text">
              <div className="sm-participant-role">发送方</div>
              <div className="sm-participant-name">{source.label}</div>
              <div className="sm-participant-sub">{source.sub}</div>
            </div>
          </div>
          <div className="sm-participant-arrow" aria-hidden="true">→</div>
          <div className="sm-participant target">
            <span className={`sm-participant-avatar ${target.tone}`} aria-hidden="true">{target.initial}</span>
            <div className="sm-participant-text">
              <div className="sm-participant-role">接收方</div>
              <div className="sm-participant-name">{target.label}</div>
              <div className="sm-participant-sub">{target.sub}</div>
            </div>
          </div>
        </div>
        <div className="sm-event-detail-text">{shown.text}</div>
        <div className="sm-event-notice">矩阵投递记录与目标会话正文分开保存；这里展示投递状态与回执链，不复制会话全文。</div>
        <div className="sm-event-outcome"><span className="sm-evidence-dot" aria-hidden="true" /><span>{statusSentence(shown.status)}</span></div>
        <dl className="sm-kv">
          <dt>消息</dt><dd className="sm-mono">{shortId(shown.id)}</dd>
          <dt>投递</dt><dd className="sm-mono">{shortId(shown.deliveryId)}</dd>
          <dt>链</dt><dd>{shortId(shown.chainId)} · hop {shown.hop}</dd>
          <dt>创建</dt><dd>{fmtDateTime(shown.createdAt ?? shown.queuedAt)}</dd>
        </dl>
        <hr className="sm-divider" />
        <div className="sm-panel-sub">回执链</div>
        {loading && <div className="sm-hint">正在加载完整回执链…</div>}
        {error && <div className="sm-hint">完整回执链加载失败（{error}），仅显示最近回执。</div>}
        <div className="sm-evidence-list">
          {evidence.length === 0 && <div className="sm-hint">暂无回执证据。</div>}
          {evidence.map((item, index) => <div className="sm-evidence-item" key={`${item.kind}-${index}`}>
            <span className="sm-evidence-dot" aria-hidden="true" />
            <div>
              <div>{evidenceLabel(item.kind)}{item.turn != null ? ` · 轮次 ${item.turn}` : ''}</div>
              <div className="sm-evidence-meta">{fmtTime(item.at)}{item.reason ? ` · ${item.reason}` : ''}{item.seq != null ? ` · seq ${item.seq}` : ''}</div>
            </div>
          </div>)}
        </div>
      </>
    }

    function Modal({ title, children, onClose }) {
      return <div className="sm-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose?.() }}>
        <div className="sm-modal" role="dialog" aria-modal="true" aria-label={title}>
          <div className="sm-modal-head">
            <strong>{title}</strong>
            <button className="sm-icon-btn" onClick={onClose} aria-label="关闭">×</button>
          </div>
          {children}
        </div>
      </div>
    }

    function Field({ label, hint, children }) {
      return <label className="sm-field">
        <span className="sm-field-label">{label}</span>
        {children}
        {hint && <span className="sm-hint">{hint}</span>}
      </label>
    }

    function SplitTaskModal({ task, boundSeats, defaultSeatId, busy, onSubmit, onClose }) {
      const [rows, setRows] = useState(() => [{ id: 0 }, { id: 1 }])
      const [nextRowId, setNextRowId] = useState(2)
      const [error, setError] = useState(null)
      const addRow = () => {
        if (rows.length >= 20) return
        setRows(current => [...current, { id: nextRowId }])
        setNextRowId(nextRowId + 1)
      }
      const removeRow = id => setRows(current => current.length <= 2 ? current : current.filter(row => row.id !== id))
      const submit = event => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        const titles = data.getAll('title')
        const descriptions = data.getAll('description')
        const seatIds = data.getAll('seatId')
        const subtasks = titles.map((title, index) => ({
          title: String(title ?? '').trim(),
          description: String(descriptions[index] ?? ''),
          seatId: String(seatIds[index] ?? '') || undefined,
        }))
        if (subtasks.some(row => !row.title)) {
          setError('请为每个子任务填写标题。')
          return
        }
        setError(null)
        onSubmit(subtasks)
      }
      return <Modal title={`拆分为子任务：${task.title}`} onClose={onClose}>
        <p className="sm-hint">拆分后父任务只汇总进度，由子任务分别分派、执行和验收；全部子任务验收通过后父任务自动完成。子任务会继承父任务的依赖。请至少填写 2 个子任务。</p>
        <form className="sm-form" onSubmit={submit}>
          <div className="sm-split-list">
            {rows.map((row, index) => <div className="sm-split-row" key={row.id}>
              <div className="sm-row" style={{ justifyContent: 'space-between' }}>
                <strong className="sm-split-index">子任务 {index + 1}</strong>
                <button className="sm-btn" type="button" disabled={busy || rows.length <= 2} onClick={() => removeRow(row.id)}>移除</button>
              </div>
              <div className="sm-row" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <Field label="标题">
                    <input className="sm-input" name="title" maxLength={200} required />
                  </Field>
                </div>
                <div style={{ flex: '0 1 190px' }}>
                  <Field label="负责人席位">
                    <select className="sm-select" name="seatId" defaultValue={defaultSeatId || ''}>
                      <option value="">暂不分派</option>
                      {boundSeats.map(seat => <option key={seat.id} value={seat.id}>{seat.label}</option>)}
                    </select>
                  </Field>
                </div>
              </div>
              <Field label="说明（可选）">
                <textarea className="sm-textarea" name="description" rows={2} maxLength={8000} />
              </Field>
            </div>)}
          </div>
          {error && <div className="sm-error">{error}</div>}
          <div className="sm-row">
            <button className="sm-btn" type="button" disabled={busy || rows.length >= 20} onClick={addRow}>添加子任务</button>
            <button className="sm-btn primary" type="submit" disabled={busy || rows.length < 2}>{busy ? '处理中…' : '确认拆分'}</button>
            <button className="sm-btn" type="button" onClick={onClose}>取消</button>
          </div>
        </form>
      </Modal>
    }

    const CSS = `
      .sm-root {
        height:100%; min-height:0; max-width:100%; overflow:auto; overflow-x:hidden; box-sizing:border-box;
        --sm-accent-purple:#a184ff; --sm-accent-blue:#62a8ff; --sm-accent-green:#54c99b;
        --sm-accent-cyan:#59c4d6; --sm-accent-orange:#e7ad60;
        padding:18px 24px 44px;
        background:
          radial-gradient(1100px 380px at 12% -10%, color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent), transparent 72%),
          var(--dsw-alias-bg-base);
        color:var(--dsw-alias-label-primary); font-family:inherit;
      }
      .sm-shell { width:100%; min-width:0; max-width:clamp(1500px, 90vw, 2400px); margin:0 auto; display:flex; flex-direction:column; gap:14px; }
      .sm-header { display:flex; justify-content:space-between; align-items:flex-start; gap:12px 18px; flex-wrap:wrap; }
      .sm-header-copy { display:flex; flex-direction:column; gap:4px; min-width:0; }
      .sm-title-row { display:flex; align-items:flex-start; gap:10px; min-width:0; }
      .sm-mark { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:34px; height:34px; border-radius:10px; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, var(--dsw-alias-bg-layer-1)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, var(--dsw-alias-border-l1)); }
      .sm-eyebrow { display:inline-flex; align-items:center; gap:6px; margin-bottom:2px; font-size:10px; font-weight:650; letter-spacing:.12em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-eyebrow::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent); }
      .sm-title { font-size:22px; line-height:1.2; font-weight:680; letter-spacing:.01em; }
      .sm-title-sub { font-weight:450; color:var(--dsw-alias-label-secondary); }
      .sm-header-actions { justify-content:flex-end; }
      .sm-subtle { color:var(--dsw-alias-label-secondary); font-size:13px; }
      .sm-groupbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; padding:9px 12px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent); }
      .sm-group-label { font-size:12px; font-weight:650; color:var(--dsw-alias-label-secondary); }
      .sm-group-select { width:auto; min-width:180px; max-width:min(360px, 100%); }
      .sm-group-project { flex:1 1 220px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .sm-grow { flex:1 1 auto; }
      .sm-btn { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); border-radius:8px; padding:7px 11px; font:inherit; font-size:13px; cursor:pointer; line-height:1.2; transition:background .15s ease, border-color .15s ease, color .15s ease; }
      .sm-btn:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2); }
      .sm-btn:disabled { opacity:.45; cursor:not-allowed; }
      .sm-btn.primary { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 58%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1)); font-weight:650; }
      .sm-btn.primary:hover:not(:disabled) { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-2)); }
      .sm-btn.danger { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l2)); }
      .sm-icon-btn { border:0; background:transparent; color:var(--dsw-alias-label-secondary); font-size:20px; line-height:1; cursor:pointer; padding:2px 5px; }
      .sm-toolbar { display:flex; align-items:stretch; justify-content:space-between; gap:10px 14px; flex-wrap:wrap; min-width:0; }
      .sm-nav { display:flex; align-items:center; min-width:0; }
      .sm-tabs { display:flex; align-items:center; gap:4px; padding:4px; border:1px solid var(--dsw-alias-border-l1); border-radius:11px; background:var(--dsw-alias-bg-layer-1); flex-wrap:wrap; }
      .sm-tab { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:7px 12px; border-radius:8px; font:inherit; font-size:13px; font-weight:550; cursor:pointer; line-height:1.2; transition:background .15s ease, color .15s ease, box-shadow .15s ease; }
      .sm-tab:hover { color:var(--dsw-alias-label-primary); }
      .sm-tab.active { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-primary); font-weight:650; box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); }
      .sm-metrics { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:8px; flex:1 1 560px; max-width:760px; min-width:0; }
      .sm-metric { position:relative; min-width:0; padding:10px 12px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); overflow:hidden; }
      .sm-metric::after { content:""; position:absolute; left:12px; right:12px; bottom:0; height:2px; border-radius:2px 2px 0 0; background:var(--dsw-alias-brand-primary); opacity:.35; }
      .sm-metric-label { font-size:11px; color:var(--dsw-alias-label-secondary); letter-spacing:.02em; }
      .sm-metric-value { margin-top:3px; font-size:19px; font-weight:680; line-height:1.2; overflow-wrap:anywhere; }
      .sm-metric-hint { margin-top:2px; font-size:10px; color:var(--dsw-alias-label-secondary); line-height:1.35; }
      .sm-subnav { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-subnav .sm-tab { border:1px solid transparent; }
      .sm-subnav .sm-tab.active { border-color:var(--dsw-alias-border-l1); box-shadow:none; background:var(--dsw-alias-bg-layer-1); }
      .sm-card { background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:12px; padding:16px; min-width:0; }
      .sm-card.flat { background:var(--dsw-alias-bg-base); }
      .sm-card-head { display:flex; justify-content:space-between; gap:10px; align-items:flex-start; }
      .sm-card-title { font-size:14px; font-weight:650; }
      .sm-pill { display:inline-flex; align-items:center; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; padding:2px 8px; font-size:12px; color:var(--dsw-alias-label-secondary); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); white-space:nowrap; }
      .sm-pill.warn { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); }
      .sm-pill.error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
      .sm-pill.good { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
      .sm-pill.brand { color:var(--dsw-alias-brand-primary); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
      .sm-panel { min-width:0; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:14px; overflow:hidden; }
      .sm-panel-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:12px 14px 0; flex-wrap:wrap; }
      .sm-panel-title { display:flex; align-items:center; gap:7px; font-size:13px; font-weight:680; letter-spacing:.01em; }
      .sm-panel-title::before { content:""; width:6px; height:6px; flex:0 0 auto; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .sm-panel-sub { margin-top:3px; font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.45; }
      .sm-panel-title.has-icon::before { display:none; }
      .sm-panel-title.has-icon { gap:8px; }
      .sm-panel-icon { display:inline-flex; align-items:center; justify-content:center; width:24px; height:24px; flex:0 0 auto; border-radius:8px; border:1px solid color-mix(in srgb, currentColor 25%, transparent); background:color-mix(in srgb, currentColor 10%, transparent); }
      .sm-panel-icon.network { color:var(--sm-accent-purple); }
      .sm-panel-icon.collab { color:var(--sm-accent-blue); }
      .sm-panel-icon.tasks { color:var(--sm-accent-green); }
      .sm-panel-icon.events { color:var(--sm-accent-cyan); }
      .sm-panel-icon.queue { color:var(--sm-accent-orange); }
      .sm-panel-icon.message { color:var(--sm-accent-blue); }
      .sm-panel-icon.report { color:var(--sm-accent-green); }
      .sm-panel-icon.delegate { color:var(--sm-accent-purple); }
      .sm-panel-body { padding:12px 14px 14px; min-width:0; }
      .sm-monitor-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-monitor-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 360px; min-width:0; }
      .sm-monitor-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-monitor-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-monitor-stats { display:flex; align-items:center; flex-wrap:wrap; gap:5px 12px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-monitor-stats span { white-space:nowrap; }
      .sm-monitor-stats strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-monitor-stats span.warn strong { color:var(--dsw-alias-state-warn-primary); }
      .sm-monitor-mode-toggle { display:inline-flex; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); }
      .sm-monitor-mode-toggle button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-monitor-mode-toggle button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-monitor-control { display:flex; flex-direction:column; gap:10px; }
      .sm-monitor-control-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-monitor-seat-picker { display:flex; align-items:center; gap:8px 14px; flex-wrap:wrap; }
      .sm-monitor-focus-actions { align-items:center; flex-wrap:wrap; }
      .sm-dashboard-grid { display:grid; grid-template-columns:minmax(0, 1.18fr) minmax(0, .82fr); gap:12px; align-items:stretch; }
      .sm-dashboard-side { display:flex; flex-direction:column; gap:12px; min-width:0; }
      .sm-seat-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
      .sm-seat-card { padding:12px; border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 28%, var(--dsw-alias-bg-layer-1)); transition:background .15s ease, border-color .15s ease; }
      .sm-seat-card:hover { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); }
      .sm-seat-head { display:flex; justify-content:space-between; align-items:flex-start; gap:8px; }
      .sm-seat-identity { display:flex; align-items:flex-start; gap:9px; min-width:0; }
      .sm-seat-avatar { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:30px; height:30px; border-radius:9px; font-size:12px; font-weight:700; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, var(--dsw-alias-border-l1)); }
      .sm-seat-title { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-weight:650; }
      .sm-persona { margin:8px 0 10px; padding:8px 10px; border-left:2px solid var(--dsw-alias-brand-primary); border-radius:0 8px 8px 0; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.5; }
      .sm-persona strong { display:block; margin-bottom:3px; font-weight:600; }
      .sm-persona-text { display:block; max-height:140px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-seat-meta { margin-top:3px; font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
      .sm-mono { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; }
      .sm-alert { border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-warn-primary); font-size:13px; }
      .sm-error { border:1px solid var(--dsw-alias-state-error-primary); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-error-primary); font-size:13px; }
      .sm-success { border:1px solid var(--dsw-alias-state-success-primary); border-radius:10px; padding:10px 12px; color:var(--dsw-alias-state-success-primary); font-size:13px; }
      .sm-field { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .sm-field-label { font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-hint { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.45; }
      .sm-input, .sm-textarea, .sm-select { box-sizing:border-box; width:100%; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; padding:8px 9px; }
      .sm-textarea { resize:vertical; min-height:88px; line-height:1.5; }
      .sm-form { display:flex; flex-direction:column; gap:10px; }
      .sm-config-form { display:flex; flex-direction:column; gap:12px; }
      .sm-config-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-config-toolbar-copy { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-config-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-config-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-config-synced { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-config-layout { display:grid; grid-template-columns:minmax(196px, 232px) minmax(0, 1fr); gap:12px; align-items:start; }
      .sm-config-side { position:sticky; top:12px; min-width:0; }
      .sm-config-side-panel { display:flex; flex-direction:column; gap:12px; padding:12px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-layer-1); }
      .sm-config-side-head { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-config-side-title { font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-config-side-group { font-size:14px; font-weight:650; overflow-wrap:anywhere; }
      .sm-config-side-path { font-size:11px; line-height:1.4; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; margin-bottom:4px; }
      .sm-config-nav { display:flex; flex-direction:column; gap:4px; }
      .sm-config-nav-btn { display:flex; flex-direction:column; align-items:stretch; gap:3px; width:100%; padding:8px 10px; border:1px solid transparent; border-radius:8px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; text-align:left; cursor:pointer; }
      .sm-config-nav-btn:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-config-nav-btn.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary); }
      .sm-config-nav-main { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-config-nav-title { font-size:13px; font-weight:650; }
      .sm-config-nav-meta { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-config-nav-dot { width:6px; height:6px; border-radius:50%; flex:0 0 auto; background:var(--dsw-alias-state-warn-primary); }
      .sm-config-side-foot { display:flex; flex-direction:column; gap:6px; align-items:flex-start; padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-config-main-card { display:flex; flex-direction:column; gap:14px; min-width:0; padding:14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-layer-1); }
      .sm-config-card-head { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }
      .sm-config-switch-list { display:flex; flex-direction:column; gap:8px; }
      .sm-config-switch-row { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; min-width:0; padding:12px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); cursor:pointer; }
      .sm-config-switch-copy { display:flex; flex-direction:column; gap:3px; min-width:0; font-size:13px; }
      .sm-switch { appearance:none; -webkit-appearance:none; position:relative; display:inline-block; flex:0 0 auto; width:40px; height:22px; margin:1px 0 0; padding:0; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; background:var(--dsw-alias-bg-base); cursor:pointer; transition:background .15s ease, border-color .15s ease; }
      .sm-switch::after { content:""; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-label-secondary); transition:transform .15s ease, background .15s ease; }
      .sm-switch:checked { border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 82%, var(--dsw-alias-bg-base)); }
      .sm-switch:checked::after { transform:translateX(18px); background:var(--dsw-alias-bg-base); }
      .sm-switch:disabled { opacity:.45; cursor:not-allowed; }
      .sm-switch:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
      .sm-config-subhead { margin-top:2px; padding-top:2px; border-top:1px dashed var(--dsw-alias-border-l1); font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--dsw-alias-label-secondary); }
      .sm-config-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px 14px; align-items:start; }
      .sm-config-field { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .sm-config-input-wrap { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-config-input-wrap .sm-input { flex:1 1 auto; min-width:0; }
      .sm-config-unit { flex:0 0 auto; min-width:26px; text-align:right; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-inline-form { display:flex; gap:8px; align-items:flex-end; flex-wrap:wrap; }
      .sm-inline-form .sm-field { flex:1 1 180px; }
      .sm-pane-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; }
      .sm-pane { display:flex; flex-direction:column; gap:10px; min-height:280px; }
      .sm-pane-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
      .sm-activity { display:flex; flex-direction:column; gap:7px; max-height:260px; overflow:auto; padding-right:2px; }
      .sm-activity-item { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:7px 8px; font-size:12px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-activity-item .meta { color:var(--dsw-alias-label-secondary); font-size:11px; margin-bottom:2px; }
      .sm-log { display:flex; flex-direction:column; gap:6px; max-height:300px; overflow:auto; }
      .sm-msg { border-left:2px solid var(--dsw-alias-border-l2); padding:3px 0 3px 8px; font-size:12px; line-height:1.5; overflow-wrap:anywhere; }
      .sm-msg.agent { border-left-color:var(--dsw-alias-brand-primary); }
      .sm-task-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-task-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-task-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-task-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-task-view-toggle { display:inline-flex; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); }
      .sm-task-view-toggle button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-task-view-toggle button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-task-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-task-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-task-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-task-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-task-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-task-filter span { font-size:12px; }
      .sm-task-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-task-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-task-page-search { flex:0 1 260px; min-width:180px; }
      .sm-task-worklist { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; }
      .sm-task-create-grid { display:grid; grid-template-columns:minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr); gap:10px; }
      .sm-task-deps { display:flex; flex-wrap:wrap; gap:6px 12px; max-height:120px; overflow:auto; padding:8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-task-create-actions { flex-wrap:wrap; align-items:center; }
      .sm-task-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:34px 16px; border:1px dashed var(--dsw-alias-border-l1); border-radius:12px; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-task-empty-title { font-size:14px; font-weight:650; color:var(--dsw-alias-label-primary); }
      .sm-health-list { display:flex; flex-direction:column; gap:6px; }
      .sm-health-row { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:8px 10px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, var(--dsw-alias-border-l1)); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); min-width:0; }
      .sm-health-main { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .sm-health-main strong { font-size:12px; overflow-wrap:anywhere; }
      .sm-health-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-health { margin-top:2px; padding:7px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, var(--dsw-alias-border-l1)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-superseded { margin-top:2px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 26%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-task-role { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, var(--dsw-alias-border-l1)); border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.5; }
      .sm-task-role strong { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-task-reports { display:flex; flex-direction:column; gap:6px; padding:7px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--dsw-alias-border-l1)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, transparent); }
      .sm-task-reports > summary { cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:11px; font-weight:600; list-style:none; }
      .sm-task-reports > summary::-webkit-details-marker { display:none; }
      .sm-task-reports > summary::before { content:'▸'; display:inline-block; margin-right:5px; transition:transform .15s ease; }
      .sm-task-reports[open] > summary::before { transform:rotate(90deg); }
      .sm-task-report-list { display:flex; flex-direction:column; gap:6px; }
      .sm-task-report { padding:6px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent); }
      .sm-task-report-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; color:var(--dsw-alias-label-secondary); font-size:10.5px; line-height:1.5; }
      .sm-task-report-head strong { color:var(--dsw-alias-label-primary); font-weight:600; }
      .sm-task-report-text { margin-top:3px; color:var(--dsw-alias-label-primary); font-size:11.5px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-board { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:10px; align-items:start; }
      .sm-column { display:flex; flex-direction:column; gap:8px; min-width:0; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 16%, transparent); }
      .sm-column-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .sm-column-title { font-size:12px; font-weight:650; color:var(--dsw-alias-label-secondary); letter-spacing:.03em; }
      .sm-column-list { display:flex; flex-direction:column; gap:8px; }
      .sm-column-empty { padding:16px 8px; text-align:center; font-size:11px; color:var(--dsw-alias-label-secondary); border:1px dashed var(--dsw-alias-border-l1); border-radius:8px; }
      .sm-task { display:flex; flex-direction:column; gap:8px; }
      .sm-task-title { font-weight:650; font-size:13px; line-height:1.4; overflow-wrap:anywhere; }
      .sm-task-desc { font-size:12px; line-height:1.5; white-space:pre-wrap; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-subtasks { display:flex; flex-direction:column; gap:6px; margin-top:2px; padding-top:8px; border-top:1px dashed var(--dsw-alias-border-l1); }
      .sm-subtask { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 28%, transparent); min-width:0; }
      .sm-subtask-main { min-width:0; display:flex; flex-direction:column; gap:3px; }
      .sm-subtask-title { font-size:12px; font-weight:650; overflow-wrap:anywhere; }
      .sm-subtask-meta { font-size:11px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-split-list { display:flex; flex-direction:column; gap:10px; max-height:52vh; overflow:auto; padding-right:2px; }
      .sm-split-row { display:flex; flex-direction:column; gap:8px; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 26%, transparent); }
      .sm-split-index { font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-divider { border:0; border-top:1px solid var(--dsw-alias-border-l1); margin:4px 0; }
      .sm-graph-layout { display:grid; grid-template-columns:minmax(0, 2fr) minmax(260px, 1fr); gap:12px; align-items:start; }
      .sm-graph { width:100%; height:auto; display:block; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:12px; }
      .sm-graph .edge { stroke:var(--dsw-alias-border-l2); stroke-width:1.5; fill:none; }
      .sm-graph .edge.auto { stroke:var(--dsw-alias-brand-primary); stroke-dasharray:5 5; }
      .sm-graph .node { cursor:pointer; }
      .sm-graph .node circle { fill:var(--dsw-alias-bg-layer-2); stroke:var(--dsw-alias-border-l2); stroke-width:1.5; }
      .sm-graph .node.primary circle { stroke:var(--dsw-alias-brand-primary); stroke-width:2.5; }
      .sm-graph .node.held circle { stroke:var(--dsw-alias-state-warn-primary); stroke-width:2; }
      .sm-graph .node.selected circle { fill:var(--dsw-alias-bg-overlay); }
      .sm-graph text { fill:var(--dsw-alias-label-primary); font-size:12px; }
      .sm-graph .node .sub { fill:var(--dsw-alias-label-secondary); font-size:10px; }
      .sm-graph .node.unbound circle { stroke-dasharray:4 4; }
      .sm-relation-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-relation-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-relation-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-relation-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-relation-stats { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-stats strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-relation-directory { display:flex; flex-direction:column; gap:10px; }
      .sm-relation-directory-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-relation-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-relation-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-relation-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-relation-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-relation-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-relation-filter span { font-size:12px; }
      .sm-relation-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-relation-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-relation-search { flex:0 1 280px; min-width:180px; }
      .sm-relation-seat-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px; align-items:start; }
      .sm-relation-seat { display:flex; align-items:flex-start; gap:10px; width:100%; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); color:inherit; text-align:left; font:inherit; cursor:pointer; }
      .sm-relation-seat:hover { border-color:var(--dsw-alias-border-l2); }
      .sm-relation-seat.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .sm-relation-seat-avatar { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:30px; height:30px; border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color:var(--dsw-alias-brand-primary); font-size:13px; font-weight:700; }
      .sm-relation-seat-avatar.held { background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); color:var(--dsw-alias-state-warn-primary); }
      .sm-relation-seat-main { display:flex; flex-direction:column; gap:4px; flex:1 1 auto; min-width:0; }
      .sm-relation-seat-title { font-size:13px; font-weight:650; line-height:1.35; overflow-wrap:anywhere; }
      .sm-relation-seat-pills { display:flex; align-items:center; gap:4px; flex-wrap:wrap; }
      .sm-relation-seat-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-relation-seat-persona { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
      .sm-relation-empty { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:14px 10px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-relation-layout { display:grid; grid-template-columns:minmax(0, 2fr) minmax(260px, 1fr); gap:12px; align-items:start; }
      .sm-relation-graph-panel, .sm-relation-inspector { min-width:0; }
      .sm-relation-graph-scroll { overflow:auto; }
      .sm-relation-graph-scroll .sm-graph { min-width:0; }
      .sm-relation-legend { display:flex; align-items:center; justify-content:flex-end; gap:6px 10px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-legend-item { display:inline-flex; align-items:center; gap:5px; white-space:nowrap; }
      .sm-relation-legend-dot { width:9px; height:9px; border-radius:50%; border:2px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }
      .sm-relation-legend-dot.primary { border-color:var(--dsw-alias-brand-primary); }
      .sm-relation-legend-dot.member { border-color:var(--dsw-alias-border-l2); }
      .sm-relation-legend-dot.unbound { border-style:dashed; }
      .sm-relation-legend-dot.held { border-color:var(--dsw-alias-state-warn-primary); }
      .sm-relation-inspector-pills { display:flex; align-items:center; gap:5px; flex-wrap:wrap; justify-content:flex-end; }
      .sm-relation-facts { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:8px; }
      .sm-relation-fact { display:flex; flex-direction:column; gap:3px; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-relation-fact span { font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-relation-fact strong { font-size:12px; font-weight:650; overflow-wrap:anywhere; }
      .sm-relation-persona, .sm-relation-binding { display:flex; flex-direction:column; gap:5px; margin-top:10px; }
      .sm-relation-persona-text { font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); }
      .sm-relation-session { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11px; line-height:1.45; overflow-wrap:anywhere; padding:7px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); }
      .sm-relation-messages { margin-top:8px; }
      .sm-relation-message-empty { padding:12px 0; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-modal-backdrop { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:24px; background:color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent); }
      .sm-modal { width:min(620px, 100%); max-height:min(760px, 90vh); overflow:auto; background:var(--dsw-alias-bg-overlay); border:1px solid var(--dsw-alias-border-l2); border-radius:14px; padding:18px; display:flex; flex-direction:column; gap:12px; }
      .sm-modal-head { display:flex; align-items:center; justify-content:space-between; gap:10px; }
      .sm-upgrade-body { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .sm-upgrade-sha { word-break:break-all; }
      .sm-upgrade-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .sm-upgrade-progress { display:flex; align-items:flex-start; gap:10px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); border-radius:10px; padding:10px 12px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, var(--dsw-alias-bg-layer-1)); }
      .sm-upgrade-progress .sm-hint { margin-top:3px; }
      .sm-upgrade-spinner { width:16px; height:16px; margin-top:2px; flex:0 0 auto; border-radius:50%; border:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); border-top-color:var(--dsw-alias-brand-primary); animation:sm-upgrade-spin .8s linear infinite; }
      @keyframes sm-upgrade-spin { to { transform:rotate(360deg); } }
      .sm-doc { display:flex; flex-direction:column; gap:8px; }
      .sm-doc-list { display:flex; flex-direction:column; gap:8px; }
      .sm-doc-rev { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 0; border-top:1px solid var(--dsw-alias-border-l1); font-size:12px; }
      .sm-docs-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; align-items:start; }
      .sm-doc-toolbar { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 30%, transparent); }
      .sm-doc-toolbar-copy { display:flex; flex-direction:column; gap:3px; flex:1 1 420px; min-width:0; }
      .sm-doc-toolbar-title { font-size:16px; font-weight:680; letter-spacing:.01em; }
      .sm-doc-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; }
      .sm-doc-publish-tabs { display:inline-flex; flex-wrap:wrap; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 35%, transparent); margin-bottom:10px; }
      .sm-doc-publish-tabs button { appearance:none; border:0; border-radius:6px; padding:5px 10px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-doc-publish-tabs button.active { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); box-shadow:0 1px 2px color-mix(in srgb, var(--dsw-alias-bg-base) 30%, transparent); }
      .sm-doc-publish-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px; }
      .sm-doc-controls { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .sm-doc-filters { display:flex; flex-wrap:wrap; gap:6px; min-width:0; }
      .sm-doc-filter { display:inline-flex; align-items:center; gap:6px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
      .sm-doc-filter:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
      .sm-doc-filter.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color:var(--dsw-alias-label-primary); }
      .sm-doc-filter span { font-size:12px; }
      .sm-doc-filter strong { min-width:18px; padding:1px 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent); font-size:11px; font-weight:650; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-doc-filter.active strong { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
      .sm-doc-search { flex:0 1 280px; min-width:180px; }
      .sm-doc-layout { display:grid; grid-template-columns:minmax(280px, .75fr) minmax(0, 1.4fr); gap:12px; align-items:start; }
      .sm-doc-library, .sm-doc-detail { min-width:0; }
      .sm-doc-library-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
      .sm-doc-item { display:flex; align-items:flex-start; gap:10px; width:100%; padding:10px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); color:inherit; text-align:left; font:inherit; cursor:pointer; }
      .sm-doc-item:hover { border-color:var(--dsw-alias-border-l2); }
      .sm-doc-item.active { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 42%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .sm-doc-icon { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:28px; height:28px; border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color:var(--dsw-alias-brand-primary); font-size:12px; font-weight:700; }
      .sm-doc-icon.withdrawn { background:color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color:var(--dsw-alias-label-secondary); }
      .sm-doc-item-main { display:flex; flex-direction:column; gap:3px; flex:1 1 auto; min-width:0; }
      .sm-doc-item-title { font-size:13px; font-weight:650; line-height:1.4; overflow-wrap:anywhere; }
      .sm-doc-item-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-doc-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
      .sm-doc-detail-title-wrap { display:flex; flex-direction:column; gap:6px; flex:1 1 320px; min-width:0; }
      .sm-doc-detail-title { font-size:18px; font-weight:680; line-height:1.35; overflow-wrap:anywhere; }
      .sm-doc-detail-meta { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-doc-detail-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px; flex-wrap:wrap; }
      .sm-doc-withdrawn-note { margin-top:12px; padding:8px 10px; border-left:2px solid color-mix(in srgb, var(--sm-accent-orange) 70%, var(--dsw-alias-border-l2)); border-radius:0 8px 8px 0; background:color-mix(in srgb, var(--sm-accent-orange) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.45; }
      .sm-doc-revisions-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:14px; padding-top:12px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-doc-revisions { display:flex; flex-direction:column; }
      .sm-doc-rev-main { display:flex; align-items:center; gap:8px; min-width:0; }
      .sm-doc-version { flex:0 0 auto; padding:2px 6px; border-radius:6px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); font-size:11px; font-weight:650; color:var(--dsw-alias-label-secondary); }
      .sm-doc-rev-copy { color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-doc-rev-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; flex:0 0 auto; }
      .sm-doc-rev.is-withdrawn { opacity:.62; }
      .sm-doc-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; padding:34px 16px; border:1px dashed var(--dsw-alias-border-l1); border-radius:12px; text-align:center; color:var(--dsw-alias-label-secondary); }
      .sm-doc-empty-title { font-size:14px; font-weight:650; color:var(--dsw-alias-label-primary); }
      .sm-toast { position:fixed; right:24px; bottom:24px; z-index:1100; max-width:min(480px, 90vw); }
      .sm-empty { padding:26px 16px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; }
      .sm-check-label { display:flex; gap:6px; align-items:center; font-size:12px; color:var(--dsw-alias-label-secondary); }
      .sm-kv { display:grid; grid-template-columns:minmax(80px, 0.5fr) minmax(0, 1fr); gap:5px 10px; font-size:12px; }
      .sm-kv dt { color:var(--dsw-alias-label-secondary); }
      .sm-kv dd { margin:0; overflow-wrap:anywhere; }
      .sm-collab-list { display:flex; flex-direction:column; gap:8px; }
      .sm-collab-item { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; padding:9px 10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 24%, transparent); min-width:0; }
      .sm-collab-route { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:600; }
      .sm-collab-text { margin-top:5px; font-size:12px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
      .sm-collab-meta { margin-top:5px; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-task-counts { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:6px; }
      .sm-task-count { display:flex; flex-direction:column; gap:2px; padding:8px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-task-count strong { font-size:16px; line-height:1.1; }
      .sm-task-count span { font-size:10px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-mini-tasks { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
      .sm-mini-task { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; font-size:12px; min-width:0; }
      .sm-mini-task > span:first-child { overflow-wrap:anywhere; }
      .sm-event-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-event-search { width:min(240px, 100%); }
      .sm-event-count { font-size:12px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-filter-tabs { display:flex; flex-wrap:wrap; gap:3px; padding:3px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-base); }
      .sm-filter-tab { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:5px 9px; border-radius:6px; font:inherit; font-size:12px; cursor:pointer; }
      .sm-filter-tab.active { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-event-layout { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1.15fr); gap:12px; margin-top:10px; min-width:0; }
      .sm-event-list { display:flex; flex-direction:column; gap:4px; max-height:460px; overflow:auto; padding-right:3px; }
      .sm-event-item { box-sizing:border-box; display:flex; flex-direction:column; gap:4px; width:100%; min-width:0; border:1px solid transparent; border-bottom-color:var(--dsw-alias-border-l1); background:transparent; color:inherit; font:inherit; text-align:left; border-radius:8px; padding:8px; cursor:pointer; }
      .sm-event-item:hover { background:var(--dsw-alias-bg-layer-2); }
      .sm-event-item.selected { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-layer-2)); }
      .sm-event-route { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:600; }
      .sm-event-text { font-size:12px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      .sm-event-meta { display:flex; justify-content:space-between; gap:8px; font-size:11px; color:var(--dsw-alias-label-secondary); flex-wrap:wrap; }
      .sm-event-detail { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 36%, var(--dsw-alias-bg-layer-1)); padding:12px; min-height:220px; max-height:460px; overflow:auto; min-width:0; }
      .sm-event-detail-text { margin:10px 0; font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; }
      .sm-evidence-list { display:flex; flex-direction:column; gap:6px; margin-top:8px; }
      .sm-evidence-item { display:flex; align-items:flex-start; gap:8px; font-size:12px; line-height:1.45; }
      .sm-evidence-dot { flex:0 0 auto; width:6px; height:6px; margin-top:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent); }
      .sm-evidence-meta { color:var(--dsw-alias-label-secondary); font-size:11px; }
      .sm-event-empty { min-height:180px; display:flex; align-items:center; justify-content:center; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; padding:16px; }
      .sm-network-summary { display:flex; flex-wrap:wrap; align-items:center; gap:5px 9px; margin-bottom:10px; font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
      .sm-network-summary b { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-network-summary .sep { color:var(--dsw-alias-border-l2); }
      .sm-network { position:relative; display:flex; flex-direction:column; align-items:stretch; min-width:0; padding:2px 0 4px; }
      .sm-network-root { display:flex; justify-content:center; }
      .sm-network-root > .sm-node, .sm-network-root > .sm-node-placeholder { width:min(360px, 100%); }
      .sm-network-trunk { width:2px; height:18px; margin:0 auto; border-radius:2px; background:linear-gradient(180deg, color-mix(in srgb, var(--sm-accent-purple) 45%, var(--dsw-alias-border-l2)), var(--dsw-alias-border-l2)); }
      .sm-network-members { position:relative; display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; padding-top:16px; }
      .sm-network-members::before { content:""; position:absolute; top:7px; left:9%; right:9%; height:1px; background:var(--dsw-alias-border-l2); opacity:.65; }
      .sm-network-members > .sm-node::before { content:""; position:absolute; top:-9px; left:50%; width:1px; height:9px; background:var(--dsw-alias-border-l2); opacity:.7; }
      .sm-node { position:relative; box-sizing:border-box; display:flex; flex-direction:column; gap:6px; width:100%; min-width:0; padding:10px 11px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 36%, var(--dsw-alias-bg-layer-1)); color:inherit; font:inherit; text-align:left; cursor:pointer; transition:border-color .15s ease, background .15s ease, box-shadow .15s ease; }
      .sm-node:hover { border-color:color-mix(in srgb, var(--sm-accent-purple) 28%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 58%, var(--dsw-alias-bg-layer-1)); }
      .sm-node.primary { border-color:color-mix(in srgb, var(--sm-accent-purple) 34%, var(--dsw-alias-border-l1)); }
      .sm-node.selected { border-color:color-mix(in srgb, var(--sm-accent-purple) 62%, var(--dsw-alias-border-l2)); box-shadow:0 0 0 1px color-mix(in srgb, var(--sm-accent-purple) 32%, transparent), 0 0 20px color-mix(in srgb, var(--sm-accent-purple) 9%, transparent); background:linear-gradient(180deg, color-mix(in srgb, var(--sm-accent-purple) 7%, var(--dsw-alias-bg-layer-1)), color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, var(--dsw-alias-bg-layer-1))); }
      .sm-node.unbound { border-style:dashed; }
      .sm-node-placeholder { box-sizing:border-box; display:flex; flex-direction:column; gap:4px; padding:10px 11px; border:1px dashed var(--dsw-alias-border-l2); border-radius:12px; background:transparent; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .sm-node-placeholder strong { color:var(--dsw-alias-label-primary); font-size:13px; }
      .sm-node-head { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-node-avatar, .sm-lane-avatar, .sm-event-avatar, .sm-participant-avatar, .sm-agent-avatar { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; border-radius:50%; font-weight:700; color:var(--sm-accent-purple); background:color-mix(in srgb, var(--sm-accent-purple) 13%, var(--dsw-alias-bg-layer-2)); border:1px solid color-mix(in srgb, var(--sm-accent-purple) 30%, var(--dsw-alias-border-l1)); }
      .sm-node-avatar { width:26px; height:26px; font-size:11px; }
      .sm-lane-avatar { width:24px; height:24px; font-size:10px; }
      .sm-event-avatar { width:24px; height:24px; font-size:10px; }
      .sm-participant-avatar { width:32px; height:32px; font-size:12px; }
      .sm-agent-avatar { width:32px; height:32px; font-size:12px; }
      .sm-avatar-blue { color:var(--sm-accent-blue); background:color-mix(in srgb, var(--sm-accent-blue) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-blue) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-green { color:var(--sm-accent-green); background:color-mix(in srgb, var(--sm-accent-green) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-green) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-cyan { color:var(--sm-accent-cyan); background:color-mix(in srgb, var(--sm-accent-cyan) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-cyan) 30%, var(--dsw-alias-border-l1)); }
      .sm-avatar-orange { color:var(--sm-accent-orange); background:color-mix(in srgb, var(--sm-accent-orange) 13%, var(--dsw-alias-bg-layer-2)); border-color:color-mix(in srgb, var(--sm-accent-orange) 30%, var(--dsw-alias-border-l1)); }
      .sm-node-name { min-width:0; font-size:12px; font-weight:670; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-node-tag { margin-left:auto; flex:0 0 auto; }
      .sm-node-state { display:inline-flex; align-items:center; gap:4px; flex:0 0 auto; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-state i { width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-border-l2); }
      .sm-node-state.live i { background:var(--sm-accent-green); box-shadow:0 0 0 3px color-mix(in srgb, var(--sm-accent-green) 16%, transparent); }
      .sm-node-sub { display:flex; justify-content:space-between; gap:6px; flex-wrap:wrap; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-sub .sm-mono { font-size:10px; }
      .sm-node-usage { display:flex; height:5px; border-radius:999px; overflow:hidden; background:color-mix(in srgb, var(--dsw-alias-border-l2) 50%, transparent); }
      .sm-node-usage > span { display:block; min-width:0; height:100%; }
      .sm-node-usage .uncached { background:var(--sm-accent-purple); }
      .sm-node-usage .cache-read { background:var(--sm-accent-blue); }
      .sm-node-usage .cache-write { background:var(--sm-accent-green); }
      .sm-node-usage .output { background:var(--sm-accent-orange); }
      .sm-node-foot { display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-node-foot strong { color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-usage-legend { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; margin-top:10px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-usage-legend span { display:inline-flex; align-items:center; gap:4px; }
      .sm-usage-legend i { display:inline-block; width:7px; height:7px; border-radius:50%; }
      .sm-usage-legend .uncached { background:var(--sm-accent-purple); }
      .sm-usage-legend .cache-read { background:var(--sm-accent-blue); }
      .sm-usage-legend .cache-write { background:var(--sm-accent-green); }
      .sm-usage-legend .output { background:var(--sm-accent-orange); }
      .sm-agent-detail { margin-top:12px; padding-top:11px; border-top:1px solid var(--dsw-alias-border-l1); display:flex; flex-direction:column; gap:8px; min-width:0; }
      .sm-agent-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-agent-detail-id { display:flex; align-items:center; gap:8px; min-width:0; }
      .sm-agent-detail-name { font-size:13px; font-weight:670; display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-agent-detail-meta { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); }
      .sm-agent-detail .sm-actions { margin-top:0; }
      .sm-timeline-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
      .sm-timeline-search { width:min(210px, 100%); }
      .sm-timeline-toggle { display:flex; gap:2px; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); }
      .sm-timeline-toggle button { border:0; background:transparent; color:var(--dsw-alias-label-secondary); padding:4px 8px; border-radius:6px; font:inherit; font-size:11px; cursor:pointer; }
      .sm-timeline-toggle button.active { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); font-weight:650; }
      .sm-timeline { display:flex; flex-direction:column; gap:0; min-width:0; }
      .sm-timeline-grid { display:grid; grid-template-columns:minmax(108px, .42fr) minmax(0, 1fr); column-gap:8px; row-gap:0; align-items:stretch; min-width:0; }
      .sm-timeline-axis { display:flex; justify-content:space-between; gap:8px; padding:0 2px 5px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-timeline-axis-label { padding:0 0 5px; }
      .sm-lane-label { display:flex; align-items:center; gap:7px; min-width:0; padding:6px 2px; border-top:1px solid var(--dsw-alias-border-l1); }
      .sm-lane-text { min-width:0; display:flex; flex-direction:column; gap:2px; }
      .sm-lane-name { font-size:12px; font-weight:650; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:flex; align-items:center; gap:5px; }
      .sm-lane-name .sm-pill { padding:1px 5px; font-size:10px; }
      .sm-lane-sub { font-size:10px; color:var(--dsw-alias-label-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .sm-lane-track { position:relative; min-height:46px; border-top:1px solid var(--dsw-alias-border-l1); background-image:linear-gradient(to right, color-mix(in srgb, var(--dsw-alias-border-l1) 75%, transparent) 1px, transparent 1px); background-size:25% 100%; }
      .sm-timeline-marker { --marker-color:var(--sm-accent-blue); position:absolute; top:50%; transform:translate(-50%, -50%); width:11px; height:11px; padding:0; border-radius:4px; border:2px solid var(--marker-color); background:var(--marker-color); cursor:pointer; z-index:1; box-sizing:border-box; transition:transform .12s ease, box-shadow .12s ease; }
      .sm-timeline-marker.source { background:var(--marker-color); }
      .sm-timeline-marker.target { background:var(--dsw-alias-bg-layer-1); }
      .sm-timeline-marker[data-kind="delegate"] { --marker-color:var(--sm-accent-purple); }
      .sm-timeline-marker[data-kind="report"] { --marker-color:var(--sm-accent-green); }
      .sm-timeline-marker[data-kind="message"] { --marker-color:var(--sm-accent-blue); }
      .sm-timeline-marker:hover { transform:translate(-50%, -50%) scale(1.25); z-index:2; }
      .sm-timeline-marker.selected { box-shadow:0 0 0 3px color-mix(in srgb, var(--marker-color) 28%, transparent); }
      .sm-timeline-legend { display:flex; flex-wrap:wrap; gap:4px 10px; margin-top:8px; font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-timeline-legend span { display:inline-flex; align-items:center; gap:4px; }
      .sm-timeline-legend i { width:8px; height:8px; border-radius:2px; border:2px solid var(--sm-accent-blue); background:var(--sm-accent-blue); }
      .sm-timeline-legend .delegate { border-color:var(--sm-accent-purple); background:var(--sm-accent-purple); }
      .sm-timeline-legend .report { border-color:var(--sm-accent-green); background:var(--sm-accent-green); }
      .sm-timeline-empty { padding:20px 8px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; }
      .sm-task-panel-toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
      .sm-task-search { width:min(190px, 100%); }
      .sm-task-list { display:flex; flex-direction:column; gap:6px; }
      .sm-task-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); min-width:0; }
      .sm-task-row-main { min-width:0; display:flex; flex-direction:column; gap:3px; }
      .sm-task-row-title { font-size:12px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-task-row-meta { font-size:10px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-task-row-pills { display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end; flex:0 0 auto; }
      .sm-task-panel-empty { padding:18px 10px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:12px; border:1px dashed var(--dsw-alias-border-l1); border-radius:10px; }
      .sm-event-secondary { display:flex; align-items:center; gap:6px; flex:0 0 auto; flex-wrap:nowrap; }
      .sm-event-source { width:auto; min-width:86px; padding:6px 8px; font-size:12px; }
      .sm-event-secondary .sm-event-search { flex:0 1 230px; width:230px; max-width:100%; }
      .sm-event-item-head { display:flex; align-items:center; gap:6px; min-width:0; }
      .sm-event-item-head .sm-event-route { flex:1 1 auto; }
      .sm-event-item-head .sm-pill { flex:0 0 auto; }
      .sm-event-detail-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
      .sm-event-detail-type { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
      .sm-event-detail-meta { margin-top:4px; font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.4; overflow-wrap:anywhere; }
      .sm-participants { display:grid; grid-template-columns:minmax(0, 1fr) auto minmax(0, 1fr); gap:8px; align-items:center; margin-top:10px; }
      .sm-participant { display:flex; align-items:center; gap:8px; min-width:0; padding:9px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 22%, transparent); }
      .sm-participant.source { border-color:color-mix(in srgb, var(--sm-accent-green) 38%, var(--dsw-alias-border-l1)); }
      .sm-participant.target { border-color:color-mix(in srgb, var(--sm-accent-blue) 38%, var(--dsw-alias-border-l1)); }
      .sm-participant-text { min-width:0; }
      .sm-participant-role { font-size:10px; color:var(--dsw-alias-label-secondary); }
      .sm-participant-name { font-size:12px; font-weight:650; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-participant-sub { font-size:10px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .sm-participant-arrow { color:var(--dsw-alias-label-secondary); font-size:15px; }
      .sm-event-notice { margin-top:10px; border-left:2px solid color-mix(in srgb, var(--sm-accent-orange) 70%, var(--dsw-alias-border-l2)); border-radius:0 8px 8px 0; padding:7px 9px; background:color-mix(in srgb, var(--sm-accent-orange) 7%, transparent); color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.45; }
      .sm-event-outcome { display:flex; align-items:center; gap:7px; margin-top:10px; font-size:12px; }
      .sm-event-outcome .sm-evidence-dot { margin-top:0; }
      .sm-event-id { font-size:11px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .sm-attention { display:flex; flex-direction:column; gap:10px; }
      .sm-queue-stats { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:6px; }
      .sm-queue-body { display:flex; flex-direction:column; gap:10px; }
      .sm-queue-groups { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .sm-queue-group { min-width:0; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 18%, transparent); overflow:hidden; }
      .sm-queue-group-head { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:9px 11px; border-bottom:1px solid var(--dsw-alias-border-l1); }
      .sm-queue-target { display:flex; align-items:center; gap:9px; min-width:0; }
      .sm-queue-target-name { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12px; font-weight:650; }
      .sm-queue-target-sub { margin-top:2px; font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.4; overflow-wrap:anywhere; }
      .sm-queue-items { display:flex; flex-direction:column; min-width:0; }
      .sm-queue-item { display:flex; gap:10px; min-width:0; padding:10px 11px; }
      .sm-queue-item + .sm-queue-item { border-top:1px dashed var(--dsw-alias-border-l1); }
      .sm-queue-item-rail { flex:0 0 auto; padding-top:1px; }
      .sm-queue-order { display:inline-flex; align-items:center; justify-content:center; min-width:28px; padding:2px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; background:var(--dsw-alias-bg-layer-1); font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-item.frozen .sm-queue-order { border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l2)); color:var(--dsw-alias-state-warn-primary); }
      .sm-queue-item-main { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:7px; }
      .sm-queue-item-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-queue-item-meta { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-dot { opacity:.6; }
      .sm-queue-item-pills { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .sm-queue-item-pills .sm-pill { font-size:11px; padding:1px 7px; }
      .sm-queue-release { padding:5px 10px; font-size:12px; }
      .sm-queue-text { font-size:12px; line-height:1.55; white-space:pre-wrap; overflow-wrap:anywhere; text-align:left; }
      .sm-queue-text:not(.expanded) { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:4; line-clamp:4; overflow:hidden; }
      .sm-queue-item-foot { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .sm-queue-toggle { appearance:none; border:0; background:transparent; padding:0; color:var(--dsw-alias-brand-primary); font:inherit; font-size:11px; cursor:pointer; }
      .sm-queue-toggle:hover { text-decoration:underline; }
      .sm-queue-order-note { font-size:11px; color:var(--dsw-alias-label-secondary); }
      .sm-queue-more { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .sm-queue-note { border-left:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l1)); border-radius:0 8px 8px 0; padding:8px 10px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); font-size:11px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
      .sm-queue-note.warn { border-left-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 70%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); }
      @media (max-width:1000px) {
        .sm-pane-grid, .sm-graph-layout, .sm-dashboard-grid, .sm-event-layout, .sm-docs-grid { grid-template-columns:1fr; }
        .sm-config-layout { grid-template-columns:1fr; }
        .sm-config-side { position:static; }
        .sm-config-fields { grid-template-columns:1fr; }
        .sm-board { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-task-worklist { grid-template-columns:1fr; }
        .sm-doc-layout { grid-template-columns:1fr; }
        .sm-relation-layout { grid-template-columns:1fr; }
        .sm-metrics { flex-basis:100%; max-width:none; }
      }
      @media (max-width:760px) {
        .sm-root { padding:14px 10px 40px; }
        .sm-config-toolbar { flex-direction:column; }
        .sm-config-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-config-nav { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-task-toolbar { flex-direction:column; }
        .sm-task-toolbar-copy { flex:0 0 auto; }
        .sm-task-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-task-create-grid { grid-template-columns:1fr; }
        .sm-task-page-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-doc-toolbar { flex-direction:column; }
        .sm-doc-toolbar-copy { flex:0 0 auto; }
        .sm-doc-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-doc-publish-grid { grid-template-columns:1fr; }
        .sm-doc-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-doc-detail-actions { justify-content:flex-start; }
        .sm-doc-rev { align-items:flex-start; }
        .sm-doc-rev-actions { width:100%; }
        .sm-relation-toolbar { flex-direction:column; }
        .sm-relation-toolbar-copy { flex:0 0 auto; }
        .sm-relation-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-relation-legend { justify-content:flex-start; }
        .sm-relation-search { flex:1 1 100%; min-width:0; max-width:none; }
        .sm-relation-graph-scroll .sm-graph { min-width:620px; }
        .sm-relation-facts { grid-template-columns:1fr; }
        .sm-relation-inspector-pills { justify-content:flex-start; }
        .sm-monitor-toolbar { flex-direction:column; }
        .sm-monitor-toolbar-copy { flex:0 0 auto; }
        .sm-monitor-toolbar-actions { width:100%; justify-content:flex-start; }
        .sm-monitor-mode-toggle { flex:1 1 100%; }
        .sm-monitor-mode-toggle button { flex:1 1 auto; }
        .sm-queue-stats { justify-content:flex-start; }
        .sm-queue-item { gap:8px; padding:9px; }
        .sm-shell { gap:12px; }
        .sm-card { padding:12px; border-radius:10px; }
        .sm-title { font-size:20px; }
        .sm-mark { width:30px; height:30px; }
        .sm-pane-grid { gap:10px; }
        .sm-pane { min-height:0; }
        .sm-pane-head { flex-wrap:wrap; }
        .sm-pane-head > .sm-row { width:100%; }
        .sm-activity, .sm-log { max-height:220px; }
        .sm-seat-grid, .sm-seat-grid > .sm-card { min-width:0; }
        .sm-seat-grid { grid-template-columns:1fr; }
        .sm-metrics { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        .sm-btn { min-height:40px; padding:8px 10px; }
        .sm-input, .sm-textarea, .sm-select { font-size:16px; min-height:40px; }
        .sm-inline-form { align-items:stretch; }
        .sm-inline-form .sm-field { flex-basis:100%; }
        .sm-card-head { flex-wrap:wrap; }
        .sm-toolbar { align-items:stretch; }
        .sm-nav { width:100%; }
        .sm-tabs { flex:1 1 auto; }
        .sm-tab { padding:8px 10px; }
        .sm-panel-head { padding:11px 12px 0; }
        .sm-panel-body { padding:11px 12px 12px; }
        .sm-modal-backdrop { padding:10px; }
        .sm-modal { width:100%; max-height:92vh; padding:14px; border-radius:10px; }
        .sm-toast { right:10px; bottom:10px; }
        .sm-event-list, .sm-event-detail { max-height:300px; }
        .sm-event-search { width:100%; }
        .sm-network-members { grid-template-columns:1fr; }
        .sm-network-members::before, .sm-network-members > .sm-node::before { display:none; }
        .sm-network-members { padding-top:8px; }
        .sm-timeline-grid { grid-template-columns:minmax(96px, .46fr) minmax(0, 1fr); }
        .sm-event-item-head { flex-wrap:wrap; }
        .sm-task-row { align-items:flex-start; }
        .sm-event-secondary { width:100%; flex-wrap:wrap; }
        .sm-event-secondary .sm-event-search { flex:1 1 170px; width:auto; }
      }
      @media (max-width:620px) {
        .sm-board { grid-template-columns:1fr; }
        .sm-root { padding:12px 8px 36px; }
        .sm-actions .sm-btn { flex:1 1 auto; }
        .sm-tab { flex:1 1 auto; }
        .sm-doc-rev { flex-wrap:wrap; }
        .sm-metric-hint { display:none; }
        .sm-task-counts { grid-template-columns:repeat(3, minmax(0, 1fr)); }
        .sm-event-detail { min-height:160px; }
        .sm-event-empty { min-height:130px; }
        .sm-timeline-grid { grid-template-columns:minmax(82px, .5fr) minmax(0, 1fr); }
        .sm-timeline-axis { font-size:9px; }
        .sm-participants { grid-template-columns:1fr; }
        .sm-participant-arrow { display:none; }
        .sm-network-summary { gap:4px 7px; }
        .sm-agent-detail-head { flex-direction:column; }
        .sm-groupbar { padding:8px 9px; }
        .sm-group-select { flex:1 1 100%; max-width:none; min-width:0; }
        .sm-group-project { flex:1 1 100%; }
      }
    `

    const TASK_VIEW_CSS = `
      .stv-root {
        --stv-good:#54c99b; --stv-warn:#e7ad60; --stv-danger:#e77d7d;
        --stv-blue:#62a8ff; --stv-violet:#a184ff;
        --stv-ink:var(--dsw-alias-label-primary);
        --stv-muted:var(--dsw-alias-label-secondary);
        --stv-faint:var(--dsw-alias-label-tertiary);
        --stv-line:var(--dsw-alias-border-l1);
        --stv-line-strong:var(--dsw-alias-border-l2);
        height:100%; min-height:0; overflow:auto; box-sizing:border-box;
        padding:22px clamp(14px, 3.2vw, 32px) 56px;
        color:var(--stv-ink); background:var(--dsw-alias-bg-base);
        font-family:inherit;
      }
      .stv-root *, .stv-root *::before, .stv-root *::after { box-sizing:border-box; }
      .stv-shell { width:100%; max-width:1240px; min-width:0; margin:0 auto; display:flex; flex-direction:column; gap:18px; container:stv / inline-size; }
      .stv-head { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; flex-wrap:wrap; }
      .stv-head-copy { min-width:0; display:flex; flex-direction:column; gap:8px; }
      .stv-eyebrow { display:inline-flex; align-items:center; gap:6px; margin:0; font-size:10px; font-weight:650; letter-spacing:.12em; text-transform:uppercase; color:var(--stv-faint); }
      .stv-eyebrow::before { content:""; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .stv-title-row { display:flex; align-items:center; gap:10px; min-width:0; }
      .stv-mark { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; width:32px; height:32px; border-radius:10px; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-1)); border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, var(--stv-line)); }
      .stv-title { margin:0; font-size:22px; line-height:1.25; font-weight:680; letter-spacing:.01em; overflow-wrap:anywhere; }
      .stv-context { display:flex; align-items:center; gap:6px 10px; flex-wrap:wrap; color:var(--stv-muted); font-size:12px; line-height:1.45; }
      .stv-context-item { display:inline-flex; align-items:center; gap:4px; min-width:0; }
      .stv-context-label { color:var(--stv-faint); }
      .stv-context-value { color:var(--stv-ink); font-weight:600; overflow-wrap:anywhere; }
      .stv-context-sep { width:1px; height:12px; background:var(--stv-line); }
      .stv-context-note { color:var(--stv-faint); font-size:11px; }
      .stv-head-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .stv-btn { border:1px solid var(--stv-line-strong); background:var(--dsw-alias-bg-layer-1); color:var(--stv-ink); border-radius:9px; padding:7px 12px; font:inherit; font-size:12px; font-weight:550; cursor:pointer; line-height:1.2; white-space:nowrap; transition:background .15s ease, border-color .15s ease, color .15s ease; }
      .stv-btn:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2); border-color:var(--dsw-alias-border-l3); }
      .stv-btn:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:2px; }
      .stv-btn:disabled { opacity:.55; cursor:default; }
      .stv-btn.primary { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 44%, var(--stv-line-strong)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); }
      .stv-pill { display:inline-flex; align-items:center; min-height:20px; padding:0 7px; border-radius:999px; border:1px solid transparent; font-size:11px; font-weight:600; line-height:1.2; white-space:nowrap; }
      .stv-pill.neutral { color:var(--stv-muted); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); border-color:var(--stv-line); }
      .stv-pill.brand { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 27%, transparent); }
      .stv-pill.good { color:var(--stv-good); background:color-mix(in srgb, var(--stv-good) 12%, transparent); border-color:color-mix(in srgb, var(--stv-good) 28%, transparent); }
      .stv-pill.warn { color:var(--stv-warn); background:color-mix(in srgb, var(--stv-warn) 12%, transparent); border-color:color-mix(in srgb, var(--stv-warn) 28%, transparent); }
      .stv-pill.error { color:var(--stv-danger); background:color-mix(in srgb, var(--stv-danger) 12%, transparent); border-color:color-mix(in srgb, var(--stv-danger) 28%, transparent); }
      .stv-overview { display:grid; grid-template-columns:minmax(0, 1.04fr) minmax(0, .96fr); gap:12px; align-items:start; min-width:0; }
      .stv-panel { display:flex; flex-direction:column; gap:11px; min-width:0; padding:16px; border:1px solid var(--stv-line); border-radius:16px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 86%, transparent); }
      .stv-role { background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-2) 34%, var(--dsw-alias-bg-layer-1)), color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent)); }
      .stv-role.unbound { border-color:color-mix(in srgb, var(--stv-warn) 35%, var(--stv-line)); }
      .stv-progress-panel { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent); }
      .stv-panel-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-section { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .stv-section-head { display:flex; align-items:baseline; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-section-title { display:flex; align-items:center; gap:7px; margin:0; font-size:13px; font-weight:680; letter-spacing:.02em; }
      .stv-section-note { color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-role-identity { display:flex; align-items:center; gap:7px; flex-wrap:wrap; min-width:0; }
      .stv-role-name { font-size:18px; font-weight:680; line-height:1.25; letter-spacing:.01em; }
      .stv-role-desc { margin:0; color:var(--stv-muted); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
      .stv-role-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; }
      .stv-role-list { display:flex; flex-direction:column; min-width:0; border:1px solid var(--stv-line); border-radius:11px; background:color-mix(in srgb, var(--dsw-alias-bg-base) 24%, transparent); overflow:hidden; }
      .stv-role-task { display:grid; grid-template-columns:minmax(0, 1fr) auto; align-items:center; gap:4px 10px; padding:9px 11px; min-width:0; border-top:1px solid var(--stv-line); }
      .stv-role-task:first-child { border-top:0; }
      .stv-role-task-title { min-width:0; font-size:12.5px; font-weight:600; line-height:1.45; overflow-wrap:anywhere; }
      .stv-role-task-next { grid-column:1 / -1; color:var(--stv-muted); font-size:11px; line-height:1.45; overflow-wrap:anywhere; }
      .stv-stats { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); margin:0; padding:0; }
      .stv-stat { display:flex; flex-direction:column-reverse; gap:3px; min-width:0; padding:0 10px; border-left:1px solid var(--stv-line); }
      .stv-stat:first-child { border-left:0; padding-left:0; }
      .stv-stat-label { color:var(--stv-muted); font-size:11px; line-height:1.25; white-space:nowrap; }
      .stv-stat-value { margin:0; color:var(--stv-ink); font-size:20px; font-weight:680; line-height:1.05; font-variant-numeric:tabular-nums; }
      .stv-stat.zero .stv-stat-value { color:var(--stv-faint); font-weight:600; }
      .stv-stat.warn .stv-stat-value { color:var(--stv-warn); }
      .stv-stat.danger .stv-stat-value { color:var(--stv-danger); }
      .stv-progress { display:flex; flex-direction:column; gap:10px; min-width:0; }
      .stv-progress-top { display:flex; align-items:flex-end; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .stv-progress-figure { font-size:26px; font-weight:680; line-height:1; letter-spacing:-.02em; font-variant-numeric:tabular-nums; }
      .stv-progress-figure span { margin-left:6px; color:var(--stv-muted); font-size:12px; font-weight:450; letter-spacing:0; }
      .stv-progress-note { color:var(--stv-muted); font-size:11px; line-height:1.4; text-align:right; }
      .stv-progress-track { display:flex; width:100%; height:8px; border-radius:999px; overflow:hidden; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 76%, transparent); }
      .stv-progress-seg { height:100%; min-width:0; }
      .stv-progress-seg.done { background:var(--stv-good); }
      .stv-progress-seg.review { background:var(--stv-warn); }
      .stv-progress-seg.progress { background:var(--stv-blue); }
      .stv-progress-seg.blocked { background:var(--stv-danger); }
      .stv-progress-seg.open { background:color-mix(in srgb, var(--stv-muted) 55%, transparent); }
      .stv-counts { display:flex; align-items:center; gap:5px 8px; flex-wrap:wrap; }
      .stv-count { display:inline-flex; align-items:center; gap:4px; color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-count::before { content:""; width:6px; height:6px; border-radius:2px; background:var(--stv-muted); }
      .stv-count.done::before { background:var(--stv-good); }
      .stv-count.review::before { background:var(--stv-warn); }
      .stv-count.progress::before { background:var(--stv-blue); }
      .stv-count.blocked::before { background:var(--stv-danger); }
      .stv-count.open::before { background:color-mix(in srgb, var(--stv-muted) 55%, transparent); }
      .stv-health { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .stv-flow-section { gap:12px; }
      .stv-flow { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); align-items:stretch; min-width:0; border:1px solid var(--stv-line); border-radius:16px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 38%, transparent); overflow:hidden; }
      .stv-stage { display:flex; flex-direction:column; gap:10px; min-width:0; padding:12px; border-left:1px solid var(--stv-line); }
      .stv-stage:first-child { border-left:0; }
      .stv-stage.done { grid-column:1 / -1; border-left:0; border-top:1px solid var(--stv-line); padding-top:10px; padding-bottom:10px; background:color-mix(in srgb, var(--stv-good) 4%, transparent); }
      .stv-stage-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:2px 2px 10px; border-bottom:1px solid var(--stv-line); }
      .stv-stage.done .stv-stage-head { padding:0 2px; border-bottom:0; }
      .stv-stage-toggle { width:100%; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; text-align:left; }
      .stv-stage-toggle:hover:not(:disabled) .stv-stage-toggle-label { color:var(--stv-ink); }
      .stv-stage-toggle:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:3px; border-radius:8px; }
      .stv-stage-toggle:disabled { cursor:default; opacity:.8; }
      .stv-stage-title { display:inline-flex; align-items:center; gap:6px; color:var(--stv-ink); font-size:12px; font-weight:650; }
      .stv-stage-dot { width:6px; height:6px; border-radius:50%; background:var(--stv-muted); flex:0 0 auto; }
      .stv-stage.open .stv-stage-dot { background:color-mix(in srgb, var(--stv-muted) 62%, transparent); }
      .stv-stage.progress .stv-stage-dot { background:var(--stv-blue); }
      .stv-stage.review .stv-stage-dot { background:var(--stv-warn); }
      .stv-stage.done .stv-stage-dot { background:var(--stv-good); }
      .stv-stage-count { display:inline-flex; align-items:center; justify-content:center; min-width:22px; height:19px; padding:0 7px; border-radius:999px; border:1px solid var(--stv-line); background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 68%, transparent); color:var(--stv-muted); font-size:11px; font-weight:550; line-height:1; font-variant-numeric:tabular-nums; }
      .stv-stage-toggle-side { display:inline-flex; align-items:center; gap:7px; color:var(--stv-muted); }
      .stv-stage-toggle-label { font-size:11px; font-weight:550; }
      .stv-chevron { width:6px; height:6px; border-right:1.5px solid currentColor; border-bottom:1.5px solid currentColor; transform:rotate(45deg) translateY(-1px); transition:transform .18s ease; }
      .stv-chevron.open { transform:rotate(225deg) translateY(-1px); }
      .stv-stage-body { display:flex; flex-direction:column; gap:9px; min-width:0; }
      .stv-stage-empty { padding:7px 2px; color:var(--stv-faint); font-size:11.5px; line-height:1.4; }
      .stv-done-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; }
      .stv-terminal { display:flex; flex-direction:column; min-width:0; border:1px solid var(--stv-line); border-radius:14px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 58%, transparent); overflow:hidden; }
      .stv-fold-head { display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%; padding:11px 14px; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; text-align:left; }
      .stv-fold-head:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 42%, transparent); }
      .stv-fold-head:focus-visible { outline:2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent); outline-offset:-2px; }
      .stv-fold-title { display:inline-flex; align-items:center; gap:7px; color:var(--stv-ink); font-size:12px; font-weight:650; }
      .stv-fold-side { display:inline-flex; align-items:center; gap:9px; color:var(--stv-muted); }
      .stv-fold-label { font-size:11px; font-weight:550; }
      .stv-terminal-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; align-items:start; padding:0 14px 14px; }
      .stv-other-dot { width:6px; height:6px; border-radius:50%; background:color-mix(in srgb, var(--stv-muted) 65%, transparent); }
      .stv-card { display:flex; flex-direction:column; gap:6px; min-width:0; padding:11px; border:1px solid var(--stv-line); border-radius:11px; background:var(--dsw-alias-bg-layer-1); }
      .stv-card.current { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 48%, var(--stv-line-strong)); box-shadow:inset 3px 0 0 var(--dsw-alias-brand-primary); }
      .stv-card.terminal { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent); }
      .stv-card-title { min-width:0; color:var(--stv-ink); font-size:13px; font-weight:600; line-height:1.45; overflow-wrap:anywhere; }
      .stv-card-tags { display:flex; align-items:center; justify-content:flex-start; gap:5px; flex-wrap:wrap; }
      .stv-card-meta { display:flex; align-items:center; gap:3px 8px; flex-wrap:wrap; color:var(--stv-muted); font-size:11px; line-height:1.4; }
      .stv-card-meta strong { color:var(--stv-ink); font-weight:550; }
      .stv-card-next { color:var(--stv-muted); font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
      .stv-card-role { display:inline-flex; align-items:center; gap:4px; padding:1px 6px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, var(--stv-line)); border-radius:999px; color:var(--stv-muted); font-size:10.5px; line-height:1.5; }
      .stv-card-role strong { color:var(--stv-ink); font-weight:600; }
      .stv-card-report { padding:6px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, var(--stv-line)); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, transparent); color:var(--stv-muted); font-size:11px; line-height:1.5; overflow-wrap:anywhere; }
      .stv-card-report-label { color:var(--stv-ink); font-weight:600; }
      .stv-card-report-text { margin-top:2px; max-height:6.6em; overflow:auto; white-space:pre-wrap; }
      .stv-card-warn { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
      .stv-empty { display:flex; flex-direction:column; align-items:flex-start; gap:10px; padding:34px 28px; border:1px dashed var(--stv-line-strong); border-radius:18px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 68%, transparent); }
      .stv-empty-icon { display:inline-flex; align-items:center; justify-content:center; width:42px; height:42px; border-radius:12px; color:var(--stv-muted); background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 68%, transparent); border:1px solid var(--stv-line); }
      .stv-empty-title { margin:0; font-size:17px; line-height:1.35; font-weight:650; }
      .stv-empty-copy { max-width:680px; margin:0; color:var(--stv-muted); font-size:12.5px; line-height:1.7; overflow-wrap:anywhere; }
      .stv-empty-actions { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-top:2px; }
      .stv-loading { display:flex; align-items:center; gap:8px; padding:30px 4px; color:var(--stv-muted); font-size:12.5px; }
      .stv-loading-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-brand-primary); animation:stv-pulse 1.4s ease-in-out infinite; }
      @keyframes stv-pulse { 0%, 100% { opacity:.35; transform:scale(.85); } 50% { opacity:1; transform:scale(1); } }
      .stv-banner { padding:8px 10px; border:1px solid color-mix(in srgb, var(--stv-warn) 32%, var(--stv-line)); border-radius:9px; color:var(--stv-muted); background:color-mix(in srgb, var(--stv-warn) 8%, transparent); font-size:12px; line-height:1.5; }
      .stv-banner.error { border-color:color-mix(in srgb, var(--stv-danger) 35%, var(--stv-line)); background:color-mix(in srgb, var(--stv-danger) 8%, transparent); }
      @container stv (max-width:900px) {
        .stv-overview { grid-template-columns:1fr; }
      }
      @container stv (max-width:820px) {
        .stv-flow { grid-template-columns:1fr; }
        .stv-stage { border-left:0; border-top:1px solid var(--stv-line); }
        .stv-stage:first-child { border-top:0; }
        .stv-stage.done { border-top:1px solid var(--stv-line); }
      }
      @container stv (max-width:760px) {
        .stv-done-grid, .stv-terminal-grid { grid-template-columns:1fr; }
      }
      @media (max-width:640px) {
        .stv-root { padding:16px 12px 40px; }
        .stv-title { font-size:19px; }
        .stv-stats { grid-template-columns:repeat(3, minmax(0, 1fr)); row-gap:12px; }
        .stv-stat { padding:0 10px; }
        .stv-stat:nth-child(3n+1) { border-left:0; padding-left:0; }
        .stv-progress-note { text-align:left; }
        .stv-head-actions { width:100%; }
        .stv-role-task { grid-template-columns:1fr; }
        .stv-role-task .stv-pill { justify-self:flex-start; }
        .stv-empty { padding:26px 18px; }
        .stv-context { font-size:11.5px; }
      }
    `

    function Page({ ctx }) {
      const [navigation] = useState(() => takeNavigationMarker())
      const [snapshot, setSnapshot] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(null)
      const [toast, setToast] = useState(null)
      const [busy, setBusy] = useState(null)
      const [wsState, setWsState] = useState('connecting')
      const [tab, setTab] = useState(() => {
        if (navigation?.tab && ['monitor', 'tasks', 'docs', 'graph', 'config'].includes(navigation.tab)) return navigation.tab
        const marker = readHotUpdateMarker()
        return marker?.reopenPanel && ['monitor', 'tasks', 'docs', 'graph', 'config'].includes(marker.tab) ? marker.tab : 'monitor'
      })
      const [monitorMode, setMonitorMode] = useState(() => {
        const marker = readHotUpdateMarker()
        return marker?.reopenPanel && ['overview', 'split', 'focus'].includes(marker.monitorMode) ? marker.monitorMode : 'overview'
      })
      const [selectedSeatId, setSelectedSeatId] = useState(null)
      const [splitSeatIds, setSplitSeatIds] = useState(null)
      const [modal, setModal] = useState(() => navigation?.openGroupCreate
        ? { type: 'group-create', projectPath: navigation.projectPath ?? '' }
        : null)
      const [docView, setDocView] = useState(null)
      const [selectedDocId, setSelectedDocId] = useState(null)
      const [showDocPublish, setShowDocPublish] = useState(false)
      const [docPublishMode, setDocPublishMode] = useState('text')
      const [docQuery, setDocQuery] = useState('')
      const [docStatusFilter, setDocStatusFilter] = useState('all')
      const [relationQuery, setRelationQuery] = useState('')
      const [relationFilter, setRelationFilter] = useState('all')
      const [showCreate, setShowCreate] = useState(false)
      const [eventType, setEventType] = useState('all')
      const [eventSource, setEventSource] = useState('all')
      const [eventSearch, setEventSearch] = useState('')
      const [eventSelectedId, setEventSelectedId] = useState(null)
      const [expandedQueueIds, setExpandedQueueIds] = useState(() => new Set())
      const [queueShowAll, setQueueShowAll] = useState(false)
      const [collabSearch, setCollabSearch] = useState('')
      const [collabOrder, setCollabOrder] = useState('latest')
      const [taskFilter, setTaskFilter] = useState('all')
      const [taskSearch, setTaskSearch] = useState('')
      const [taskView, setTaskView] = useState('list')
      const [taskStatusFilter, setTaskStatusFilter] = useState('all')
      const [taskQuery, setTaskQuery] = useState('')
      const [showTaskCreate, setShowTaskCreate] = useState(false)
      const [upgradeOpen, setUpgradeOpen] = useState(false)
      const [upgradeCheckBusy, setUpgradeCheckBusy] = useState(false)
      const [upgradeStarting, setUpgradeStarting] = useState(false)
      const [upgradeTargetVersion, setUpgradeTargetVersion] = useState(null)
      const [upgradeError, setUpgradeError] = useState(null)
      const [configDraft, setConfigDraft] = useState(null)
      const [configSourceGroup, setConfigSourceGroup] = useState(null)
      const [configSection, setConfigSection] = useState('auto')
      const [groupId, setGroupId] = useState(() => readStoredGroupId())
      const [refreshing, setRefreshing] = useState(false)
      const [hotSwapWaitTarget, setHotSwapWaitTarget] = useState(null)
      const [hotUpdateNeedsReload, setHotUpdateNeedsReload] = useState(false)
      const refreshTimer = useRef(null)
      const groupIdRef = useRef(groupId)
      const tabRef = useRef(tab)
      const monitorModeRef = useRef(monitorMode)
      const refreshState = useRef({ running: false, pending: null, promise: null })
      tabRef.current = tab
      monitorModeRef.current = monitorMode
      const hotUpdateMarker = targetVersion => ({
        targetVersion,
        ownerInstance: CLIENT_INSTANCE,
        startedAt: Date.now(),
        reopenPanel: true,
        tab: tabRef.current,
        monitorMode: monitorModeRef.current,
      })

      const refresh = useCallback((requestedGroupId, options = {}) => {
        const state = refreshState.current
        state.pending = { requestedGroupId, options }
        if (state.running) return state.promise
        state.running = true
        setRefreshing(true)
        state.promise = (async () => {
          try {
            while (state.pending) {
              const job = state.pending
              state.pending = null
              const selected = job.requestedGroupId ?? groupIdRef.current
              const includePanes = job.options?.includePanes
                ?? (tabRef.current === 'monitor' && monitorModeRef.current !== 'overview')
              const timeout = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(30000) : undefined
              const init = timeout ? { signal: timeout } : undefined
              try {
                let body
                try {
                  body = await request(bootstrapPath(selected, includePanes), init)
                } catch (err) {
                  if (err?.code !== 'group_not_found' || !selected) throw err
                  groupIdRef.current = null
                  setGroupId(null)
                  storeGroupId(null)
                  body = await request(bootstrapPath(null, includePanes), init)
                }
                if (selected && groupIdRef.current !== selected) continue
                const resolvedGroupId = body.snapshot?.groupId ?? body.snapshot?.group?.id ?? selected ?? null
                groupIdRef.current = resolvedGroupId
                setGroupId(resolvedGroupId)
                storeGroupId(resolvedGroupId)
                setSnapshot(body.snapshot)
                setError(null)
              } catch (err) {
                if (selected && groupIdRef.current !== selected) continue
                setError(errorText(err))
              } finally {
                setLoading(false)
              }
            }
          } finally {
            state.running = false
            state.promise = null
            setRefreshing(false)
          }
        })()
        return state.promise
      }, [])

      useEffect(() => { void refresh() }, [refresh])

      useEffect(() => {
        if (tab === 'monitor' && monitorMode !== 'overview') void refresh()
      }, [tab, monitorMode, refresh])

      useEffect(() => {
        if (!toast) return undefined
        const handle = setTimeout(() => setToast(null), 4500)
        return () => clearTimeout(handle)
      }, [toast])

      useEffect(() => {
        let disposed = false
        let socket = null
        let retry = 0
        let retryTimer = null
        const connect = () => {
          if (disposed) return
          setWsState(retry === 0 ? 'connecting' : 'reconnecting')
          try { socket = new WebSocket(wsUrl()) } catch { schedule(); return }
          socket.onopen = () => {
            if (disposed) return
            retry = 0
            setWsState('live')
            socket.send(JSON.stringify({ op: 'subscribe', protocol: 1, groupId: groupIdRef.current }))
            void refresh()
          }
          socket.onmessage = event => {
            if (disposed) return
            let message
            try { message = JSON.parse(event.data) } catch { return }
            if (message?.type === 'changed') {
              if (message.groupId && groupIdRef.current && message.groupId !== groupIdRef.current) return
              if (refreshTimer.current) clearTimeout(refreshTimer.current)
              refreshTimer.current = setTimeout(() => { void refresh() }, 90)
            } else if (message?.type === 'pane' && message.sessionId && message.activity) {
              setSnapshot(previous => {
                if (!previous) return previous
                const seat = previous.seats.find(item => item.binding?.sessionId === message.sessionId)
                if (!seat?.binding) return previous
                const panes = [...(previous.panes ?? [])]
                let index = panes.findIndex(item => item.sessionId === message.sessionId)
                if (index < 0) {
                  panes.push({ bindingId: seat.binding.id, bindingEpoch: seat.binding.bindingEpoch, sessionId: message.sessionId, status: 'live', cursor: message.activity.seq, activities: [] })
                  index = panes.length - 1
                }
                const pane = { ...panes[index], status: 'live', activities: [...(panes[index].activities ?? [])] }
                if (!pane.activities.some(item => item.seq === message.activity.seq)) pane.activities.push(message.activity)
                pane.activities = pane.activities.slice(-30)
                pane.cursor = message.activity.seq
                panes[index] = pane
                return { ...previous, panes }
              })
            }
          }
          socket.onclose = () => {
            if (disposed) return
            setWsState('reconnecting')
            schedule()
          }
          socket.onerror = () => {}
        }
        const schedule = () => {
          if (disposed) return
          if (retryTimer) clearTimeout(retryTimer)
          const delay = Math.min(10000, 800 * (2 ** retry++))
          retryTimer = setTimeout(connect, delay)
        }
        connect()
        return () => {
          disposed = true
          if (retryTimer) clearTimeout(retryTimer)
          if (refreshTimer.current) clearTimeout(refreshTimer.current)
          try { socket?.close() } catch {}
        }
      }, [refresh])

      useEffect(() => {
        if (!upgradeTargetVersion) return undefined
        let disposed = false
        let attempts = 0
        const poll = async () => {
          if (disposed) return
          attempts += 1
          try {
            const includePanes = tabRef.current === 'monitor' && monitorModeRef.current !== 'overview'
            const body = await request(bootstrapPath(groupIdRef.current, includePanes))
            if (disposed) return
            setSnapshot(body.snapshot)
            setError(null)
            const plugin = body.snapshot?.plugin
            if (plugin?.currentVersion === upgradeTargetVersion) {
              const marker = readHotUpdateMarker()
              if (!marker || marker.targetVersion !== upgradeTargetVersion) {
                writeHotUpdateMarker(hotUpdateMarker(upgradeTargetVersion))
              }
              setToast({ kind: 'success', text: `已检测到 v${upgradeTargetVersion}，等待前端模块热替换…` })
              setUpgradeOpen(false)
              setHotSwapWaitTarget(upgradeTargetVersion)
              setUpgradeTargetVersion(null)
              return
            }
            const last = plugin?.upgrade?.lastUpgrade
            if (last?.status === 'failed' || last?.status === 'cancelled') {
              writeHotUpdateMarker(null)
              setUpgradeError(last.error?.message ?? '在线热更新失败。')
              setToast({ kind: 'error', text: last.error?.message ?? '在线热更新失败。' })
              setUpgradeTargetVersion(null)
              return
            }
            if (last?.status === 'restart-required') {
              writeHotUpdateMarker(null)
              setUpgradeError('升级包已安装，但当前 DSH 需要重启后才能生效。')
              setToast({ kind: 'error', text: '升级包已安装，但当前 DSH 需要重启后才能生效。' })
              setUpgradeTargetVersion(null)
              return
            }
          } catch {}
          if (attempts >= 60 && !disposed) {
            writeHotUpdateMarker(null)
            setUpgradeError('等待热更新超时，请检查服务日志或稍后重试。')
            setToast({ kind: 'error', text: '等待热更新超时，请检查服务日志或稍后重试。' })
            setUpgradeTargetVersion(null)
          }
        }
        void poll()
        const timer = setInterval(() => { void poll() }, 1200)
        return () => {
          disposed = true
          clearInterval(timer)
        }
      }, [upgradeTargetVersion])

      useEffect(() => {
        if (!hotSwapWaitTarget) return undefined
        const timer = setTimeout(() => setHotUpdateNeedsReload(true), 8000)
        return () => clearTimeout(timer)
      }, [hotSwapWaitTarget])

      useEffect(() => {
        const marker = readHotUpdateMarker()
        const current = snapshot?.plugin?.currentVersion
        if (!marker?.targetVersion || !current) return
        if (current === marker.targetVersion) {
          if (marker.ownerInstance === CLIENT_INSTANCE) return
          writeHotUpdateMarker(null)
          setToast({ kind: 'success', text: `已更新到 v${current}（DSH 未重启）` })
          setUpgradeOpen(false)
          setUpgradeTargetVersion(null)
          setHotUpdateNeedsReload(false)
          return
        }
        if (marker.startedAt && Date.now() - marker.startedAt > 10 * 60 * 1000) writeHotUpdateMarker(null)
      }, [snapshot?.plugin?.currentVersion])

      useEffect(() => {
        const target = snapshot?.plugin?.upgrade?.inFlight?.targetVersion
        if (target && !upgradeTargetVersion) setUpgradeTargetVersion(target)
      }, [snapshot, upgradeTargetVersion])

      useEffect(() => {
        if (tab !== 'config' || !snapshot?.limits) return
        const selectedGroupId = snapshot?.groupId ?? groupId ?? null
        if (!selectedGroupId || configSourceGroup === selectedGroupId) return
        setConfigSourceGroup(selectedGroupId)
        setConfigDraft(configDraftFromLimits(snapshot.limits))
      }, [tab, snapshot, groupId, configSourceGroup])

      const matrix = snapshot?.matrix ?? null
      const groups = snapshot?.groups ?? []
      const currentGroupId = snapshot?.groupId ?? groupId ?? null
      const currentGroup = snapshot?.group ?? groups.find(group => group.id === currentGroupId) ?? null
      const currentGroupArchived = !!currentGroup?.archivedAt
      const seats = snapshot?.seats ?? []
      const boundSeats = seats.filter(seat => seat.binding)
      const primarySeat = seats.find(seat => seat.id === matrix?.primarySeatId) ?? null
      const selectedSeat = seats.find(seat => seat.id === selectedSeatId)
        ?? (primarySeat?.binding ? primarySeat : null)
        ?? boundSeats[0] ?? seats[0] ?? null
      const candidateSessions = snapshot?.sessions ?? []
      const pluginInfo = snapshot?.plugin ?? null
      const upgradeAvailable = pluginInfo?.available === true && !!pluginInfo.latest?.version
      const upgradeInFlight = !!(pluginInfo?.upgrade?.inFlight || upgradeTargetVersion)

      const effectiveSplit = splitSeatIds ?? boundSeats.slice(0, 4).map(seat => seat.id)
      const splitSeats = effectiveSplit.map(id => seats.find(seat => seat.id === id)).filter(Boolean).slice(0, 4)
      const messages = snapshot?.messages ?? []
      const chains = snapshot?.chains ?? []
      const tasks = snapshot?.tasks ?? []
      const childrenByParent = new Map()
      for (const task of tasks) {
        if (!task.parentTaskId) continue
        const current = childrenByParent.get(task.parentTaskId) ?? []
        current.push(task)
        childrenByParent.set(task.parentTaskId, current)
      }
      for (const children of childrenByParent.values()) {
        children.sort((left, right) =>
          ((left.subtaskOrder ?? 0) - (right.subtaskOrder ?? 0))
          || String(left.createdAt).localeCompare(String(right.createdAt))
          || String(left.id).localeCompare(String(right.id)))
      }
      const hasChildren = taskId => (childrenByParent.get(taskId)?.length ?? 0) > 0
      const isTerminalTask = task => ['done', 'cancelled', 'superseded'].includes(task?.status) || task?.acceptance === 'accepted'
      const isActiveWorkTask = task => {
        if (!task || isTerminalTask(task)) return false
        if (!['open', 'in_progress', 'blocked'].includes(task.status)) return false
        if (hasChildren(task.id)) return false
        return (task.assignments ?? []).some(assignment => !assignment.supersededAt)
      }
      const unfinishedTasks = tasks.filter(task => !isTerminalTask(task))
      const activeWorkTasks = tasks.filter(isActiveWorkTask)
      const pendingAcceptanceTasks = tasks.filter(task => !isTerminalTask(task) && task.status === 'review' && task.acceptance === 'pending')
      const staleTasks = tasks.filter(task => task.health?.stale)
      const possibleCoveredTasks = tasks.filter(task => (task.health?.possibleReplacedBy?.length ?? 0) > 0)
      const canSupersedeTask = task => task && !task.parentTaskId && !hasChildren(task.id)
        && ['open', 'in_progress', 'blocked', 'review'].includes(task.status) && task.acceptance !== 'accepted'
      const taskHealthWarnings = task => {
        const warnings = task?.health?.warnings ?? []
        return {
          noProgress: warnings.some(warning => warning.code === 'no_progress'),
          possibleCovered: task?.health?.possibleReplacedBy ?? [],
        }
      }
      const docs = snapshot?.docs ?? []
      const activeChains = chains.filter(chain => chain.state === 'active').length
      const trippedChains = chains.filter(chain => chain.state === 'tripped')
      const uncertainMessages = messages.filter(message => message.status === 'uncertain')
      const queuedMessages = messages.filter(message => message.status === 'queued')
      const runningSeatCount = boundSeats.filter(seat => candidateSessions.find(session => session.sessionId === seat.binding?.sessionId)?.running).length
      const usageTotal = boundSeats.reduce((sum, seat) => sum + tokenTotal(candidateSessions.find(session => session.sessionId === seat.binding?.sessionId)?.tokenUsage), 0)
      const queueHeadByTarget = new Map()
      for (const message of queuedMessages) {
        if (!queueHeadByTarget.has(message.targetSeatId)) queueHeadByTarget.set(message.targetSeatId, message.id)
      }
      const sortedMessages = [...messages].sort((left, right) => {
        const leftTime = Date.parse(left.createdAt ?? left.queuedAt ?? '') || 0
        const rightTime = Date.parse(right.createdAt ?? right.queuedAt ?? '') || 0
        return rightTime - leftTime
      })
      const seatName = id => seats.find(seat => seat.id === id)?.label ?? (id ? '席位' : '—')
      const sourceName = message => message.origin === 'human' ? '人工' : seatName(message.originSeatId)
      const targetName = message => seatName(message.targetSeatId)
      const toggleQueueExpanded = id => setExpandedQueueIds(current => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })

      const run = async (label, action) => {
        if (busy) return
        setBusy(label)
        setToast(null)
        try {
          await action()
          await refresh()
        } catch (err) {
          setToast({ kind: 'error', text: errorText(err) })
          await refresh()
        } finally {
          setBusy(null)
        }
      }

      const runRefresh = async () => {
        if (busy) return
        setBusy('刷新')
        setToast(null)
        try {
          await refresh()
        } catch (err) {
          setToast({ kind: 'error', text: errorText(err) })
        } finally {
          setBusy(null)
        }
      }

      const command = async (name, payload, expected = {}) => {
        if (!matrix && name !== 'matrix.create' && !name.startsWith('group.')) throw new Error('请先创建矩阵。')
        const operationId = uid('op')
        return request('/commands', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            protocol: 1, operationId, groupId: currentGroupId ?? undefined,
            matrixId: matrix?.id, command: name, expected, payload,
          }),
        })
      }

      const createGroup = async payload => {
        const body = await command('group.create', payload, {})
        const nextGroupId = body.result?.groupId
        if (nextGroupId) {
          groupIdRef.current = nextGroupId
          setGroupId(nextGroupId)
          storeGroupId(nextGroupId)
        }
        return body
      }

      const selectGroup = groupIdValue => {
        if (!groupIdValue || groupIdValue === currentGroupId) return
        groupIdRef.current = groupIdValue
        setGroupId(groupIdValue)
        storeGroupId(groupIdValue)
        setModal(null)
        setDocView(null)
        setSelectedSeatId(null)
        setEventSelectedId(null)
        void refresh(groupIdValue)
      }

      const doCommand = (label, name, payload, expected) => run(label, async () => {
        await command(name, payload, expected)
      })

      const updateConfigDraft = (key, value) => {
        setConfigDraft(previous => ({ ...(previous ?? {}), [key]: value }))
      }

      const reloadConfigDraft = () => {
        setConfigDraft(configDraftFromLimits(snapshot?.limits))
        setConfigSourceGroup(currentGroupId)
        setToast({ kind: 'success', text: '已重新载入当前团体的配置。' })
      }

      const saveConfig = async event => {
        event.preventDefault()
        if (busy || !configDraft || !matrix || currentGroupArchived) return
        const payload = {}
        for (const field of CONFIG_FIELDS) {
          if (field.type === 'toggle') {
            payload[field.key] = !!configDraft[field.key]
            continue
          }
          const value = Number(configDraft[field.key])
          if (!Number.isFinite(value)) {
            setToast({ kind: 'error', text: `${field.label} 需要填写数字。` })
            return
          }
          if (value < field.min || value > field.max) {
            setToast({ kind: 'error', text: `${field.label} 范围是 ${field.min}–${field.max}。` })
            return
          }
          let raw = Math.round(value)
          if (field.unit === 'seconds') raw = Math.round(value * 1000)
          else if (field.unit === 'mb') raw = Math.round(value * 1048576)
          else if (field.unit === 'kb') raw = Math.round(value * 1024)
          payload[field.key] = raw
        }
        setBusy('保存配置')
        setToast(null)
        try {
          const body = await command('limits.update', payload, { matrixRevision: matrix.revision })
          await refresh()
          if (body.result?.limits) setConfigDraft(configDraftFromLimits(body.result.limits))
          setConfigSourceGroup(currentGroupId)
          setToast({ kind: 'success', text: '配置已保存，后续扫描和新建自动链会使用新值。' })
        } catch (err) {
          setToast({ kind: 'error', text: errorText(err) })
          await refresh()
        } finally {
          setBusy(null)
        }
      }

      const resetConfig = async () => {
        if (busy || !matrix || currentGroupArchived) return
        setBusy('恢复默认配置')
        setToast(null)
        try {
          const body = await command('limits.reset', {}, { matrixRevision: matrix.revision })
          await refresh()
          if (body.result?.limits) setConfigDraft(configDraftFromLimits(body.result.limits))
          setConfigSourceGroup(currentGroupId)
          setModal(null)
          setToast({ kind: 'success', text: '已恢复当前团体的默认配置。' })
        } catch (err) {
          setToast({ kind: 'error', text: errorText(err) })
          await refresh()
        } finally {
          setBusy(null)
        }
      }

      const requestClearConfirmation = seat => run('准备清队确认', async () => {
        const response = await command('runtime.confirmClear', { seatId: seat.id }, {
          matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch, bindingEpoch: seat.bindingEpoch,
        })
        setModal({ type: 'clear', seatId: seat.id, confirmation: response.result })
      })

      const toggleSplit = seatId => {
        const current = splitSeatIds ?? boundSeats.slice(0, 4).map(seat => seat.id)
        if (current.includes(seatId)) setSplitSeatIds(current.filter(id => id !== seatId))
        else if (current.length >= 4) setToast({ kind: 'error', text: '分屏最多显示四个席位。' })
        else setSplitSeatIds([...current, seatId])
      }

      const openNative = seat => {
        if (!seat?.binding?.sessionId) return
        try {
          ctx.uiWorkspace?.openSession(seat.binding.sessionId)
        } catch (err) {
          setToast({ kind: 'error', text: `无法打开原生会话：${err.message}` })
        }
      }

      const viewDoc = async (docId, revision) => {
        setDocView({ docId, revision, loading: true })
        try {
          const body = await request(`/docs/${encodeURIComponent(docId)}/revisions/${revision}`)
          setDocView({ docId, revision, loading: false, data: body, error: null })
        } catch (err) {
          setDocView({ docId, revision, loading: false, error: errorText(err) })
        }
      }

      const closeModal = () => setModal(null)

      const checkUpgrade = async () => {
        if (upgradeCheckBusy) return
        setUpgradeCheckBusy(true)
        setUpgradeError(null)
        try {
          const body = await request('/upgrade')
          if (body.upgrade?.error) setUpgradeError(body.upgrade.error.message)
          await refresh()
        } catch (err) {
          setUpgradeError(errorText(err))
        } finally {
          setUpgradeCheckBusy(false)
        }
      }

      const openUpgrade = () => {
        setModal(null)
        setDocView(null)
        setUpgradeError(null)
        setUpgradeOpen(true)
        void checkUpgrade()
      }

      const startUpgrade = async () => {
        if (upgradeStarting || upgradeInFlight) return
        const target = snapshot?.plugin?.latest?.version
        if (!target) {
          setUpgradeError('当前没有可热更新的新版本。')
          return
        }
        setUpgradeOpen(true)
        setUpgradeStarting(true)
        setUpgradeError(null)
        try {
          const body = await request('/upgrade', { method: 'POST' })
          const targetVersion = body.upgrade?.targetVersion ?? target
          writeHotUpdateMarker(hotUpdateMarker(targetVersion))
          setUpgradeTargetVersion(targetVersion)
          setToast({ kind: 'success', text: `正在热更新到 v${targetVersion}…` })
        } catch (err) {
          if (err?.status) {
            setUpgradeError(errorText(err))
            setToast({ kind: 'error', text: errorText(err) })
          } else {
            writeHotUpdateMarker(hotUpdateMarker(target))
            setUpgradeTargetVersion(target)
            setToast({ kind: 'success', text: `正在等待 v${target} 热更新…` })
          }
        } finally {
          setUpgradeStarting(false)
        }
      }

      if (loading) {
        return <div className="sm-root"><div className="sm-shell"><div className="sm-empty">正在加载 Session Matrix…</div></div></div>
      }

      if (!matrix) {
        return <div className="sm-root"><div className="sm-shell">
          <style>{CSS}</style>
          <div className="sm-header">
            <div><div className="sm-title">Session Matrix <span className="sm-title-sub">· {currentGroup?.name ?? '未命名团体'}</span></div><div className="sm-subtle">平级普通会话的协调平面</div></div>
            <Pill tone="brand">尚未创建矩阵</Pill>
          </div>
          {groups.length > 0 && <div className="sm-groupbar">
            <span className="sm-group-label">团体</span>
            <select
              className="sm-select sm-group-select"
              aria-label="选择团体"
              value={currentGroupId ?? ''}
              onChange={event => selectGroup(event.target.value)}
              disabled={busy}
            >
              {groups.map(group => <option key={group.id} value={group.id}>
                {group.name}{group.archivedAt ? '（已归档）' : ''}
              </option>)}
            </select>
            <span className="sm-group-project" title={currentGroup?.projectPath ?? '未绑定项目目录'}>
              项目：{currentGroup?.projectPath ?? '未绑定项目目录'}
            </span>
          </div>}
          {error && <div className="sm-error">{error}</div>}
          <div className="sm-card">
            <div className="sm-card-title">创建矩阵</div>
            <p className="sm-subtle">矩阵只协调普通会话：owner 可绑定已有会话，主控也可在自动模式下按任务需要用预设人设创建并绑定独立会话。默认人工控制，必须先绑定席位并指定主控，才能启用自动控制。</p>
            <form className="sm-inline-form" onSubmit={event => {
              event.preventDefault()
              const value = new FormData(event.currentTarget).get('name')
              void run('创建矩阵', async () => { await command('matrix.create', { name: value }, {}) })
            }}>
              <Field label="矩阵名称"><input className="sm-input" name="name" defaultValue="Session Matrix" maxLength={120} /></Field>
              <button className="sm-btn primary" type="submit" disabled={busy}>{busy ? '创建中…' : '创建矩阵'}</button>
            </form>
          </div>
          <div className="sm-card">
            <div className="sm-card-title">新建项目团体</div>
            <p className="sm-subtle">一个团体只处理一个项目。新团体使用独立项目目录、独立会话和独立任务板；创建后会自动切换到新团体。</p>
            <form className="sm-inline-form" onSubmit={event => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              const seatText = String(data.get('seatLabels') ?? '').trim()
              const seatLabels = seatText ? seatText.split(/[,，]/).map(item => item.trim()).filter(Boolean) : []
              void run('新建团体', async () => {
                await createGroup({
                  name: data.get('groupName'),
                  projectPath: data.get('projectPath'),
                  seatLabels,
                  primaryLabel: seatLabels.length ? (data.get('primaryLabel') || null) : null,
                  reviewerLabel: seatLabels.length ? (data.get('reviewerLabel') || null) : null,
                })
              })
            }}>
              <Field label="团体名称"><input className="sm-input" name="groupName" required maxLength={120} placeholder="例如：Admin-OS 项目组" /></Field>
              <Field label="项目目录"><input className="sm-input sm-mono" name="projectPath" required maxLength={500} defaultValue={navigation?.openGroupCreate ? (navigation.projectPath ?? '') : ''} placeholder="绝对路径，例如 /home/llama/admin-os" /></Field>
              <Field label="初始席位（逗号分隔）"><input className="sm-input" name="seatLabels" defaultValue="主控,前端,后端,审查" maxLength={400} /></Field>
              <Field label="主控标签"><input className="sm-input" name="primaryLabel" defaultValue="主控" maxLength={80} /></Field>
              <Field label="评审席标签"><input className="sm-input" name="reviewerLabel" defaultValue="审查" maxLength={80} /></Field>
              <button className="sm-btn primary" type="submit" disabled={busy}>{busy ? '创建中…' : '新建团体'}</button>
            </form>
          </div>
          {toast && <div className={`sm-toast ${toast.kind === 'error' ? 'sm-error' : 'sm-success'}`}>{toast.text}</div>}
        </div></div>
      }

      const headerActions = <div className="sm-row sm-header-actions">
        <Pill tone={matrix.controlMode === 'auto' ? 'good' : 'warn'}>{matrix.controlMode === 'auto' ? '自动协调' : '人工控制'}</Pill>
        <Pill tone="brand" title="当前主控席位">主控席位 {primarySeat?.label ?? '未指定'}</Pill>
        <Pill tone={trippedChains.length > 0 ? 'warn' : activeChains > 0 ? 'good' : 'neutral'} title="活动自动链；熔断链不会被自动放行">
          自动链 {activeChains}{trippedChains.length > 0 ? ` · 熔断 ${trippedChains.length}` : ''}
        </Pill>
        <Pill tone={uncertainMessages.length > 0 ? 'warn' : 'neutral'} title="结果不明、需要人工核对的投递">待核对 {uncertainMessages.length}</Pill>
        <Pill title={`controlEpoch ${matrix.controlEpoch}`}>控制版本 {matrix.controlEpoch}</Pill>
        {matrix.controlMode === 'auto'
          ? <button className="sm-btn danger" disabled={busy} onClick={() => doCommand('人工接管', 'control.set', { mode: 'manual' }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch })}>人工接管</button>
          : <button className="sm-btn primary" disabled={!!busy || !primarySeat} title={!primarySeat ? '先指定主控' : '恢复自动协调'} onClick={() => doCommand('恢复自动', 'control.set', { mode: 'auto' }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch })}>恢复自动</button>}
        {pluginInfo && <button className={`sm-btn ${upgradeAvailable ? 'primary' : ''}`} onClick={openUpgrade} title="版本与在线热更新">
          {upgradeAvailable ? `发现 v${pluginInfo.latest.version}` : `版本 v${pluginInfo.currentVersion ?? '—'}`}
        </button>}
        {upgradeAvailable && pluginInfo?.latest?.version && <button className="sm-btn primary" disabled={!!busy || upgradeStarting || upgradeInFlight} onClick={() => { void startUpgrade() }} title="一键在线热更新：由 DSH 热替换插件，无需重启 DSH 或刷新页面">
          {upgradeStarting || upgradeInFlight ? '热更新中…' : '一键热更新'}
        </button>}
        <button className="sm-btn" disabled={busy} onClick={() => { void runRefresh() }}>刷新</button>
      </div>

      const groupBar = <div className="sm-groupbar">
        <span className="sm-group-label">团体</span>
        <select
          className="sm-select sm-group-select"
          aria-label="选择团体"
          value={currentGroupId ?? ''}
          onChange={event => selectGroup(event.target.value)}
          disabled={busy || groups.length === 0}
        >
          {groups.length === 0 && <option value="">暂无团体</option>}
          {groups.map(group => <option key={group.id} value={group.id}>
            {group.name}{group.archivedAt ? '（已归档）' : ''}
          </option>)}
        </select>
        <span className="sm-group-project" title={currentGroup?.projectPath ?? '未绑定项目目录'}>
          项目：{currentGroup?.projectPath ?? '未绑定项目目录'}
        </span>
        {currentGroup && !currentGroup.archivedAt && <Pill tone="neutral" title="当前团体的任务与席位数量">
          {currentGroup.seatCount} 席位 · {currentGroup.taskCount} 任务{currentGroup.staleTaskCount > 0 ? ` · ${currentGroup.staleTaskCount} 陈旧告警` : ''}
        </Pill>}
        {currentGroupArchived && <Pill tone="warn">已归档</Pill>}
        <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'group-create' })}>新建团体</button>
        <button className="sm-btn" disabled={busy || !currentGroup} onClick={() => setModal({ type: 'group-edit', groupId: currentGroupId })}>编辑团体</button>
        {currentGroupArchived && <button className="sm-btn primary" disabled={busy} onClick={() => doCommand('恢复团体', 'group.restore', { groupId: currentGroupId }, {})}>恢复团体</button>}
      </div>

      const tabs = <div className="sm-tabs" role="tablist">
        {[['monitor', '监控'], ['tasks', '任务'], ['docs', '资料'], ['graph', '关系'], ['config', '配置']].map(([key, label]) =>
          <button key={key} role="tab" aria-selected={tab === key} className={`sm-tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>)}
      </div>

      const tabLabel = { monitor: '监控', tasks: '任务', docs: '资料', graph: '关系', config: '配置' }[tab]

      const renderOverview = () => {
        const queueFreezeLabel = message => {
          const reason = message.freezeReason
          if (!reason) return '待人工放行'
          return ({
            manual_control: '人工控制',
            manual_control_active: '人工控制',
            seat_held: '席位被接管',
            seat_released: '席位已恢复',
            auto_mode_reenabled: '重新启用自动',
            primary_control_changed: '主控变更',
            binding_changed: '绑定变更',
            host_restart: '宿主重启',
            dispatch_save_failed: '派发保存失败',
            wake_window: '唤醒窗口限流',
            control_epoch_changed: '控制版本变更',
            chain_state: '自动链熔断',
            hop_budget: '跳数预算耗尽',
            message_budget: '消息预算耗尽',
            wake_budget: '轮次预算耗尽',
            manual_release: '待人工放行',
          })[reason] ?? reason
        }
        const queuedFrozenMessages = queuedMessages.filter(message => message.requiresManualRelease)
        const queuedFrozenCount = queuedFrozenMessages.length
        const queuedWaitingCount = queuedMessages.length - queuedFrozenCount
        const queuedTargetIds = [...new Set(queuedMessages.map(message => message.targetSeatId))]
        const queuePositionById = new Map()
        const queueCountByTarget = new Map()
        for (const message of queuedMessages) {
          const position = (queueCountByTarget.get(message.targetSeatId) ?? 0) + 1
          queueCountByTarget.set(message.targetSeatId, position)
          queuePositionById.set(message.id, position)
        }
        const visibleQueuedMessages = queueShowAll ? queuedMessages : queuedMessages.slice(0, 6)
        const visibleQueuedGroups = []
        const visibleQueueGroupIndex = new Map()
        for (const message of visibleQueuedMessages) {
          if (!visibleQueueGroupIndex.has(message.targetSeatId)) {
            visibleQueueGroupIndex.set(message.targetSeatId, visibleQueuedGroups.length)
            visibleQueuedGroups.push({ targetSeatId: message.targetSeatId, messages: [] })
          }
          visibleQueuedGroups[visibleQueueGroupIndex.get(message.targetSeatId)].messages.push(message)
        }
        const search = eventSearch.trim().toLowerCase()
        const eventKinds = ['all', 'message', 'report', 'delegate']
        const eventTabLabel = { all: '全部', message: '消息', report: '回报', delegate: '委派' }
        const kindCounts = { all: messages.length, message: 0, report: 0, delegate: 0 }
        for (const message of messages) kindCounts[eventKindOf(message, matrix.primarySeatId)] += 1
        const filteredEvents = sortedMessages.filter(message => {
          const kind = eventKindOf(message, matrix.primarySeatId)
          if (eventType !== 'all' && kind !== eventType) return false
          if (eventSource === 'human' && message.origin !== 'human') return false
          if (eventSource === 'agent' && message.origin !== 'agent') return false
          if (!search) return true
          return [message.text, message.id, message.deliveryId, statusLabel(message.status), sourceName(message), targetName(message), eventKindLabel(kind)]
            .filter(Boolean).join(' ').toLowerCase().includes(search)
        })
        const visibleEvents = filteredEvents.slice(0, 80)
        const selectedEvent = visibleEvents.find(message => message.id === eventSelectedId) ?? visibleEvents[0] ?? null

        const collabSearchText = collabSearch.trim().toLowerCase()
        const collabMessages = sortedMessages.filter(message => {
          if (!collabSearchText) return true
          return [message.text, message.id, sourceName(message), targetName(message), statusLabel(message.status), eventKindLabel(eventKindOf(message, matrix.primarySeatId))]
            .filter(Boolean).join(' ').toLowerCase().includes(collabSearchText)
        })
        const messageTime = message => Date.parse(message.createdAt ?? message.queuedAt ?? '') || 0
        const collabTimes = collabMessages.map(messageTime).filter(time => time > 0)
        const minTime = collabTimes.length ? Math.min(...collabTimes) : 0
        const maxTime = collabTimes.length ? Math.max(...collabTimes) : 0
        const collabLatestFirst = collabOrder === 'latest'
        const collabAxisStart = collabLatestFirst ? maxTime : minTime
        const collabAxisEnd = collabLatestFirst ? minTime : maxTime
        const axisClock = value => value ? fmtTime(value) : '—'
        const collabPercent = time => {
          if (!time || minTime === maxTime) return 50
          const ratio = (time - minTime) / (maxTime - minTime)
          return Math.max(0, Math.min(100, (collabLatestFirst ? 1 - ratio : ratio) * 100))
        }
        const laneMap = new Map()
        const ensureLane = (key, kind, seat) => {
          if (!laneMap.has(key)) laneMap.set(key, { key, kind, seat })
        }
        for (const message of collabMessages) {
          if (message.origin === 'human') ensureLane('human', 'human', null)
          else if (message.originSeatId) ensureLane(message.originSeatId, 'seat', seats.find(seat => seat.id === message.originSeatId) ?? null)
          if (message.targetSeatId) ensureLane(message.targetSeatId, 'seat', seats.find(seat => seat.id === message.targetSeatId) ?? null)
        }
        const laneOrder = seatId => {
          if (seatId === matrix.primarySeatId) return -1
          const index = seats.findIndex(seat => seat.id === seatId)
          return index < 0 ? 999 : index
        }
        const collabLanes = [...laneMap.values()].sort((left, right) => {
          if (left.kind === 'human') return 1
          if (right.kind === 'human') return -1
          return laneOrder(left.key) - laneOrder(right.key)
        }).map(lane => {
          const laneSession = lane.seat?.binding ? candidateSessions.find(session => session.sessionId === lane.seat.binding.sessionId) : null
          const laneMessages = collabMessages.filter(message => {
            if (lane.kind === 'human') return message.origin === 'human'
            return message.originSeatId === lane.key || message.targetSeatId === lane.key
          })
          const laneTasks = lane.seat
            ? tasks.filter(task => (task.assignments ?? []).some(assignment => assignment.seatId === lane.key && !assignment.supersededAt)).length
            : 0
          return {
            ...lane,
            label: lane.kind === 'human' ? '人工' : (lane.seat?.label ?? '席位'),
            running: !!laneSession?.running,
            usage: tokenTotal(laneSession?.tokenUsage),
            messages: laneMessages,
            taskCount: laneTasks,
          }
        })
        const laneInitial = lane => lane.kind === 'human' ? '人' : (lane.label?.trim().slice(0, 1) || '席')
        const laneTone = lane => lane.kind === 'human' ? 'sm-avatar-cyan' : (lane.key === matrix.primarySeatId ? '' : 'sm-avatar-blue')

        const filteredTasks = tasks.filter(task => {
          if (taskFilter === 'in_progress' && task.status !== 'in_progress') return false
          if (taskFilter === 'open' && !['open', 'blocked'].includes(task.status)) return false
          if (taskFilter === 'review' && task.status !== 'review') return false
          if (taskFilter === 'done' && !['done', 'cancelled'].includes(task.status)) return false
          if (taskFilter === 'superseded' && task.status !== 'superseded') return false
          const query = taskSearch.trim().toLowerCase()
          if (!query) return true
          const assignees = (task.assignments ?? []).filter(item => !item.supersededAt).map(item => seatName(item.seatId)).join(' ')
          return [task.title, task.description, taskLabel(task.status), acceptanceLabel(task.acceptance), assignees].filter(Boolean).join(' ').toLowerCase().includes(query)
        }).sort((left, right) => (Date.parse(right.updatedAt ?? '') || 0) - (Date.parse(left.updatedAt ?? '') || 0))
        const doneTasks = tasks.filter(task => ['done', 'cancelled'].includes(task.status)).length
        const supersededTasks = tasks.filter(task => task.status === 'superseded').length
        const settledTasks = tasks.filter(task => isTerminalTask(task)).length
        const taskTabs = [
          ['all', `全部 ${tasks.length}`],
          ['in_progress', `进行中 ${tasks.filter(task => task.status === 'in_progress').length}`],
          ['open', `待处理 ${tasks.filter(task => ['open', 'blocked'].includes(task.status)).length}`],
          ['review', `待复核 ${tasks.filter(task => task.status === 'review').length}`],
          ['done', `已完成 ${doneTasks}`],
          ['superseded', `被取代 ${supersededTasks}`],
        ]
        const seatMessages = seat => messages.filter(message => message.originSeatId === seat.id || message.targetSeatId === seat.id).length
        const seatTasks = seat => tasks.filter(task => (task.assignments ?? []).some(assignment => assignment.seatId === seat.id && !assignment.supersededAt)).length
        const openEvent = message => {
          setEventType('all')
          setEventSource('all')
          setEventSearch('')
          setEventSelectedId(message.id)
          globalThis.requestAnimationFrame?.(() => {
            document.querySelector('.sm-event-panel')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
          })
        }
        const usageBar = session => {
          const usage = session?.tokenUsage
          const total = tokenTotal(usage)
          return <span className="sm-node-usage" aria-label="会话 token 用量构成">
            {usage?.uncachedInputTokens > 0 && <span className="uncached" style={{ width: `${usage.uncachedInputTokens / total * 100}%` }} />}
            {usage?.cacheReadTokens > 0 && <span className="cache-read" style={{ width: `${usage.cacheReadTokens / total * 100}%` }} />}
            {usage?.cacheWriteTokens > 0 && <span className="cache-write" style={{ width: `${usage.cacheWriteTokens / total * 100}%` }} />}
            {usage?.outputTokens > 0 && <span className="output" style={{ width: `${usage.outputTokens / total * 100}%` }} />}
          </span>
        }
        const renderNode = seat => {
          const binding = seat.binding
          const isPrimary = matrix.primarySeatId === seat.id
          const isSelected = selectedSeat?.id === seat.id
          const session = candidateSessions.find(item => item.sessionId === binding?.sessionId)
          const usage = tokenTotal(session?.tokenUsage)
          return <button type="button" key={seat.id} className={`sm-node ${isPrimary ? 'primary' : ''} ${isSelected ? 'selected' : ''} ${binding ? '' : 'unbound'}`} onClick={() => setSelectedSeatId(seat.id)} aria-pressed={isSelected} title={`${seat.label}${isPrimary ? '（主控）' : ''} · ${binding ? (session?.running ? '运行中' : '休眠') : '未绑定'}`}>
            <div className="sm-node-head">
              <span className={`sm-node-avatar ${isPrimary ? '' : (binding ? 'sm-avatar-blue' : 'sm-avatar-orange')}`} aria-hidden="true">{seat.label?.trim().slice(0, 1) || '席'}</span>
              <span className="sm-node-name">{seat.label}</span>
              {isPrimary && <span className="sm-node-tag"><Pill tone="brand">主控</Pill></span>}
              {isSelected && <span className="sm-node-tag"><Pill tone="brand">当前</Pill></span>}
              <span className={`sm-node-state ${session?.running && binding ? 'live' : ''}`}><i />{binding ? (session?.running ? '运行中' : '休眠') : '未绑定'}</span>
            </div>
            <div className="sm-node-sub">
              <span>{binding ? <><span className="sm-mono" title={binding.sessionId}>{shortSessionId(binding.sessionId)}</span> · 第 {binding.bindingEpoch} 版</> : '绑定一个已有普通会话'}</span>
              {seat.held && <Pill tone="warn">人工接管</Pill>}
            </div>
            {binding && usageBar(session)}
            <div className="sm-node-foot">
              <span><strong>{usage > 0 ? fmtTokens(usage) : '0'}</strong> Token</span>
              <span>{seatMessages(seat)} 条事件 · {seatTasks(seat)} 个任务</span>
            </div>
          </button>
        }
        const memberSeats = primarySeat ? seats.filter(seat => seat.id !== primarySeat.id) : seats
        const selectedSession = selectedSeat?.binding ? candidateSessions.find(session => session.sessionId === selectedSeat.binding.sessionId) : null
        const selectedUsage = tokenTotal(selectedSession?.tokenUsage)
        const selectedIsPrimary = selectedSeat?.id === matrix.primarySeatId
        const sourceParticipant = message => {
          if (message.origin === 'human') return { label: '人工', sub: '人工输入', initial: '人', tone: 'sm-avatar-cyan' }
          const seat = seats.find(item => item.id === message.originSeatId)
          return {
            label: seat?.label ?? '席位',
            sub: `${message.originSeatId === matrix.primarySeatId ? '主控' : '成员'}${seat?.binding ? ` · 会话 ${shortSessionId(seat.binding.sessionId)}` : ''}`,
            initial: seat?.label?.trim().slice(0, 1) || '席',
            tone: message.originSeatId === matrix.primarySeatId ? '' : 'sm-avatar-blue',
          }
        }
        const targetParticipant = message => {
          const seat = seats.find(item => item.id === message.targetSeatId)
          return {
            label: seat?.label ?? '席位',
            sub: `${message.targetSeatId === matrix.primarySeatId ? '主控' : '成员'}${seat?.binding ? ` · 会话 ${shortSessionId(seat.binding.sessionId)}` : ''}`,
            initial: seat?.label?.trim().slice(0, 1) || '席',
            tone: message.targetSeatId === matrix.primarySeatId ? '' : 'sm-avatar-blue',
          }
        }
        return <div className="sm-shell" style={{ gap: 12 }}>
          {(trippedChains.length > 0 || uncertainMessages.length > 0 || queuedMessages.length > 0) && <div className="sm-attention">
            {trippedChains.length > 0 && <div className="sm-alert">有 {trippedChains.length} 条自动链已被熔断，请查看链并在人工核对后关闭或重新授权。</div>}
            {uncertainMessages.length > 0 && <div className="sm-alert">有 {uncertainMessages.length} 条投递处于“待核对”。系统不会自动重发，请核对目标会话后再决定关闭或明确失败。</div>}
            {uncertainMessages.map(message => <div className="sm-card" key={message.id}>
              <div className="sm-row" style={{ justifyContent: 'space-between' }}>
                <div><strong>待核对投递</strong> <span className="sm-mono">{shortId(message.id)}</span></div>
                <Pill tone="warn">不会自动重发</Pill>
              </div>
              <div className="sm-task-desc" style={{ marginTop: 6 }}>{message.text}</div>
              <div className="sm-actions">
                <button className="sm-btn" disabled={busy} onClick={() => doCommand('核对投递', 'message.reconcile', { messageId: message.id }, {})}>核对目标日志</button>
                <button className="sm-btn" disabled={busy} onClick={() => doCommand('标记为失败', 'message.resolve', { messageId: message.id, decision: 'mark_failed', reason: 'owner marked failed after restart' }, {})}>标记失败</button>
                <button className="sm-btn danger" disabled={busy} onClick={() => doCommand('关闭不明投递', 'message.resolve', { messageId: message.id, decision: 'close_unknown', reason: 'owner closed unknown delivery' }, {})}>关闭不明</button>
              </div>
            </div>)}
            {queuedMessages.length > 0 && <section className="sm-panel sm-queue-panel">
              <div className="sm-panel-head">
                <div>
                  <div className="sm-panel-title has-icon"><span className="sm-panel-icon queue"><PanelIcon kind="queue" /></span>自动等待队列</div>
                  <div className="sm-panel-sub">按目标 FIFO 排队；接管冻结，换绑不会改投。恢复自动不会自动放行旧队列。</div>
                </div>
                <div className="sm-queue-stats">
                  <Pill>共 {queuedMessages.length} 条</Pill>
                  {queuedFrozenCount > 0 && <Pill tone="warn">已冻结 {queuedFrozenCount}</Pill>}
                  {queuedWaitingCount > 0 && <Pill tone="brand">等待空闲 {queuedWaitingCount}</Pill>}
                  <Pill>{queuedTargetIds.length} 个目标</Pill>
                  <Pill tone={matrix.controlMode === 'auto' ? 'good' : 'neutral'}>{matrix.controlMode === 'auto' ? '自动协调' : '人工控制'}</Pill>
                </div>
              </div>
              <div className="sm-panel-body sm-queue-body">
                <div className="sm-queue-groups">
                  {visibleQueuedGroups.map(group => {
                    const targetSeat = seats.find(seat => seat.id === group.targetSeatId)
                    const targetIsPrimary = group.targetSeatId === matrix.primarySeatId
                    const headId = queueHeadByTarget.get(group.targetSeatId)
                    return <div className="sm-queue-group" key={group.targetSeatId}>
                      <div className="sm-queue-group-head">
                        <div className="sm-queue-target">
                          <span className={`sm-agent-avatar ${targetIsPrimary ? '' : 'sm-avatar-blue'}`} aria-hidden="true">{targetSeat?.label?.trim().slice(0, 1) || '席'}</span>
                          <div style={{ minWidth: 0 }}>
                            <div className="sm-queue-target-name">{targetSeat?.label ?? '席位'} {targetIsPrimary && <Pill tone="brand">主控</Pill>}</div>
                            <div className="sm-queue-target-sub">{queueCountByTarget.get(group.targetSeatId) ?? group.messages.length} 条按 FIFO 排队 · 目标会话 {targetSeat?.binding ? shortSessionId(targetSeat.binding.sessionId) : '未绑定'}</div>
                          </div>
                        </div>
                        <Pill>{group.messages.length} 条</Pill>
                      </div>
                      <div className="sm-queue-items">
                        {group.messages.map(message => {
                          const expanded = expandedQueueIds.has(message.id)
                          const isLongText = message.text.length > 180 || (message.text.match(/\n/g)?.length ?? 0) >= 3
                          const isHead = headId === message.id
                          const releasable = matrix.controlMode === 'auto' && isHead && message.requiresManualRelease
                          const textId = `sm-queue-text-${message.id}`
                          return <article className={`sm-queue-item ${message.requiresManualRelease ? 'frozen' : 'waiting'}`} key={message.id}>
                            <div className="sm-queue-item-rail" aria-hidden="true"><span className="sm-queue-order">#{queuePositionById.get(message.id) ?? 1}</span></div>
                            <div className="sm-queue-item-main">
                              <div className="sm-queue-item-head">
                                <div className="sm-queue-item-meta">
                                  <span className="sm-mono" title={message.id}>{shortId(message.id)}</span>
                                  <span className="sm-queue-dot" aria-hidden="true">·</span>
                                  <span>{fmtTime(message.queuedAt)}</span>
                                </div>
                                <div className="sm-queue-item-pills">
                                  {message.requiresManualRelease
                                    ? <Pill tone="warn" title={message.freezeReason ? `冻结原因：${message.freezeReason}` : '需人工放行'}>已冻结 · {queueFreezeLabel(message)}</Pill>
                                    : <Pill tone="brand">等待目标空闲</Pill>}
                                  {releasable && <button className="sm-btn primary sm-queue-release" disabled={busy} onClick={() => doCommand('人工放行队列消息', 'queue.release', { messageId: message.id }, { controlEpoch: matrix.controlEpoch })}>人工放行</button>}
                                </div>
                              </div>
                              <div className={`sm-queue-text ${expanded ? 'expanded' : ''}`} id={textId}>{message.text}</div>
                              <div className="sm-queue-item-foot">
                                {isLongText
                                  ? <button className="sm-queue-toggle" type="button" aria-expanded={expanded} aria-controls={textId} onClick={() => toggleQueueExpanded(message.id)}>{expanded ? '收起' : '展开全文'}</button>
                                  : <span />}
                                <span className="sm-queue-order-note">{!isHead ? '排队中 · 等待队首' : message.requiresManualRelease ? '队首 · 需人工放行' : '队首 · 目标空闲后自动投递'}</span>
                              </div>
                            </div>
                          </article>
                        })}
                      </div>
                    </div>
                  })}
                </div>
                {queuedMessages.length > 6 && <div className="sm-queue-more">
                  <button className="sm-btn" type="button" onClick={() => setQueueShowAll(value => !value)}>{queueShowAll ? '收起，仅显示前 6 条' : `显示全部 ${queuedMessages.length} 条`}</button>
                  {!queueShowAll && <span className="sm-hint">当前按目标分组显示前 6 条。</span>}
                </div>}
                {matrix.controlMode !== 'auto'
                  ? <div className="sm-queue-note warn">当前人工控制。恢复自动后仍不会释放已冻结的旧队列；需逐条人工放行。</div>
                  : <div className="sm-queue-note">每目标只有队首可放行。放行前会重新复核双方绑定、版本、主控角色、接管、控制版本、链预算与并发。</div>}
              </div>
            </section>}
          </div>}
          <section className="sm-panel sm-health-panel">
            <div className="sm-panel-head">
              <div>
                <div className="sm-panel-title has-icon"><span className="sm-panel-icon tasks"><PanelIcon kind="tasks" /></span>任务健康</div>
                <div className="sm-panel-sub">派生告警只读，不会自动关闭、重派或验收任务。陈旧任务需由主控或人工明确“标记被取代”。</div>
              </div>
              <div className="sm-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <Pill tone="brand">未完成 {unfinishedTasks.length}</Pill>
                <Pill tone={activeWorkTasks.length ? 'brand' : 'neutral'}>在办占用 {activeWorkTasks.length}</Pill>
                <Pill tone={pendingAcceptanceTasks.length ? 'warn' : 'neutral'}>待验收 {pendingAcceptanceTasks.length}</Pill>
                <Pill tone={staleTasks.length ? 'warn' : 'good'}>陈旧告警 {staleTasks.length}</Pill>
                <button className="sm-btn" disabled={busy} onClick={() => setTab('tasks')}>查看任务页</button>
              </div>
            </div>
            <div className="sm-panel-body">
              {staleTasks.length === 0
                ? <div className="sm-hint">当前没有陈旧任务告警。{possibleCoveredTasks.length > 0 ? `另有 ${possibleCoveredTasks.length} 个任务疑似已被后续任务覆盖。` : ''}</div>
                : <div className="sm-health-list">
                    {staleTasks.slice(0, 5).map(task => {
                      const warnings = taskHealthWarnings(task)
                      return <div className="sm-health-row" key={task.id}>
                        <div className="sm-health-main">
                          <strong>{task.title}</strong>
                          <span className="sm-health-meta">
                            {warnings.noProgress && `长期无进展（最近 ${fmtTime(task.health?.lastProgressAt)}）`}
                            {warnings.noProgress && warnings.possibleCovered.length > 0 && ' · '}
                            {warnings.possibleCovered.length > 0 && `疑似已被后续任务覆盖：${warnings.possibleCovered.map(item => item.title).join('；')}`}
                          </span>
                        </div>
                        {canSupersedeTask(task) && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'supersede', taskId: task.id })}>标记被取代</button>}
                      </div>
                    })}
                    {staleTasks.length > 5 && <div className="sm-hint">还有 {staleTasks.length - 5} 个陈旧任务，查看任务页获取完整列表。</div>}
                  </div>}
            </div>
          </section>
          <div className="sm-dashboard-grid">
            <section className="sm-panel">
              <div className="sm-panel-head">
                <div>
                  <div className="sm-panel-title has-icon"><span className="sm-panel-icon network"><PanelIcon kind="network" /></span>Agent 网络</div>
                  <div className="sm-panel-sub">当前 Agent 与绑定席位的实时状态 · 点击节点高亮，下方操作栏随之切换。</div>
                </div>
                <div className="sm-row" style={{ gap: 6 }}>
                  <Pill>全部 {seats.length}</Pill>
                  <Pill tone={runningSeatCount > 0 ? 'good' : 'neutral'}>运行中 {runningSeatCount}</Pill>
                  <button className="sm-btn" disabled={busy} onClick={() => setShowCreate(value => !value)}>{showCreate ? '收起' : '新增席位'}</button>
                </div>
              </div>
              {showCreate && <form className="sm-inline-form" style={{ padding: '12px 14px 0' }} onSubmit={event => {
                event.preventDefault()
                const label = new FormData(event.currentTarget).get('label')
                event.currentTarget.reset()
                void doCommand('新增席位', 'seat.create', { label }, { matrixRevision: matrix.revision })
              }}>
                <Field label="席位名称"><input className="sm-input" name="label" required maxLength={80} placeholder="例如：研究" /></Field>
                <button className="sm-btn primary" type="submit" disabled={busy}>创建席位</button>
              </form>}
              <div className="sm-panel-body">
                <div className="sm-network-summary" title="用量来自 DSH 会话列表的 tokenUsage 投影：累计输入、缓存与输出，不是单次上下文占用。">
                  <span><b>{boundSeats.length}</b> 个 Agent</span>
                  <span className="sep">|</span>
                  <span><b>{runningSeatCount}</b> 个运行中</span>
                  <span className="sep">|</span>
                  <span>会话用量 <b>{fmtTokens(usageTotal)}</b></span>
                  <span className="sep">|</span>
                  <span>团队 · {seats.length} 成员 · {tasks.length} 任务</span>
                </div>
                <div className="sm-network">
                  <div className="sm-network-root">
                    {primarySeat ? renderNode(primarySeat) : <div className="sm-node-placeholder"><strong>尚未指定主控</strong><span>从下方选择席位，在操作栏中设为主控后才会出现协调边。</span></div>}
                  </div>
                  <div className="sm-network-trunk" aria-hidden="true" />
                  {memberSeats.length > 0 && <div className="sm-network-members">
                    {memberSeats.map(seat => renderNode(seat))}
                  </div>}
                </div>
                <div className="sm-usage-legend" aria-label="Token 用量构成">
                  <span><i className="uncached" />未缓存输入</span>
                  <span><i className="cache-read" />缓存读取</span>
                  <span><i className="cache-write" />缓存写入</span>
                  <span><i className="output" />输出</span>
                </div>
                {selectedSeat ? <div className="sm-agent-detail">
                  <div className="sm-agent-detail-head">
                    <div className="sm-agent-detail-id">
                      <span className={`sm-agent-avatar ${selectedIsPrimary ? '' : (selectedSeat.binding ? 'sm-avatar-blue' : 'sm-avatar-orange')}`} aria-hidden="true">{selectedSeat.label?.trim().slice(0, 1) || '席'}</span>
                      <div style={{ minWidth: 0 }}>
                        <div className="sm-agent-detail-name sm-seat-title">{selectedSeat.label} {selectedIsPrimary && <Pill tone="brand">主控</Pill>} {selectedSeat.createdBy === 'agent' && <Pill tone="brand">主控创建</Pill>} {selectedSeat.held && <Pill tone="warn">人工接管</Pill>}</div>
                        <div className="sm-agent-detail-meta">{selectedSeat.binding ? <>会话 <span className="sm-mono" title={selectedSeat.binding.sessionId}>{shortSessionId(selectedSeat.binding.sessionId)}</span> · 第 {selectedSeat.binding.bindingEpoch} 版 · {selectedSession?.running ? '运行中' : '休眠'} · {selectedUsage > 0 ? `${fmtTokens(selectedUsage)} Token` : '暂无用量投影'}</> : '尚未绑定。绑定不会唤醒会话。'}</div>
                      </div>
                    </div>
                    <label className="sm-check-label"><input type="checkbox" checked={effectiveSplit.includes(selectedSeat.id)} onChange={() => toggleSplit(selectedSeat.id)} />分屏</label>
                  </div>
                  {selectedSeat.persona && <div className="sm-persona" title="预设人设"><strong>预设人设</strong><span className="sm-persona-text">{selectedSeat.persona}</span></div>}
                  <div className="sm-actions">
                    {selectedSeat.binding
                      ? <>
                          <button className="sm-btn" disabled={busy} onClick={() => { setSelectedSeatId(selectedSeat.id); setMonitorMode('focus'); setTab('monitor') }}>专注</button>
                          <button className="sm-btn" disabled={busy} onClick={() => openNative(selectedSeat)}>打开会话</button>
                          <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'send', seatId: selectedSeat.id })}>发消息</button>
                          {!currentGroupArchived && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'persona', seatId: selectedSeat.id })}>编辑人设</button>}
                          {!selectedIsPrimary && <button className="sm-btn" disabled={busy} onClick={() => doCommand('指定主控', 'primary.set', { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch })}>设为主控</button>}
                          {selectedIsPrimary && <button className="sm-btn" disabled={busy} onClick={() => doCommand('取消主控', 'primary.set', { seatId: null }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch })}>取消主控</button>}
                          <button className="sm-btn" disabled={busy} onClick={() => doCommand(selectedSeat.held ? '恢复席位' : '接管席位', selectedSeat.held ? 'seat.release' : 'seat.hold', { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch, bindingEpoch: selectedSeat.bindingEpoch })}>{selectedSeat.held ? '恢复席位' : '接管席位'}</button>
                          <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'bind', seatId: selectedSeat.id })}>换绑</button>
                          <button className="sm-btn danger" disabled={busy} onClick={() => { if (window.confirm(`解绑「${selectedSeat.label}」？\n已进入会话的消息不会被撤回，未交给 DSH 的消息会取消。`)) void doCommand('解绑', 'binding.unbind', { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, bindingEpoch: selectedSeat.bindingEpoch }) }}>解绑</button>
                        </>
                      : <button className="sm-btn primary" disabled={busy} onClick={() => setModal({ type: 'bind', seatId: selectedSeat.id })}>按 ID 绑定</button>}
                  </div>
                </div> : <div className="sm-empty">还没有席位。先新增席位，再按 ID 绑定一个已有的普通会话。</div>}
              </div>
            </section>
            <div className="sm-dashboard-side">
              <section className="sm-panel">
                <div className="sm-panel-head">
                  <div>
                    <div className="sm-panel-title has-icon"><span className="sm-panel-icon collab"><PanelIcon kind="collab" /></span>跨 Agent 协作</div>
                    <div className="sm-panel-sub">点击泳道标记可联动事件详情；只读，不发送消息。</div>
                  </div>
                  <Pill title="匹配的消息 / 全部消息，以及参与泳道数">{collabMessages.length}/{messages.length} 条记录 · {collabLanes.length} 条泳道</Pill>
                </div>
                <div className="sm-panel-body">
                  <div className="sm-timeline-toolbar">
                    <input className="sm-input sm-timeline-search" value={collabSearch} onChange={event => setCollabSearch(event.target.value)} placeholder="搜索协作记录…" aria-label="搜索协作记录" />
                    <div className="sm-timeline-toggle" role="group" aria-label="协作时间方向">
                      {[['latest', '最新'], ['earliest', '最早']].map(([key, label]) =>
                        <button key={key} type="button" className={collabOrder === key ? 'active' : ''} aria-pressed={collabOrder === key} onClick={() => setCollabOrder(key)}>{label}</button>)}
                    </div>
                  </div>
                  {collabLanes.length === 0
                    ? <div className="sm-timeline-empty">{messages.length === 0 ? '还没有经过本矩阵的协作消息。' : '没有符合搜索条件的协作记录。'}</div>
                    : <div className="sm-timeline">
                        <div className="sm-timeline-grid">
                          <div className="sm-timeline-axis-label" />
                          <div className="sm-timeline-axis" aria-hidden="true">
                            <span>{axisClock(collabAxisStart)}</span>
                            <span>{axisClock((collabAxisStart + collabAxisEnd) / 2)}</span>
                            <span>{axisClock(collabAxisEnd)}</span>
                          </div>
                          {collabLanes.map(lane => <React.Fragment key={lane.key}>
                            <div className="sm-lane-label">
                              <span className={`sm-lane-avatar ${laneTone(lane)}`} aria-hidden="true">{laneInitial(lane)}</span>
                              <div className="sm-lane-text">
                                <div className="sm-lane-name">{lane.label}{lane.seat && lane.key === matrix.primarySeatId && <Pill tone="brand">主控</Pill>}</div>
                                <div className="sm-lane-sub" title={`${lane.kind === 'human' ? '外部输入' : `${lane.usage > 0 ? `${fmtTokens(lane.usage)} Token · ` : ''}${lane.running ? '运行中' : '休眠'}`} · ${lane.taskCount} 个任务 · ${lane.messages.length} 个事件`}>{lane.kind === 'human' ? `外部输入 · ${lane.messages.length} 个事件` : `${lane.taskCount} 个任务 · ${lane.messages.length} 个事件`}</div>
                              </div>
                            </div>
                            <div className="sm-lane-track">
                              {lane.messages.map(message => {
                                const time = messageTime(message)
                                const isSource = lane.kind === 'human' ? message.origin === 'human' : message.originSeatId === lane.key
                                const isTarget = lane.kind === 'seat' && message.targetSeatId === lane.key
                                if (!isSource && !isTarget) return null
                                const kind = eventKindOf(message, matrix.primarySeatId)
                                return <button key={`${lane.key}-${message.id}`} type="button" className={`sm-timeline-marker ${isSource ? 'source' : 'target'} ${eventSelectedId === message.id ? 'selected' : ''}`} style={{ left: `${collabPercent(time)}%` }} data-kind={kind} aria-label={`${fmtTime(time)} ${sourceName(message)} 到 ${targetName(message)}，${eventKindLabel(kind)}`} title={`${fmtTime(time)} ${sourceName(message)} → ${targetName(message)} · ${eventKindLabel(kind)} · ${statusLabel(message.status)}\n${message.text}`} onClick={() => openEvent(message)} />
                              })}
                            </div>
                          </React.Fragment>)}
                        </div>
                      </div>}
                  <div className="sm-timeline-legend">
                    <span><i className="delegate" />委派</span>
                    <span><i className="report" />回报</span>
                    <span><i className="message" />消息</span>
                    <span className="sm-subtle">实心=来源 · 空心=接收</span>
                  </div>
                </div>
              </section>
              <section className="sm-panel">
                <div className="sm-panel-head">
                  <div>
                    <div className="sm-panel-title has-icon"><span className="sm-panel-icon tasks"><PanelIcon kind="tasks" /></span>协作任务</div>
                    <div className="sm-panel-sub">验收通过后自动完成；点击查看全部进入任务页。</div>
                  </div>
                  <div className="sm-row" style={{ gap: 6 }}>
                    <Pill title="已了结（完成/取消/被取代）/ 全部工作项">{settledTasks}/{tasks.length} 个工作项</Pill>
                    <button className="sm-btn" disabled={busy} onClick={() => setTab('tasks')}>查看全部</button>
                  </div>
                </div>
                <div className="sm-panel-body">
                  <div className="sm-task-panel-toolbar">
                    <div className="sm-filter-tabs" role="group" aria-label="任务状态筛选">
                      {taskTabs.map(([key, label]) => <button key={key} type="button" className={`sm-filter-tab ${taskFilter === key ? 'active' : ''}`} aria-pressed={taskFilter === key} onClick={() => setTaskFilter(key)}>{label}</button>)}
                    </div>
                    <input className="sm-input sm-task-search" value={taskSearch} onChange={event => setTaskSearch(event.target.value)} placeholder="搜索工作项…" aria-label="搜索工作项" />
                  </div>
                  {filteredTasks.length === 0
                    ? <div className="sm-task-panel-empty">{tasks.length === 0 ? '暂无任务——团队任务与人工验收会在这里出现。' : '没有符合筛选条件的工作项。'}</div>
                    : <div className="sm-task-list">
                        {filteredTasks.slice(0, 6).map(task => <div className="sm-task-row" key={task.id}>
                          <div className="sm-task-row-main">
                            <div className="sm-task-row-title" title={task.title}>{task.title}</div>
                            <div className="sm-task-row-meta">{[...new Set((task.assignments ?? []).filter(a => !a.supersededAt).map(a => seatName(a.seatId)))].join('、') || '未分派'}{task.dependencies?.length ? ` · 依赖 ${task.dependencies.length} 项` : ''} · 更新 {fmtTime(task.updatedAt)}</div>
                          </div>
                          <div className="sm-task-row-pills">
                            <Pill tone={taskStatusTone(task.status)}>{taskLabel(task.status)}</Pill>
                            {task.status !== 'superseded' && <Pill tone={task.acceptance === 'accepted' ? 'good' : task.acceptance === 'returned' ? 'error' : 'warn'}>{acceptanceLabel(task.acceptance)}</Pill>}
                            {task.health?.stale && <Pill tone="warn">健康告警</Pill>}
                          </div>
                        </div>)}
                        {filteredTasks.length > 6 && <button className="sm-btn" disabled={busy} onClick={() => setTab('tasks')}>还有 {filteredTasks.length - 6} 项，查看全部</button>}
                      </div>}
                </div>
              </section>
            </div>
          </div>
          <section className="sm-panel sm-event-panel">
            <div className="sm-panel-head">
              <div>
                <div className="sm-panel-title has-icon"><span className="sm-panel-icon events"><PanelIcon kind="events" /></span>事件检查</div>
                <div className="sm-panel-sub">类型按方向派生：成员→主控为回报，主控→成员为委派，其余为消息；点击事件查看回执与参与者。</div>
              </div>
              <span className="sm-event-count">显示 {visibleEvents.length} / {filteredEvents.length}</span>
            </div>
            <div className="sm-panel-body">
              <div className="sm-event-toolbar">
                <div className="sm-filter-tabs" role="group" aria-label="事件类型筛选">
                  {eventKinds.map(key => <button key={key} type="button" className={`sm-filter-tab ${eventType === key ? 'active' : ''}`} aria-pressed={eventType === key} onClick={() => setEventType(key)}>{eventTabLabel[key]} {kindCounts[key]}</button>)}
                </div>
                <div className="sm-event-secondary">
                  <select className="sm-select sm-event-source" value={eventSource} onChange={event => setEventSource(event.target.value)} aria-label="事件来源筛选">
                    <option value="all">全部来源</option>
                    <option value="human">人工</option>
                    <option value="agent">会话</option>
                  </select>
                  <input className="sm-input sm-event-search" value={eventSearch} onChange={event => setEventSearch(event.target.value)} placeholder="搜索消息、席位或状态…" aria-label="搜索事件" />
                </div>
              </div>
              <div className="sm-event-layout">
                <div className="sm-event-list">
                  {visibleEvents.length === 0
                    ? <div className="sm-event-empty">{messages.length === 0 ? '这个矩阵还没有经过的消息。' : '没有符合筛选条件的事件。'}</div>
                    : visibleEvents.map(message => {
                        const kind = eventKindOf(message, matrix.primarySeatId)
                        const source = sourceParticipant(message)
                        return <button type="button" className={`sm-event-item ${selectedEvent?.id === message.id ? 'selected' : ''}`} key={message.id} onClick={() => setEventSelectedId(message.id)}>
                          <div className="sm-event-item-head">
                            <span className={`sm-event-avatar ${source.tone}`} aria-hidden="true">{source.initial}</span>
                            <span className="sm-event-route"><span>{sourceName(message)}</span><span className="sm-subtle">→</span><span>{targetName(message)}</span></span>
                            <Pill tone={eventKindTone(kind)}>{eventKindLabel(kind)}</Pill>
                          </div>
                          <div className="sm-event-text">{message.text}</div>
                          <div className="sm-event-meta"><span>{fmtTime(message.createdAt ?? message.queuedAt)}</span><span className="sm-mono">{shortId(message.id)} · hop {message.hop} · {statusLabel(message.status)}</span></div>
                        </button>
                      })}
                </div>
                <div className="sm-event-detail">
                  {selectedEvent
                    ? <EventDetailPanel
                        key={selectedEvent.id}
                        message={selectedEvent}
                        kind={eventKindOf(selectedEvent, matrix.primarySeatId)}
                        source={sourceParticipant(selectedEvent)}
                        target={targetParticipant(selectedEvent)}
                        targetName={targetName(selectedEvent)}
                      />
                    : <div className="sm-event-empty">选择事件查看回执链。</div>}
                </div>
              </div>
            </div>
          </section>
        </div>
      }
      const renderPane = (seat, large = false) => {
        const binding = seat?.binding
        if (!seat || !binding) return <div className="sm-card"><div className="sm-empty">该席位尚未绑定会话。</div></div>
        const pane = (snapshot.panes ?? []).find(item => item.sessionId === binding.sessionId)
        const session = candidateSessions.find(item => item.sessionId === binding.sessionId)
        const related = (snapshot.messages ?? []).filter(message => message.originSeatId === seat.id || message.targetSeatId === seat.id).slice(-8)
        const activities = pane?.activities ?? []
        const live = wsState === 'live'
        return <div className={`sm-card sm-pane`} key={seat.id}>
          <div className="sm-pane-head">
            <div>
              <div className="sm-seat-title">{seat.label} {matrix.primarySeatId === seat.id && <Pill tone="brand">主控</Pill>} {seat.createdBy === 'agent' && <Pill tone="brand">主控创建</Pill>} {seat.held && <Pill tone="warn">人工接管</Pill>}</div>
              <div className="sm-subtle" style={{ marginTop: 4 }}>{session?.running ? '运行中' : '休眠或未启动'} · {shortId(seat.id)} · 绑定 {binding.bindingEpoch}</div>
            </div>
            <div className="sm-row">
              <Pill tone={live ? 'good' : pane?.status === 'degraded' ? 'error' : 'neutral'}>{live ? '实时事件' : pane?.status === 'degraded' ? '读取降级' : '只读快照'}</Pill>
              <button className="sm-btn" onClick={() => { setSelectedSeatId(seat.id); setMonitorMode('focus') }}>专注</button>
              <button className="sm-btn" onClick={() => openNative(seat)}>打开会话</button>
            </div>
          </div>
          {seat.persona && <div className="sm-persona" title="预设人设"><strong>预设人设</strong><span className="sm-persona-text">{seat.persona}</span></div>}
          <div>
            <div className="sm-subtle" style={{ marginBottom: 6 }}>会话公开活动（{activities.length}）</div>
            <div className="sm-activity">
              {activities.length === 0 && <div className="sm-subtle">没有可读取的会话活动。打开本窗口不会唤醒会话。</div>}
              {activities.slice(-(large ? 30 : 12)).map((activity, index) => <div className="sm-activity-item" key={`${activity.seq}-${index}`}>
                <div className="meta">{fmtTime(activity.time)} · {activity.kind === 'user' ? '用户消息' : activity.kind === 'assistant' ? '助手消息' : activity.kind === 'turn-start' ? `轮次 ${activity.turn} 开始` : activity.kind === 'turn-end' ? `轮次 ${activity.turn} 结束：${activity.reason}` : activity.kind === 'tool-call' ? `工具 ${activity.name ?? ''}` : '工具结果'}</div>
                {activity.text ?? (activity.reason ? `${activity.reason}` : '')}
              </div>)}
            </div>
          </div>
          <div>
            <div className="sm-subtle" style={{ marginBottom: 6 }}>Matrix 定向消息</div>
            <div className="sm-log">
              {related.length === 0 && <div className="sm-subtle">还没有经过本矩阵的消息。</div>}
              {related.map(message => <div className={`sm-msg ${message.origin === 'agent' ? 'agent' : ''}`} key={message.id}>
                <div><strong>{message.origin === 'human' ? '人工' : (seats.find(item => item.id === message.originSeatId)?.label ?? '会话')} → {seats.find(item => item.id === message.targetSeatId)?.label ?? '席位'}</strong> · {statusLabel(message.status)}</div>
                <div>{message.text}</div>
              </div>)}
            </div>
          </div>
          {large && <div>
            <div className="sm-subtle" style={{ marginBottom: 6 }}>近期投递证据</div>
            <div className="sm-log">
              {related.slice(-4).reverse().map(message => <div className="sm-activity-item" key={`${message.id}-ev`}>
                <div className="meta">{shortId(message.id)} · {statusLabel(message.status)} · hop {message.hop}</div>
                {(message.evidence ?? []).slice(-4).map((evidence, index) => <div key={index}>{fmtTime(evidence.at)} · {evidence.kind}{evidence.turn != null ? ` · 轮次 ${evidence.turn}` : ''}</div>)}
              </div>)}
            </div>
          </div>}
        </div>
      }

      const renderMonitor = () => {
        if (monitorMode === 'overview') return renderOverview()
        if (monitorMode === 'split') {
          return <div className="sm-shell" style={{ gap: 12 }}>
            <div className="sm-card flat sm-monitor-control">
              <div className="sm-monitor-control-head">
                <div>
                  <strong>分屏席位</strong>
                  <div className="sm-subtle">最多四窗，只读；连接中断时保留最后快照并明确标记。</div>
                </div>
                <Pill tone={effectiveSplit.length > 0 ? 'brand' : 'neutral'}>{effectiveSplit.length} / 4 窗</Pill>
              </div>
              <div className="sm-monitor-seat-picker">
                {boundSeats.length === 0 && <span className="sm-subtle">请先绑定至少一个席位。</span>}
                {boundSeats.map(seat => <label className="sm-check-label" key={seat.id}><input type="checkbox" checked={effectiveSplit.includes(seat.id)} onChange={() => toggleSplit(seat.id)} />{seat.label}</label>)}
              </div>
            </div>
            <div className="sm-pane-grid">
              {splitSeats.length === 0 && <div className="sm-card"><div className="sm-empty">还没有可显示的已绑定席位。</div></div>}
              {splitSeats.map(seat => renderPane(seat, false))}
            </div>
          </div>
        }
        return <div className="sm-shell" style={{ gap: 12 }}>
          <div className="sm-card flat sm-monitor-control">
            <div className="sm-monitor-control-head">
              <div>
                <strong>专注席位</strong>
                <div className="sm-subtle">在单个大窗口中查看公开活动与矩阵消息；只读，不会唤醒会话。</div>
              </div>
              {selectedSeat && <Pill tone={selectedSeat.binding ? (selectedSeat.held ? 'warn' : 'brand') : 'neutral'}>{selectedSeat.binding ? (selectedSeat.held ? '人工接管' : (matrix.primarySeatId === selectedSeat.id ? '主控' : '已绑定')) : '未绑定'}</Pill>}
            </div>
            <div className="sm-row sm-monitor-focus-actions">
              <select className="sm-select" style={{ width: 'auto', minWidth: 160 }} value={selectedSeat?.id ?? ''} onChange={event => setSelectedSeatId(event.target.value)}>
                {seats.map(seat => <option key={seat.id} value={seat.id}>{seat.label}</option>)}
              </select>
              {selectedSeat && matrix.primarySeatId !== selectedSeat.id && <button className="sm-btn" disabled={busy} onClick={() => doCommand('指定主控', 'primary.set', { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch })}>设为主控</button>}
              {selectedSeat?.binding && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'send', seatId: selectedSeat.id })}>发消息</button>}
              {selectedSeat?.binding && <button className="sm-btn danger" disabled={busy} onClick={() => doCommand('停止当前轮', 'runtime.stop', { seatId: selectedSeat.id }, { matrixRevision: matrix.revision, controlEpoch: matrix.controlEpoch, bindingEpoch: selectedSeat.bindingEpoch })}>停止当前轮（保留队列）</button>}
              {selectedSeat?.binding && <button className="sm-btn danger" disabled={busy} onClick={() => requestClearConfirmation(selectedSeat)}>清队并停止</button>}
            </div>
          </div>
          {selectedSeat ? renderPane(selectedSeat, true) : <div className="sm-card"><div className="sm-empty">没有席位。</div></div>}
        </div>
      }

      const renderGraph = () => {
        const relationQueryValue = relationQuery.trim().toLowerCase()
        const matchesRelationSearch = seat => {
          if (!relationQueryValue) return true
          const values = [
            seat.id, seat.label, seat.persona, seat.agentPreset, seat.binding?.sessionId,
            seat.createdBy === 'agent' ? '主控创建' : '人工创建',
            seat.held ? '人工接管' : '正常',
            seat.binding ? '已绑定' : '未绑定',
          ]
          return values.some(value => String(value ?? '').toLowerCase().includes(relationQueryValue))
        }
        const searchedSeats = seats.filter(matchesRelationSearch)
        const seatFilterDefs = [
          ['all', '全部', searchedSeats.length],
          ['bound', '已绑定', searchedSeats.filter(seat => seat.binding).length],
          ['unbound', '未绑定', searchedSeats.filter(seat => !seat.binding).length],
          ['primary', '主控', searchedSeats.filter(seat => matrix.primarySeatId === seat.id).length],
          ['held', '接管', searchedSeats.filter(seat => seat.held).length],
        ]
        const filteredSeats = searchedSeats.filter(seat => {
          if (relationFilter === 'bound') return !!seat.binding
          if (relationFilter === 'unbound') return !seat.binding
          if (relationFilter === 'primary') return matrix.primarySeatId === seat.id
          if (relationFilter === 'held') return !!seat.held
          return true
        })
        const relationSelectedSeat = filteredSeats.find(seat => seat.id === selectedSeat?.id) ?? filteredSeats[0] ?? null
        const boundCount = seats.filter(seat => seat.binding).length
        const heldCount = seats.filter(seat => seat.held).length
        const agentCreatedCount = seats.filter(seat => seat.createdBy === 'agent').length
        const visiblePrimary = primarySeat && filteredSeats.some(seat => seat.id === primarySeat.id) ? primarySeat : null
        const centerX = 380, centerY = 230
        const relationNodes = filteredSeats.map((seat, index) => {
          if (visiblePrimary && seat.id === visiblePrimary.id) return { ...seat, x: centerX, y: centerY }
          const others = filteredSeats.filter(item => !visiblePrimary || item.id !== visiblePrimary.id)
          const position = others.findIndex(item => item.id === seat.id)
          const angle = (-Math.PI / 2) + (Math.PI * 2 * position / Math.max(others.length, 1))
          return {
            ...seat,
            x: visiblePrimary ? centerX + Math.cos(angle) * 190 : 130 + index * 140,
            y: visiblePrimary ? centerY + Math.sin(angle) * 160 : 200,
          }
        })
        const clearRelationFilters = () => { setRelationFilter('all'); setRelationQuery('') }
        const selectedMessages = relationSelectedSeat
          ? (snapshot.messages ?? []).filter(message => message.originSeatId === relationSelectedSeat.id || message.targetSeatId === relationSelectedSeat.id)
          : []
        return <div className="sm-shell" style={{ gap: 12 }}>
          <div className="sm-relation-toolbar">
            <div className="sm-relation-toolbar-copy">
              <div className="sm-eyebrow">SESSION MATRIX / 关系</div>
              <div className="sm-relation-toolbar-title">关系中心</div>
              <div className="sm-hint">边只表示显式的主控/成员协调关系；不推断 DSH 父子关系，不复制会话历史。</div>
            </div>
            <div className="sm-relation-toolbar-actions">
              <Pill tone={primarySeat?.binding ? 'brand' : 'warn'}>主控：{primarySeat?.label ?? '未指定'}</Pill>
              <div className="sm-relation-stats">
                <span><strong>{seats.length}</strong> 席位</span>
                <span><strong>{boundCount}</strong> 已绑定</span>
                <span><strong>{heldCount}</strong> 接管</span>
                <span><strong>{agentCreatedCount}</strong> 主控创建</span>
              </div>
            </div>
          </div>
          <section className="sm-card sm-relation-directory">
            <div className="sm-relation-directory-head">
              <div>
                <div className="sm-card-title">席位目录</div>
                <div className="sm-subtle">选择席位后，关系图和右侧详情同步切换。</div>
              </div>
              <span className="sm-subtle">显示 {filteredSeats.length} / {seats.length}</span>
            </div>
            <div className="sm-relation-controls">
              <div className="sm-relation-filters" role="group" aria-label="席位筛选">
                {seatFilterDefs.map(([key, label, count]) => <button type="button" key={key} className={`sm-relation-filter ${relationFilter === key ? 'active' : ''}`} aria-pressed={relationFilter === key} onClick={() => setRelationFilter(key)}><span>{label}</span><strong>{count}</strong></button>)}
              </div>
              <input className="sm-input sm-relation-search" value={relationQuery} onChange={event => setRelationQuery(event.target.value)} placeholder="搜索席位、会话或人设…" aria-label="搜索席位" />
            </div>
            {seats.length === 0
              ? <div className="sm-relation-empty">还没有席位。请先在监控页新增席位并绑定普通会话。</div>
              : filteredSeats.length === 0
                ? <div className="sm-relation-empty">
                    <div>没有符合条件的席位。</div>
                    <button type="button" className="sm-btn" onClick={clearRelationFilters}>清除筛选</button>
                  </div>
                : <div className="sm-relation-seat-grid">
                    {filteredSeats.map(seat => {
                      const isPrimary = matrix.primarySeatId === seat.id
                      return <button type="button" key={seat.id} className={`sm-relation-seat ${relationSelectedSeat?.id === seat.id ? 'active' : ''}`} aria-pressed={relationSelectedSeat?.id === seat.id} onClick={() => setSelectedSeatId(seat.id)}>
                        <span className={`sm-relation-seat-avatar ${seat.held ? 'held' : ''}`}>{seat.label.slice(0, 1)}</span>
                        <span className="sm-relation-seat-main">
                          <span className="sm-relation-seat-title">{seat.label}</span>
                          <span className="sm-relation-seat-pills">
                            {isPrimary ? <Pill tone="brand">主控</Pill> : seat.binding ? <Pill>成员</Pill> : <Pill tone="neutral">未绑定</Pill>}
                            {seat.createdBy === 'agent' && <Pill tone="brand">主控创建</Pill>}
                            {seat.held && <Pill tone="warn">人工接管</Pill>}
                          </span>
                          <span className="sm-relation-seat-meta">{seat.binding ? `会话 ${shortSessionId(seat.binding.sessionId)}` : '未绑定会话'}{seat.agentPreset ? ` · ${seat.agentPreset}` : ''}</span>
                          {seat.persona && <span className="sm-relation-seat-persona">{seat.persona}</span>}
                        </span>
                      </button>
                    })}
                  </div>}
          </section>
          <div className="sm-relation-layout">
            <section className="sm-panel sm-relation-graph-panel">
              <div className="sm-panel-head">
                <div>
                  <div className="sm-panel-title">席位关系图</div>
                  <div className="sm-panel-sub">选择节点同步右侧席位详情；边只有在主控和已绑定成员都可见时显示。</div>
                </div>
                <div className="sm-relation-legend">
                  <span className="sm-relation-legend-item"><i className="sm-relation-legend-dot primary" />主控</span>
                  <span className="sm-relation-legend-item"><i className="sm-relation-legend-dot member" />已绑定成员</span>
                  <span className="sm-relation-legend-item"><i className="sm-relation-legend-dot unbound" />未绑定</span>
                  <span className="sm-relation-legend-item"><i className="sm-relation-legend-dot held" />人工接管</span>
                </div>
              </div>
              <div className="sm-panel-body">
                <div className="sm-relation-graph-scroll">
                  <svg className="sm-graph" viewBox="0 0 760 460" role="img" aria-label="Session Matrix 关系图">
                    {visiblePrimary && relationNodes.filter(node => node.id !== visiblePrimary.id && node.binding).map(node =>
                      <line key={`edge-${node.id}`} className="edge" x1={centerX} y1={centerY} x2={node.x} y2={node.y} />)}
                    {relationNodes.map(node => <g key={node.id} className={`node ${matrix.primarySeatId === node.id ? 'primary' : ''} ${node.held ? 'held' : ''} ${relationSelectedSeat?.id === node.id ? 'selected' : ''} ${!node.binding ? 'unbound' : ''}`} onClick={() => setSelectedSeatId(node.id)}>
                      <circle cx={node.x} cy={node.y} r={34} />
                      <text textAnchor="middle" x={node.x} y={node.y + 4}>{node.label.slice(0, 8)}</text>
                      <text className="sub" textAnchor="middle" x={node.x} y={node.y + 55}>{node.binding ? (matrix.primarySeatId === node.id ? '主控' : '成员') : '未绑定'}</text>
                    </g>)}
                    {relationNodes.length === 0 && <text textAnchor="middle" x={centerX} y={230}>没有符合筛选的席位</text>}
                    {!visiblePrimary && relationNodes.length > 0 && <text textAnchor="middle" x={centerX} y={40}>尚未指定主控；当前没有协调边</text>}
                  </svg>
                </div>
              </div>
            </section>
            <section className="sm-panel sm-relation-inspector">
              <div className="sm-panel-head">
                <div>
                  <div className="sm-panel-title">选中席位</div>
                  <div className="sm-panel-sub">{relationSelectedSeat ? relationSelectedSeat.label : '在席位目录或关系图上选择一个席位'}</div>
                </div>
                {relationSelectedSeat && <div className="sm-relation-inspector-pills">
                  {matrix.primarySeatId === relationSelectedSeat.id ? <Pill tone="brand">主控</Pill> : relationSelectedSeat.binding ? <Pill>成员</Pill> : <Pill tone="neutral">未绑定</Pill>}
                  {relationSelectedSeat.held && <Pill tone="warn">人工接管</Pill>}
                </div>}
              </div>
              <div className="sm-panel-body">
                {relationSelectedSeat ? <>
                  <div className="sm-relation-facts">
                    <div className="sm-relation-fact"><span>角色</span><strong>{matrix.primarySeatId === relationSelectedSeat.id ? '主控' : '成员'}</strong></div>
                    <div className="sm-relation-fact"><span>创建来源</span><strong>{relationSelectedSeat.createdBy === 'agent' ? '主控创建' : '人工创建'}</strong></div>
                    <div className="sm-relation-fact"><span>接管</span><strong>{relationSelectedSeat.held ? '人工接管' : '正常'}</strong></div>
                    <div className="sm-relation-fact"><span>Agent 预设</span><strong>{relationSelectedSeat.agentPreset ?? 'DSH 默认'}</strong></div>
                  </div>
                  <div className="sm-relation-persona">
                    <div className="sm-subtle">人设</div>
                    <div className="sm-relation-persona-text">{relationSelectedSeat.persona || '未设置'}</div>
                  </div>
                  <div className="sm-relation-binding">
                    <div className="sm-subtle">绑定会话</div>
                    <div className="sm-relation-session">{relationSelectedSeat.binding ? relationSelectedSeat.binding.sessionId : '未绑定'}</div>
                  </div>
                  <div className="sm-actions">
                    {relationSelectedSeat.binding && <button type="button" className="sm-btn" onClick={() => { setMonitorMode('focus'); setTab('monitor') }}>打开专注</button>}
                    {relationSelectedSeat.binding && <button type="button" className="sm-btn" onClick={() => openNative(relationSelectedSeat)}>原生会话</button>}
                    {relationSelectedSeat.binding && <button type="button" className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'send', seatId: relationSelectedSeat.id })}>发消息</button>}
                    {!currentGroupArchived && <button type="button" className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'persona', seatId: relationSelectedSeat.id })}>编辑人设</button>}
                  </div>
                  <hr className="sm-divider" />
                  <div className="sm-subtle">最近定向消息</div>
                  <div className="sm-log sm-relation-messages">
                    {selectedMessages.slice(-5).reverse().map(message => <div className="sm-msg" key={message.id}>
                      <strong>{seats.find(item => item.id === message.originSeatId)?.label ?? '人工'} → {seats.find(item => item.id === message.targetSeatId)?.label ?? '席位'}</strong> · {statusLabel(message.status)}
                      <div>{message.text}</div>
                    </div>)}
                    {selectedMessages.length === 0 && <div className="sm-relation-message-empty">暂无定向消息。</div>}
                  </div>
                </> : <div className="sm-empty">选择一个席位查看详情。</div>}
              </div>
            </section>
          </div>
        </div>
      }

      const renderConfig = () => {
        if (!configDraft) return <div className="sm-shell"><div className="sm-panel"><div className="sm-empty">正在载入配置…</div></div></div>
        const readOnly = currentGroupArchived || busy !== null
        const scanEnvironment = snapshot.scanEnvironment ?? {}
        const envDisabled = scanEnvironment.autoClaimDisabledByEnv || scanEnvironment.autoReviewDisabledByEnv
        const savedDraft = configDraftFromLimits(snapshot?.limits)
        const changedFields = CONFIG_FIELDS.filter(field => String(configDraft[field.key]) !== String(savedDraft[field.key]))
        const changedKeys = new Set(changedFields.map(field => field.key))
        const activeGroup = CONFIG_GROUPS.find(group => group.key === configSection) ?? CONFIG_GROUPS[0]
        const activeFields = CONFIG_FIELDS.filter(field => field.group === activeGroup.key)
        const toggleFields = activeFields.filter(field => field.type === 'toggle')
        const numberFields = activeFields.filter(field => field.type === 'number')
        const hasChanges = changedFields.length > 0
        return <div className="sm-shell" style={{ gap: 12 }}>
          <form className="sm-config-form" onSubmit={saveConfig}>
            <div className="sm-config-toolbar">
              <div className="sm-config-toolbar-copy">
                <div className="sm-eyebrow">SESSION MATRIX / 配置</div>
                <div className="sm-config-toolbar-title">配置中心</div>
                <div className="sm-hint">仅修改当前团体；保存在 Matrix 数据中，不重启 DSH、不改变控制模式。已有自动链保留创建时的跳数/消息/轮次/窗口预算。</div>
              </div>
              <div className="sm-config-toolbar-actions">
                {hasChanges ? <Pill tone="warn">未保存 {changedFields.length} 项</Pill> : <span className="sm-config-synced">已同步</span>}
                <button type="button" className="sm-btn" disabled={busy} title="放弃未保存修改并重新读取当前团体配置" onClick={reloadConfigDraft}>重新载入</button>
                <button type="submit" className="sm-btn primary" disabled={readOnly || !hasChanges}>{busy === '保存配置' ? '保存中…' : '保存配置'}</button>
              </div>
            </div>
            {currentGroupArchived && <div className="sm-alert">当前团体已归档，只读。恢复团体后才能保存配置。</div>}
            {envDisabled && <div className="sm-alert">当前 Host 通过环境变量禁用了{scanEnvironment.autoClaimDisabledByEnv ? '自动领取' : ''}{scanEnvironment.autoClaimDisabledByEnv && scanEnvironment.autoReviewDisabledByEnv ? '和' : ''}{scanEnvironment.autoReviewDisabledByEnv ? '自动评审' : ''}。页面中的对应开关不会恢复扫描；请先移除环境变量并重启 Host。</div>}
            <div className="sm-config-layout">
              <aside className="sm-config-side">
                <div className="sm-config-side-panel">
                  <div className="sm-config-side-head">
                    <div className="sm-config-side-title">当前团体配置</div>
                    <div className="sm-config-side-group">{currentGroup?.name ?? '当前团体'}</div>
                    <div className="sm-config-side-path">{currentGroup?.projectPath ?? '未绑定项目目录'}</div>
                    <Pill tone="brand">仅影响当前团体</Pill>
                  </div>
                  <nav className="sm-config-nav" aria-label="配置分组">
                    {CONFIG_GROUPS.map(group => {
                      const groupFields = CONFIG_FIELDS.filter(field => field.group === group.key)
                      const dirtyCount = groupFields.filter(field => changedKeys.has(field.key)).length
                      const active = group.key === activeGroup.key
                      return <button
                        key={group.key}
                        type="button"
                        className={`sm-config-nav-btn ${active ? 'active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setConfigSection(group.key)}
                      >
                        <span className="sm-config-nav-main">
                          <span className="sm-config-nav-title">{group.title}</span>
                          {dirtyCount > 0 && <span className="sm-config-nav-dot" title={`未保存 ${dirtyCount} 项`} />}
                        </span>
                        <span className="sm-config-nav-meta">{groupFields.length} 项{active ? ' · 当前' : ''}</span>
                      </button>
                    })}
                  </nav>
                  <div className="sm-config-side-foot">
                    <button type="button" className="sm-btn" disabled={readOnly} onClick={() => setModal({ type: 'config-reset' })}>恢复默认</button>
                    <span className="sm-hint">恢复会覆盖当前团体的全部配置，不影响其他团体。</span>
                  </div>
                </div>
              </aside>
              <section className="sm-config-main-card">
                <div className="sm-config-card-head">
                  <div>
                    <div className="sm-panel-title">{activeGroup.title}</div>
                    <div className="sm-hint">{activeGroup.hint}</div>
                  </div>
                  <Pill tone="neutral">{activeFields.length} 项</Pill>
                </div>
                {toggleFields.length > 0 && <div className="sm-config-switch-list">
                  {toggleFields.map(field => <label className="sm-config-switch-row" key={field.key}>
                    <span className="sm-config-switch-copy">
                      <strong>{field.label}</strong>
                      <span className="sm-hint">{field.hint}</span>
                    </span>
                    <input
                      className="sm-switch"
                      type="checkbox"
                      role="switch"
                      name={field.key}
                      checked={!!configDraft[field.key]}
                      disabled={readOnly}
                      onChange={event => updateConfigDraft(field.key, event.target.checked)}
                    />
                  </label>)}
                </div>}
                {toggleFields.length > 0 && numberFields.length > 0 && <div className="sm-config-subhead">并发与队列</div>}
                {numberFields.length > 0 && <div className="sm-config-fields">
                  {numberFields.map(field => <label className="sm-config-field" key={field.key}>
                    <span className="sm-field-label">{field.label}</span>
                    <span className="sm-config-input-wrap">
                      <input
                        className="sm-input"
                        name={field.key}
                        type="number"
                        inputMode="decimal"
                        value={configDraft[field.key] ?? ''}
                        min={field.min}
                        max={field.max}
                        step={field.step}
                        disabled={readOnly}
                        onChange={event => updateConfigDraft(field.key, event.target.value)}
                      />
                      {field.unitLabel && <span className="sm-config-unit">{field.unitLabel}</span>}
                    </span>
                    <span className="sm-hint">{field.hint}</span>
                  </label>)}
                </div>}
              </section>
            </div>
          </form>
        </div>
      }

      const renderTasks = () => {
        const tasks = snapshot.tasks ?? []
        const taskColumns = [
          ['open', '待处理'], ['in_progress', '进行中'], ['blocked', '阻塞'], ['review', '待复核'], ['done', '完成'], ['superseded', '被取代'],
        ]
        const effectiveReviewer = seats.find(seat => seat.id === (matrix?.effectiveReviewerSeatId ?? matrix?.reviewerSeatId)) ?? null
        const query = taskQuery.trim().toLowerCase()
        const matchesTaskSearch = task => {
          if (!query) return true
          const assignees = [...new Set((task.assignments ?? [])
            .filter(assignment => !assignment.supersededAt)
            .map(assignment => seats.find(seat => seat.id === assignment.seatId)?.label ?? ''))]
            .join(' ')
          const dependencies = (task.dependencies ?? [])
            .map(depId => tasks.find(item => item.id === depId)?.title ?? '')
            .join(' ')
          const children = (childrenByParent.get(task.id) ?? []).map(child => child.title).join(' ')
          return [task.id, task.title, task.description, taskLabel(task.status), assignees, dependencies, children]
            .some(value => String(value ?? '').toLowerCase().includes(query))
        }
        const inStatus = (task, status) => status === 'done'
          ? task.status === 'done' || task.status === 'cancelled'
          : task.status === status
        const searchedTasks = tasks.filter(matchesTaskSearch)
        const filteredTasks = searchedTasks.filter(task => taskStatusFilter === 'all' || inStatus(task, taskStatusFilter))
        const summary = [
          ['all', '全部', searchedTasks.length],
          ...taskColumns.map(([key, label]) => [key, label, searchedTasks.filter(task => inStatus(task, key)).length]),
        ]
        const visibleColumns = taskStatusFilter === 'all'
          ? taskColumns
          : taskColumns.filter(([key]) => key === taskStatusFilter)
        const clearTaskFilters = () => { setTaskStatusFilter('all'); setTaskQuery('') }
        const submitTask = (form, withDispatch) => {
          if (busy) return
          if (!form.reportValidity()) return
          const data = new FormData(form)
          const title = data.get('title')
          const description = data.get('description')
          const dependencies = data.getAll('deps')
          const seatId = String(data.get('seatId') ?? '')
          const requiredRole = String(data.get('requiredRole') ?? '').trim() || undefined
          if (withDispatch && !seatId) {
            setToast({ kind: 'error', text: '请选择要分派的负责人席位。' })
            return
          }
          const target = withDispatch ? seats.find(seat => seat.id === seatId && seat.binding) : null
          if (withDispatch && !target) {
            setToast({ kind: 'error', text: '所选席位不可用，请刷新后重试。' })
            return
          }
          void run(withDispatch ? '创建并分派' : '创建任务', async () => {
            if (withDispatch) {
              await command('task.create', { title, description, dependencies, requiredRole, seatId: target.id }, {
                matrixRevision: matrix.revision, bindingEpoch: target.bindingEpoch,
              })
            } else {
              await command('task.create', { title, description, dependencies, requiredRole }, { matrixRevision: matrix.revision })
            }
            form.reset()
            setShowTaskCreate(false)
          })
        }
        const renderTaskCard = task => {
          const docs = snapshot.docs ?? []
          const assignments = task.assignments ?? []
          const activeAssignments = assignments.filter(assignment => !assignment.supersededAt)
          const children = childrenByParent.get(task.id) ?? []
          const isParent = children.length > 0
          const parentTask = task.parentTaskId ? tasks.find(item => item.id === task.parentTaskId) : null
          const settledChildren = children.filter(child => child.acceptance === 'accepted' || child.status === 'done' || child.status === 'superseded').length
          const superseded = task.status === 'superseded'
          const warnings = taskHealthWarnings(task)
          const supersededByLabel = task.supersededBy === 'owner'
            ? '人工'
            : (task.supersededBySeatId ? seatName(task.supersededBySeatId) : '主控')
          const replacement = task.replacedBy ? tasks.find(item => item.id === task.replacedBy) : null
          const claimSourceText = [...new Set(activeAssignments.map(assignment => assignment.claimedBy).filter(Boolean))]
            .map(value => value === 'auto' ? '自动领取' : value === 'member' ? '成员领取' : '')
            .filter(Boolean).join(' / ')
          return <div className="sm-card sm-task" key={task.id}>
            <div className="sm-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div className="sm-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <Pill tone={taskStatusTone(task.status)}>{taskLabel(task.status)}</Pill>
                {task.parentTaskId && <Pill>子任务</Pill>}
                {isParent && <Pill tone="brand">已拆分</Pill>}
                <div className="sm-task-title">{task.title}</div>
              </div>
              {!superseded && <Pill tone={task.acceptance === 'accepted' ? 'good' : task.acceptance === 'returned' ? 'error' : 'warn'}>{acceptanceLabel(task.acceptance)}</Pill>}
            </div>
            {task.description && <div className="sm-task-desc">{task.description}</div>}
            {!isParent && task.requiredRole && <div><span className="sm-task-role">负责职务 <strong>{task.requiredRole}</strong></span></div>}
            {isParent && <div className="sm-subtle">子任务进度：{settledChildren} / {children.length} 已完成、验收或取代 · 父任务状态与验收由子任务自动汇总</div>}
            {parentTask && <div className="sm-subtle">父任务：{parentTask.title}</div>}
            {isParent ? <div className="sm-subtasks">
              {children.map(child => {
                const childAssignees = [...new Set((child.assignments ?? [])
                  .filter(assignment => !assignment.supersededAt)
                  .map(assignment => seats.find(seat => seat.id === assignment.seatId)?.label ?? shortId(assignment.seatId)))].join('、')
                return <div className="sm-subtask" key={child.id}>
                  <div className="sm-subtask-main">
                    <div className="sm-subtask-title">{child.subtaskOrder ? `${child.subtaskOrder}. ` : ''}{child.title}</div>
                    <div className="sm-subtask-meta">{taskLabel(child.status)} · {childAssignees || '未分派'}</div>
                  </div>
                  {child.status !== 'superseded' && <Pill tone={child.acceptance === 'accepted' ? 'good' : child.acceptance === 'returned' ? 'error' : 'warn'}>{acceptanceLabel(child.acceptance)}</Pill>}
                </div>
              })}
            </div> : superseded
              ? <div className="sm-row"><Pill tone="neutral">已取代</Pill><span className="sm-subtle">终态；不计在办，不阻塞领取，依赖按已了结处理。</span></div>
              : <div className="sm-row">
                  <select className="sm-select" style={{ width: 'auto', fontSize: 12 }} value={task.status} disabled={busy || task.acceptance === 'accepted'} onChange={event => doCommand('更新任务', 'task.update', { taskId: task.id, status: event.target.value, version: task.version }, {})}>
                    {['open', 'in_progress', 'blocked', 'review', 'done', 'cancelled'].map(value => <option value={value} key={value}>{taskLabel(value)}</option>)}
                  </select>
                  {task.acceptance !== 'accepted' && <button className="sm-btn" disabled={busy} onClick={() => doCommand('验收任务', 'task.accept', { taskId: task.id, version: task.version }, {})}>人工验收</button>}
                  {task.acceptance === 'accepted' && <button className="sm-btn" disabled={busy} onClick={() => doCommand('退回任务', 'task.update', { taskId: task.id, version: task.version, acceptance: 'returned', status: 'in_progress' }, {})}>退回</button>}
                  {!task.parentTaskId && !['done', 'cancelled', 'review', 'superseded'].includes(task.status) && task.acceptance !== 'accepted' && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'split', taskId: task.id })}>拆分为子任务</button>}
                </div>}
            {superseded && <div className="sm-task-superseded">
              被取代：{task.supersededReason || '未填写原因'} · 操作者：{supersededByLabel} · {fmtTime(task.supersededAt)}
              {task.replacedBy ? ` · 替代任务：${replacement?.title ?? shortId(task.replacedBy)}` : ''}
            </div>}
            {task.health?.stale && <div className="sm-task-health">
              <strong>健康告警（仅告警，不自动关任务）：</strong>
              {warnings.noProgress && <span>长期无报告/进展（最近 {fmtTime(task.health.lastProgressAt)}，阈值 {Math.round((task.health.thresholdMs ?? 0) / 60000)} 分钟）</span>}
              {warnings.noProgress && warnings.possibleCovered.length > 0 && '；'}
              {warnings.possibleCovered.length > 0 && <span>疑似已被后续任务覆盖：{warnings.possibleCovered.map(item => `${item.title}（${taskLabel(item.status)}）`).join('；')}</span>}
            </div>}
            {task.acceptance === 'accepted' && task.acceptedBy === 'reviewer' && <div className="sm-subtle">验收：评审席自动验收</div>}
            {task.acceptance === 'accepted' && task.acceptedBy === 'subtasks' && <div className="sm-subtle">验收：子任务全部完成或验收</div>}
            {task.alerts?.length > 0 && task.acceptance !== 'accepted' && !['done', 'cancelled', 'superseded'].includes(task.status) && <div className="sm-alert" style={{ padding: '6px 8px', fontSize: 12 }}>超时告警（仅告警，不自动重派）：{task.alerts.slice(-3).map(alert => `${alert.kind === 'queued' ? '入队' : alert.kind === 'started' ? '开始' : '执行'} ${fmtTime(alert.at)}`).join('；')}</div>}
            {Array.isArray(task.reports) && task.reports.length > 0 && <details className="sm-task-reports" open>
              <summary>成员汇报（{task.reports.length}）· 最新：{task.latestReport?.seatLabel ?? seatName(task.latestReport?.seatId)} · {fmtTime(task.latestReport?.at)}</summary>
              <div className="sm-task-report-list">
                {[...task.reports].reverse().map(report => <div className="sm-task-report" key={report.id ?? `${report.at}-${report.seatId}`}>
                  <div className="sm-task-report-head">
                    <strong>{report.seatLabel ?? seatName(report.seatId) ?? '成员'}</strong>
                    <span>{taskLabel(report.status)} · {fmtTime(report.at)}</span>
                  </div>
                  <div className="sm-task-report-text">{report.text || '（未填写汇报正文）'}</div>
                </div>)}
              </div>
            </details>}
            {task.dependencies?.length > 0 && <div className="sm-subtle">依赖：{task.dependencies.map(depId => tasks.find(item => item.id === depId)?.title ?? shortId(depId)).join('、')}</div>}
            {!isParent && activeAssignments.length > 0 && <div className="sm-subtle">负责人：{[...new Set(activeAssignments.map(a => seats.find(seat => seat.id === a.seatId)?.label ?? shortId(a.seatId)))].join('、')}{claimSourceText ? ` · ${claimSourceText}` : ''}</div>}
            {!isParent && assignments.slice(-3).map(assignment => {
              const msg = (snapshot.messages ?? []).find(message => message.id === assignment.messageId)
              const source = msg
                ? statusLabel(msg.status)
                : (assignment.messageId ? '未找到消息' : '成员自主领取')
              return <div className="sm-subtle" key={assignment.id}>{seats.find(seat => seat.id === assignment.seatId)?.label ?? shortId(assignment.seatId)} · {source}</div>
            })}
            {task.artifactRefs?.length > 0 && <div className="sm-subtle">成果：{task.artifactRefs.map(ref => ref.docId
              ? `${snapshot.docs.find(doc => doc.id === ref.docId)?.title ?? shortId(ref.docId)}@${ref.revision}`
              : (ref.kind === 'file'
                ? `文件 ${ref.path} · sha256 ${String(ref.sha256 ?? '').slice(0, 12)} · ${ref.bytes ?? 0} B`
                : (ref.messageId ? `消息 ${shortId(ref.messageId)}` : JSON.stringify(ref)))).join('；')}</div>}
            {task.externalRefs?.length > 0 && <div className="sm-subtle">
              DSH Timeline：{task.externalRefs.map(ref => ref.resolved?.status === 'resolved'
                ? `${ref.resolved.treeTitle || '未命名树'} / ${ref.resolved.taskTitle || '未命名任务'} · ${timelineTaskStatusLabel(ref.resolved.taskStatus)}`
                : `未解析（${externalRefReasonLabel(ref.resolved?.reason)}）`).join('；')} · 只读，不反写或自动验收
            </div>}
            {!isParent && !superseded && <div className="sm-actions">
              {activeAssignments.length === 0
                ? <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'dispatch', taskId: task.id, reassign: false })}>分派</button>
                : <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'dispatch', taskId: task.id, reassign: true })}>重派</button>}
              {docs.length > 0 && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'artifact', taskId: task.id })}>添加成果</button>}
              <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'role', taskId: task.id })}>设置职务</button>
              <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'timeline', taskId: task.id })}>关联 Timeline</button>
              {canSupersedeTask(task) && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'supersede', taskId: task.id })}>标记被取代</button>}
            </div>}
          </div>
        }
        const emptyState = tasks.length === 0
          ? <div className="sm-task-empty">
              <div className="sm-task-empty-title">还没有任务</div>
              <div className="sm-hint">创建第一个任务，再决定立即分派还是交给自动领取。</div>
              <button type="button" className="sm-btn primary" onClick={() => setShowTaskCreate(true)}>创建第一个任务</button>
            </div>
          : <div className="sm-task-empty">
              <div className="sm-task-empty-title">没有符合条件的任务</div>
              <div className="sm-hint">可以调整状态筛选或搜索关键词。</div>
              <button type="button" className="sm-btn" onClick={clearTaskFilters}>清除筛选</button>
            </div>
        return <div className="sm-shell" style={{ gap: 12 }}>
          <div className="sm-task-toolbar">
            <div className="sm-task-toolbar-copy">
              <div className="sm-eyebrow">SESSION MATRIX / 任务</div>
              <div className="sm-task-toolbar-title">任务中心</div>
              <div className="sm-hint">验收通过后自动完成；自动模式下未分派任务由空闲成员自动领取，任务进入待复核后会通知评审席，评审席确认后自动验收并完成。</div>
            </div>
            <div className="sm-task-toolbar-actions">
              <Pill tone="neutral">未完成 {unfinishedTasks.length}</Pill>
              <Pill tone={activeWorkTasks.length ? 'brand' : 'neutral'}>在办 {activeWorkTasks.length}</Pill>
              <Pill tone={pendingAcceptanceTasks.length ? 'warn' : 'neutral'}>待验收 {pendingAcceptanceTasks.length}</Pill>
              <Pill tone={staleTasks.length ? 'warn' : 'good'}>陈旧 {staleTasks.length}</Pill>
              <Pill tone={effectiveReviewer ? 'brand' : 'warn'} title="由席位标签“审查”自动识别；owner 可用 reviewer.set 指定或清除">自动评审席：{effectiveReviewer ? effectiveReviewer.label : '未识别'}</Pill>
              <div className="sm-task-view-toggle" role="group" aria-label="任务视图">
                <button type="button" className={taskView === 'list' ? 'active' : ''} aria-pressed={taskView === 'list'} onClick={() => setTaskView('list')}>列表</button>
                <button type="button" className={taskView === 'board' ? 'active' : ''} aria-pressed={taskView === 'board'} onClick={() => setTaskView('board')}>看板</button>
              </div>
              <button type="button" className="sm-btn primary" onClick={() => setShowTaskCreate(value => !value)}>{showTaskCreate ? '收起新建' : '新建任务'}</button>
            </div>
          </div>
          {staleTasks.length > 0 && <section className="sm-panel">
            <div className="sm-panel-head">
              <div>
                <div className="sm-panel-title">陈旧任务告警</div>
                <div className="sm-panel-sub">以下为派生告警：不会自动关闭任务；请确认工作是否已被后续任务覆盖，再由主控或人工“标记被取代”。</div>
              </div>
              <Pill tone="warn">{staleTasks.length} 个</Pill>
            </div>
            <div className="sm-panel-body">
              <div className="sm-health-list">
                {staleTasks.slice(0, 12).map(task => {
                  const warnings = taskHealthWarnings(task)
                  return <div className="sm-health-row" key={task.id}>
                    <div className="sm-health-main">
                      <strong>{task.title}</strong>
                      <span className="sm-health-meta">
                        {warnings.noProgress && `长期无报告/进展（最近 ${fmtTime(task.health?.lastProgressAt)}，阈值 ${Math.round((task.health?.thresholdMs ?? 0) / 60000)} 分钟）`}
                        {warnings.noProgress && warnings.possibleCovered.length > 0 && ' · '}
                        {warnings.possibleCovered.length > 0 && `疑似已被后续任务覆盖：${warnings.possibleCovered.map(item => item.title).join('；')}`}
                      </span>
                    </div>
                    {canSupersedeTask(task) && <button className="sm-btn" disabled={busy} onClick={() => setModal({ type: 'supersede', taskId: task.id })}>标记被取代</button>}
                  </div>
                })}
              </div>
              {staleTasks.length > 12 && <div className="sm-hint">还有 {staleTasks.length - 12} 个陈旧任务，请在下方列表或使用主控 matrix_board 筛选定位。</div>}
            </div>
          </section>}
          {showTaskCreate && <section className="sm-panel sm-task-create-panel">
            <div className="sm-panel-head">
              <div>
                <div className="sm-panel-title">新建任务</div>
                <div className="sm-panel-sub">分派会立即发送 Matrix 消息；仅创建留作未分派，自动模式下空闲成员可领取。</div>
              </div>
              <button type="button" className="sm-btn" onClick={() => setShowTaskCreate(false)}>收起</button>
            </div>
            <div className="sm-panel-body">
              <form className="sm-form" onSubmit={event => {
                event.preventDefault()
                submitTask(event.currentTarget, false)
              }}>
                <div className="sm-task-create-grid">
                  <Field label="标题"><input className="sm-input" name="title" required maxLength={200} /></Field>
                  <Field label="负责职务（可选）" hint="与席位标签一致；匹配该职务的成员可自行领取">
                    <input className="sm-input" name="requiredRole" list="sm-role-candidates" maxLength={80} placeholder="例如：前端、后端" />
                  </Field>
                  <Field label="负责人席位"><select className="sm-select" name="seatId" defaultValue=""><option value="">暂不分派</option>{boundSeats.map(seat => <option key={seat.id} value={seat.id}>{seat.label}</option>)}</select></Field>
                </div>
                <datalist id="sm-role-candidates">{seats.map(seat => <option key={seat.id} value={seat.label} />)}</datalist>
                <Field label="说明"><textarea className="sm-textarea" name="description" rows={2} maxLength={8000} /></Field>
                {tasks.length > 0 && <div><div className="sm-field-label">依赖</div><div className="sm-task-deps">{tasks.map(task => <label className="sm-check-label" key={task.id}><input type="checkbox" name="deps" value={task.id} />{task.title}</label>)}</div></div>}
                <div className="sm-row sm-task-create-actions">
                  <button className="sm-btn" type="submit" disabled={busy}>仅创建</button>
                  <button className="sm-btn primary" type="button" disabled={busy || boundSeats.length === 0} onClick={event => { event.preventDefault(); submitTask(event.currentTarget.form, true) }}>创建并分派</button>
                  <span className="sm-hint">分派会立即发送 Matrix 消息；仅创建留作未分派，自动模式下由空闲成员领取。</span>
                </div>
                <div className="sm-subtle">自动评审席：{effectiveReviewer ? effectiveReviewer.label : '未识别'} · 由席位标签“审查”自动识别；owner 可用 reviewer.set 指定或清除</div>
              </form>
            </div>
          </section>}
          <div className="sm-task-controls">
            <div className="sm-task-filters" role="group" aria-label="任务状态筛选">
              {summary.map(([key, label, count]) => <button type="button" key={key} className={`sm-task-filter ${taskStatusFilter === key ? 'active' : ''}`} aria-pressed={taskStatusFilter === key} onClick={() => setTaskStatusFilter(key)}>
                <span>{label}</span><strong>{count}</strong>
              </button>)}
            </div>
            <input className="sm-input sm-task-page-search" value={taskQuery} onChange={event => setTaskQuery(event.target.value)} placeholder="搜索任务、说明或负责人…" aria-label="搜索任务" />
          </div>
          {tasks.length === 0 || searchedTasks.length === 0
            ? emptyState
            : taskView === 'list'
              ? (filteredTasks.length === 0
                ? <div className="sm-task-empty">
                    <div className="sm-task-empty-title">该状态下没有任务</div>
                    <div className="sm-hint">切换到“全部”查看其他任务。</div>
                    <button type="button" className="sm-btn" onClick={() => setTaskStatusFilter('all')}>查看全部</button>
                  </div>
                : <div className="sm-task-worklist">{filteredTasks.map(renderTaskCard)}</div>)
              : <div className="sm-board" style={visibleColumns.length === 1 ? { gridTemplateColumns: '1fr' } : undefined}>
                  {visibleColumns.map(([status, label]) => {
                    const items = searchedTasks.filter(task => inStatus(task, status))
                    return <div className="sm-column" key={status}>
                      <div className="sm-column-head">
                        <div className="sm-column-title">{label}</div>
                        <Pill>{items.length}</Pill>
                      </div>
                      <div className="sm-column-list">
                        {items.map(renderTaskCard)}
                        {items.length === 0 && <div className="sm-column-empty">没有任务</div>}
                      </div>
                    </div>
                  })}
                </div>}
        </div>
      }

      const renderDocs = () => {
        const docs = snapshot.docs ?? []
        const docQueryValue = docQuery.trim().toLowerCase()
        const docsWithMeta = docs.map(doc => {
          const revisions = (doc.revisions ?? []).slice().sort((left, right) => (right.n ?? 0) - (left.n ?? 0))
          const current = revisions.find(rev => rev.n === doc.currentRevision) ?? revisions[0] ?? null
          const kindLabel = current ? (current.kind === 'text' ? '文本' : (current.name || '附件')) : '资料'
          return {
            ...doc,
            revisions,
            current,
            kindLabel,
            updatedAt: revisions[0]?.createdAt ?? null,
            revisionCount: revisions.length,
          }
        })
        const matchesDocSearch = doc => {
          if (!docQueryValue) return true
          const revisionText = doc.revisions
            .map(rev => `${rev.kind === 'text' ? '文本' : (rev.name || '附件')} v${rev.n}`)
            .join(' ')
          return [doc.id, doc.title, doc.kindLabel, revisionText]
            .some(value => String(value ?? '').toLowerCase().includes(docQueryValue))
        }
        const searchedDocs = docsWithMeta.filter(matchesDocSearch)
        const filteredDocs = searchedDocs.filter(doc => {
          const status = doc.withdrawnAt ? 'withdrawn' : 'active'
          return docStatusFilter === 'all' || docStatusFilter === status
        })
        const selectedDoc = filteredDocs.find(doc => doc.id === selectedDocId) ?? filteredDocs[0] ?? null
        const activeCount = searchedDocs.filter(doc => !doc.withdrawnAt).length
        const withdrawnCount = searchedDocs.length - activeCount
        const revisionCount = docsWithMeta.reduce((sum, doc) => sum + doc.revisionCount, 0)
        const summary = [
          ['all', '全部', searchedDocs.length],
          ['active', '可用', activeCount],
          ['withdrawn', '已撤回', withdrawnCount],
        ]
        const clearDocFilters = () => { setDocStatusFilter('all'); setDocQuery('') }
        const publishText = event => {
          event.preventDefault()
          const form = event.currentTarget
          const data = new FormData(form)
          const title = data.get('title')
          const text = data.get('text')
          const docId = data.get('docId') || undefined
          const existing = docs.find(doc => doc.id === docId)
          void run('发布文本', async () => {
            await command('doc.publishText', { docId, title, text, revision: existing?.currentRevision }, {})
            form.reset()
            setShowDocPublish(false)
          })
        }
        const publishFile = event => {
          event.preventDefault()
          const form = event.currentTarget
          const data = new FormData(form)
          const file = data.get('file')
          const title = data.get('title') || file?.name
          const docId = data.get('docId') || undefined
          if (!file || !file.size) { setToast({ kind: 'error', text: '请选择文件。' }); return }
          const existing = docs.find(doc => doc.id === docId)
          const uploadId = uid('upl')
          const operationId = uid('op')
          void run('上传文件', async () => {
            const upload = await fetch(`${apiBase()}/uploads/${uploadId}`, {
              method: 'PUT', credentials: 'same-origin',
              headers: {
                'content-type': file.type || 'application/octet-stream',
                'x-file-name': encodeURIComponent(file.name),
                'x-matrix-operation-id': operationId,
                'x-matrix-matrix-id': matrix.id,
              },
              body: file,
            })
            const uploaded = await upload.json()
            if (!upload.ok || !uploaded.ok) throw new Error(uploaded?.error?.message ?? '上传失败')
            await command('doc.publishAttachment', { uploadId, title, docId, revision: existing?.currentRevision }, {})
            form.reset()
            setShowDocPublish(false)
          })
        }
        const renderDocRevision = (doc, rev) => {
          const denied = !!(rev.withdrawnAt || doc.withdrawnAt)
          return <div className={`sm-doc-rev ${denied ? 'is-withdrawn' : ''}`} key={rev.n}>
            <div className="sm-doc-rev-main">
              <span className="sm-doc-version">v{rev.n}</span>
              <span className="sm-doc-rev-copy">{rev.kind === 'text' ? '文本' : (rev.name || '附件')} · {rev.bytes ?? 0} 字节{rev.createdAt ? ` · ${fmtTime(rev.createdAt)}` : ''}{denied ? ' · 已撤回' : ''}</span>
            </div>
            <div className="sm-doc-rev-actions">
              <button type="button" className="sm-btn" disabled={denied} onClick={() => void viewDoc(doc.id, rev.n)}>查看</button>
              {rev.kind === 'attachment' && !denied && <button type="button" className="sm-btn" onClick={() => window.open(`${apiBase()}/docs/${encodeURIComponent(doc.id)}/revisions/${rev.n}/file`, '_blank', 'noopener')}>下载</button>}
              {!denied && <button type="button" className="sm-btn" disabled={!!busy} onClick={() => doCommand('撤回修订', 'doc.withdraw', { docId: doc.id, revision: rev.n }, {})}>撤回此修订</button>}
            </div>
          </div>
        }
        return <div className="sm-shell" style={{ gap: 12 }}>
          <div className="sm-doc-toolbar">
            <div className="sm-doc-toolbar-copy">
              <div className="sm-eyebrow">SESSION MATRIX / 资料</div>
              <div className="sm-doc-toolbar-title">资料中心</div>
              <div className="sm-hint">资料按修订固定；消息引用具体版本。撤回不会删除已经进入会话的内容。</div>
            </div>
            <div className="sm-doc-toolbar-actions">
              <button type="button" className="sm-btn primary" onClick={() => setShowDocPublish(value => !value)}>{showDocPublish ? '收起发布' : '发布资料'}</button>
            </div>
          </div>
          {showDocPublish && <section className="sm-panel sm-doc-publish-panel">
            <div className="sm-panel-head">
              <div>
                <div className="sm-panel-title">发布资料</div>
                <div className="sm-panel-sub">发布文本修订或上传附件；可以选择追加到已有资料。</div>
              </div>
              <button type="button" className="sm-btn" onClick={() => setShowDocPublish(false)}>收起</button>
            </div>
            <div className="sm-panel-body">
              <div className="sm-doc-publish-tabs" role="group" aria-label="发布资料类型">
                <button type="button" className={docPublishMode === 'text' ? 'active' : ''} aria-pressed={docPublishMode === 'text'} onClick={() => setDocPublishMode('text')}>发布共享文本</button>
                <button type="button" className={docPublishMode === 'file' ? 'active' : ''} aria-pressed={docPublishMode === 'file'} onClick={() => setDocPublishMode('file')}>上传文件</button>
              </div>
              {docPublishMode === 'text'
                ? <form className="sm-form" onSubmit={publishText}>
                    <div className="sm-doc-publish-grid">
                      <Field label="标题"><input className="sm-input" name="title" required maxLength={200} placeholder="资料标题" /></Field>
                      <Field label="追加到已有资料（可选）"><select className="sm-select" name="docId"><option value="">新建资料</option>{docs.filter(doc => !doc.withdrawnAt).map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}</select></Field>
                    </div>
                    <Field label="正文"><textarea className="sm-textarea" name="text" required rows={6} maxLength={262144} /></Field>
                    <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>发布文本修订</button><span className="sm-hint">新版本会生成独立修订，旧修订仍可查阅。</span></div>
                  </form>
                : <form className="sm-form" onSubmit={publishFile}>
                    <div className="sm-doc-publish-grid">
                      <Field label="文件"><input className="sm-input" type="file" name="file" required /></Field>
                      <Field label="标题"><input className="sm-input" name="title" maxLength={200} placeholder="默认使用文件名" /></Field>
                      <Field label="追加到（可选）"><select className="sm-select" name="docId"><option value="">新建资料</option>{docs.filter(doc => !doc.withdrawnAt).map(doc => <option key={doc.id} value={doc.id}>{doc.title}</option>)}</select></Field>
                    </div>
                    <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>上传并发布</button><span className="sm-hint">附件会以当前上传文件发布为独立修订。</span></div>
                  </form>}
            </div>
          </section>}
          <div className="sm-doc-controls">
            <div className="sm-doc-filters" role="group" aria-label="资料状态筛选">
              {summary.map(([key, label, count]) => <button type="button" key={key} className={`sm-doc-filter ${docStatusFilter === key ? 'active' : ''}`} aria-pressed={docStatusFilter === key} onClick={() => setDocStatusFilter(key)}>
                <span>{label}</span><strong>{count}</strong>
              </button>)}
            </div>
            <input className="sm-input sm-doc-search" value={docQuery} onChange={event => setDocQuery(event.target.value)} placeholder="搜索资料标题、修订或附件名…" aria-label="搜索资料" />
          </div>
          {docs.length === 0
            ? <div className="sm-doc-empty">
                <div className="sm-doc-empty-title">还没有共享资料</div>
                <div className="sm-hint">发布第一份共享文本或附件，之后可按修订固定引用。</div>
                <button type="button" className="sm-btn primary" onClick={() => setShowDocPublish(true)}>发布第一个资料</button>
              </div>
            : filteredDocs.length === 0
              ? <div className="sm-doc-empty">
                  <div className="sm-doc-empty-title">没有符合条件的资料</div>
                  <div className="sm-hint">可以调整状态筛选或搜索关键词。</div>
                  <button type="button" className="sm-btn" onClick={clearDocFilters}>清除筛选</button>
                </div>
              : <div className="sm-doc-layout">
                  <section className="sm-card sm-doc-library">
                    <div className="sm-doc-library-head">
                      <div className="sm-card-title">共享资料</div>
                      <span className="sm-subtle">显示 {filteredDocs.length} / {searchedDocs.length} · 共 {revisionCount} 个修订</span>
                    </div>
                    <div className="sm-doc-list">
                      {filteredDocs.map(doc => <button type="button" key={doc.id} className={`sm-doc-item ${selectedDoc?.id === doc.id ? 'active' : ''}`} aria-pressed={selectedDoc?.id === doc.id} onClick={() => setSelectedDocId(doc.id)}>
                        <span className={`sm-doc-icon ${doc.withdrawnAt ? 'withdrawn' : ''}`}>{doc.current?.kind === 'attachment' ? '附' : '文'}</span>
                        <span className="sm-doc-item-main">
                          <span className="sm-doc-item-title">{doc.title}</span>
                          <span className="sm-doc-item-meta">当前 v{doc.currentRevision} · {doc.kindLabel} · {doc.revisionCount} 个修订</span>
                          <span className="sm-doc-item-meta">{doc.updatedAt ? `更新 ${fmtTime(doc.updatedAt)}` : '无更新时间'}</span>
                        </span>
                        {doc.withdrawnAt && <Pill tone="neutral">已撤回</Pill>}
                      </button>)}
                    </div>
                  </section>
                  <section className="sm-card sm-doc-detail">
                    {!selectedDoc
                      ? <div className="sm-empty">选择左侧资料查看修订历史。</div>
                      : <>
                          <div className="sm-doc-detail-head">
                            <div className="sm-doc-detail-title-wrap">
                              <div className="sm-doc-detail-title">{selectedDoc.title}</div>
                              <div className="sm-doc-detail-meta">
                                <Pill tone={selectedDoc.withdrawnAt ? 'neutral' : 'good'}>{selectedDoc.withdrawnAt ? '已撤回' : '可用'}</Pill>
                                <span>当前 v{selectedDoc.currentRevision}</span>
                                <span>· {selectedDoc.kindLabel}</span>
                                <span>· {selectedDoc.current?.bytes ?? 0} 字节</span>
                                <span>· {selectedDoc.revisionCount} 个修订</span>
                              </div>
                            </div>
                            <div className="sm-doc-detail-actions">
                              <button type="button" className="sm-btn" disabled={!!(selectedDoc.withdrawnAt || selectedDoc.current?.withdrawnAt)} onClick={() => void viewDoc(selectedDoc.id, selectedDoc.currentRevision)}>查看当前修订</button>
                              {!selectedDoc.withdrawnAt && <button type="button" className="sm-btn danger" disabled={!!busy} onClick={() => { if (window.confirm(`撤回「${selectedDoc.title}」？之后无法读取，但已经进入会话的内容不能被收回。`)) void doCommand('撤回资料', 'doc.withdraw', { docId: selectedDoc.id }, {}) }}>撤回文档</button>}
                            </div>
                          </div>
                          {selectedDoc.withdrawnAt && <div className="sm-doc-withdrawn-note">该资料已撤回；历史修订仍保留记录，但不能继续读取或新增修订。</div>}
                          <div className="sm-doc-revisions-head">
                            <div className="sm-card-title">修订历史</div>
                            <span className="sm-subtle">按版本倒序</span>
                          </div>
                          <div className="sm-doc-revisions">
                            {selectedDoc.revisions.map(rev => renderDocRevision(selectedDoc, rev))}
                          </div>
                        </>
                    }
                  </section>
                </div>
          }
        </div>
      }

      const renderModal = () => {
        if (!modal) return null
        if (modal.type === 'config-reset') {
          return <Modal title="恢复当前团体默认配置" onClose={closeModal}>
            <p className="sm-hint">这会把当前团体的自动领取、自动评审、并发、队列、消息、资料、附件和超时参数恢复为默认值。已经创建的自动链仍保留创建时的跳数/消息/轮次/窗口预算。</p>
            <div className="sm-row">
              <button className="sm-btn danger" type="button" disabled={busy} onClick={() => { void resetConfig() }}>{busy === '恢复默认配置' ? '恢复中…' : '恢复默认'}</button>
              <button className="sm-btn" type="button" disabled={busy} onClick={closeModal}>取消</button>
            </div>
          </Modal>
        }
        if (modal.type === 'supersede') {
          const task = tasks.find(item => item.id === modal.taskId)
          if (!task) return null
          const candidates = tasks.filter(item => item.id !== task.id)
          return <Modal title={`标记被取代：${task.title}`} onClose={closeModal}>
            <p className="sm-hint">“被取代”是终态：不计入在办工作、不阻塞自动领取、依赖按已了结处理；不会代替评审席/owner 验收。请填写可复核的原因，可选关联替代任务。</p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              const reason = String(data.get('reason') ?? '')
              const replacedBy = String(data.get('replacedBy') ?? '')
              void run('标记被取代', async () => {
                await command('task.supersede', {
                  taskId: task.id,
                  reason,
                  ...(replacedBy ? { replacedBy } : {}),
                  version: task.version,
                }, { matrixRevision: matrix.revision })
                closeModal()
              })
            }}>
              <Field label="被取代原因（必填）" hint="例如：已被后续任务覆盖，且对应代码/测试已验证。">
                <textarea className="sm-textarea" name="reason" required rows={3} maxLength={1000} />
              </Field>
              <Field label="替代任务（可选）" hint="只记录当前团体中的任务；不会删除、改写或验收任何任务。">
                <select className="sm-select" name="replacedBy">
                  <option value="">不指定</option>
                  {candidates.map(item => <option key={item.id} value={item.id}>{item.title}（{taskLabel(item.status)}）</option>)}
                </select>
              </Field>
              <div className="sm-alert">仅允许未完成的叶子任务进入“被取代”；已完成、已取消、已验收或已拆分的父任务不能这样处理。</div>
              <div className="sm-row">
                <button className="sm-btn primary" type="submit" disabled={busy}>确认标记被取代</button>
                <button className="sm-btn" type="button" onClick={closeModal}>取消</button>
              </div>
            </form>
          </Modal>
        }
        if (modal.type === 'timeline') {
          const task = (snapshot.tasks ?? []).find(item => item.id === modal.taskId)
          if (!task) return null
          const refs = task.externalRefs ?? []
          const canonical = ref => ({ system: ref.system, sessionId: ref.sessionId, treeId: ref.treeId, taskId: ref.taskId })
          return <Modal title={`关联 DSH Timeline：${task.title}`} onClose={closeModal}>
            <p className="sm-hint">只保存引用，不写入 Timeline；标题和状态由 Host 通过当前团体已绑定会话的只读投影回读。Timeline 任务完成不会自动验收或关闭 Matrix 任务。</p>
            {refs.length > 0 && <div className="sm-form">
              {refs.map((ref, index) => <div className="sm-row" key={`${ref.sessionId}-${ref.treeId}-${ref.taskId}`} style={{ justifyContent: 'space-between' }}>
                <span className="sm-subtle sm-mono">
                  {ref.resolved?.status === 'resolved'
                    ? `${ref.resolved.treeTitle} / ${ref.resolved.taskTitle} · ${timelineTaskStatusLabel(ref.resolved.taskStatus)}`
                    : `未解析（${externalRefReasonLabel(ref.resolved?.reason)}）`}
                  {' · '}{shortId(ref.sessionId)} / {ref.treeId} / {ref.taskId}
                </span>
                <button type="button" className="sm-btn" disabled={busy} onClick={() => {
                  void run('移除 Timeline 关联', async () => {
                    await command('task.setExternalRefs', {
                      taskId: task.id, version: task.version,
                      externalRefs: refs.filter((_, itemIndex) => itemIndex !== index).map(canonical),
                    }, {})
                    closeModal()
                  })
                }}>移除</button>
              </div>)}
            </div>}
            {refs.length >= 8
              ? <div className="sm-hint">每个任务最多保留 8 个外部引用。</div>
              : <form className="sm-form" onSubmit={event => {
                  event.preventDefault()
                  const data = new FormData(event.currentTarget)
                  const sessionId = String(data.get('sessionId') ?? '')
                  const treeId = String(data.get('treeId') ?? '').trim()
                  const timelineTaskId = String(data.get('taskId') ?? '').trim()
                  if (!sessionId || !treeId || !timelineTaskId) {
                    setToast({ kind: 'error', text: '请选择已绑定会话，并填写 Timeline 任务树与任务 ID。' })
                    return
                  }
                  void run('关联 Timeline', async () => {
                    await command('task.setExternalRefs', {
                      taskId: task.id, version: task.version,
                      externalRefs: [...refs.map(canonical), { system: 'dsh-timeline', sessionId, treeId, taskId: timelineTaskId }],
                    }, {})
                    closeModal()
                  })
                }}>
                <Field label="引用会话（当前团体已绑定席位）" hint="Host 只读取该会话的 DSH Timeline 投影，不激活、不恢复、不修改会话。">
                  <select className="sm-select" name="sessionId" required disabled={boundSeats.length === 0}>
                    {boundSeats.length === 0 && <option value="">当前团体没有已绑定席位</option>}
                    {boundSeats.map(seat => <option key={seat.id} value={seat.binding.sessionId}>{seat.label} · {shortId(seat.binding.sessionId)}</option>)}
                  </select>
                </Field>
                <Field label="Timeline 任务树 ID" hint="可在 DSH Timeline 任务树菜单或导出文件中查看；只作为引用标识保存。">
                  <input className="sm-input sm-mono" name="treeId" required maxLength={80} placeholder="tree-…" />
                </Field>
                <Field label="Timeline 任务 ID" hint="任务树内的任务 ID；同一 Timeline 任务只能关联一个 Matrix 任务。">
                  <input className="sm-input sm-mono" name="taskId" required maxLength={80} placeholder="task-id" />
                </Field>
                <div className="sm-row">
                  <button className="sm-btn primary" type="submit" disabled={busy || boundSeats.length === 0}>添加关联</button>
                  <button className="sm-btn" type="button" onClick={closeModal}>关闭</button>
                </div>
              </form>}
          </Modal>
        }
        if (modal.type === 'persona') {
          const seat = seats.find(item => item.id === modal.seatId)
          if (!seat) return null
          return <Modal title={`编辑人设：${seat.label}`} onClose={closeModal}>
            <p className="sm-hint">
              {seat.binding
                ? '会向这个已绑定会话追加一条 matrix-persona developer message，并更新席位元数据；不会创建、重建或重启会话。'
                : '该席位尚未绑定，只更新席位元数据；之后绑定会话时不会自动补写历史。'}
            </p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const persona = String(new FormData(event.currentTarget).get('persona') ?? '')
              void run('编辑人设', async () => {
                await command('seat.persona', { seatId: seat.id, persona }, {
                  matrixRevision: matrix.revision,
                  bindingEpoch: seat.bindingEpoch,
                })
                closeModal()
              })
            }}>
              <Field label="预设人设" hint="必须非空，最多 8000 字符。">
                <textarea className="sm-textarea" name="persona" required rows={6} maxLength={8000} defaultValue={seat.persona ?? ''} />
              </Field>
              <div className="sm-row">
                <button className="sm-btn primary" type="submit" disabled={busy}>保存人设</button>
                <button className="sm-btn" type="button" onClick={closeModal}>取消</button>
              </div>
            </form>
          </Modal>
        }
        if (modal.type === 'group-create' || modal.type === 'group-edit') {
          const editing = modal.type === 'group-edit'
          const group = editing ? (groups.find(item => item.id === modal.groupId) ?? currentGroup) : null
          if (editing && !group) return null
          return <Modal title={editing ? `编辑团体：${group.name}` : '新建项目团体'} onClose={closeModal}>
            <p className="sm-hint">
              {editing
                ? '每个团体只处理一个项目。修改项目目录时，当前团体的活动席位会话必须全部位于新目录内。'
                : '新团体使用独立项目目录、独立会话、独立任务和资料。创建后可分别绑定该目录下的普通会话。'}
            </p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              if (editing) {
                void run('保存团体', async () => {
                  await command('group.update', {
                    groupId: group.id,
                    name: data.get('name'),
                    projectPath: data.get('projectPath'),
                  }, {})
                  closeModal()
                })
                return
              }
              const seatText = String(data.get('seatLabels') ?? '').trim()
              const seatLabels = seatText ? seatText.split(/[,，]/).map(item => item.trim()).filter(Boolean) : []
              void run('新建团体', async () => {
                await createGroup({
                  name: data.get('name'),
                  projectPath: data.get('projectPath'),
                  seatLabels,
                  primaryLabel: seatLabels.length ? (data.get('primaryLabel') || null) : null,
                  reviewerLabel: seatLabels.length ? (data.get('reviewerLabel') || null) : null,
                })
                closeModal()
              })
            }}>
              <Field label="团体名称">
                <input className="sm-input" name="name" required maxLength={120} defaultValue={editing ? group.name : ''} placeholder="例如：Admin-OS 项目组" />
              </Field>
              <Field label="项目目录" hint="必须是一个已存在的绝对目录；该团体的席位只能绑定此目录下的普通会话。">
                <input className="sm-input sm-mono" name="projectPath" required maxLength={500} defaultValue={editing ? (group.projectPath ?? '') : (modal.projectPath ?? '')} placeholder="/home/llama/admin-os" />
              </Field>
              {!editing && <>
                <Field label="初始席位（逗号分隔，可留空）" hint="默认创建主控、前端、后端、审查；留空则稍后在关系页逐个增加。">
                  <input className="sm-input" name="seatLabels" defaultValue="主控,前端,后端,审查" maxLength={400} />
                </Field>
                <div className="sm-row">
                  <div style={{ flex: 1 }}>
                    <Field label="主控席位标签"><input className="sm-input" name="primaryLabel" defaultValue="主控" maxLength={80} /></Field>
                  </div>
                  <div style={{ flex: 1 }}>
                    <Field label="评审席标签"><input className="sm-input" name="reviewerLabel" defaultValue="审查" maxLength={80} /></Field>
                  </div>
                </div>
              </>}
              <div className="sm-row">
                <button className="sm-btn primary" type="submit" disabled={busy}>{busy ? '处理中…' : editing ? '保存团体' : '新建团体'}</button>
                <button className="sm-btn" type="button" onClick={closeModal}>取消</button>
              </div>
            </form>
            {editing && <div className="sm-row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
              <span className="sm-subtle">归档会保留任务和资料，并让该团体进入只读。</span>
              {!group.archivedAt
                ? <button className="sm-btn danger" disabled={busy} onClick={() => {
                  if (!window.confirm(`归档团体「${group.name}」？归档后只读，任务和资料会保留。`)) return
                  void run('归档团体', async () => {
                    await command('group.archive', { groupId: group.id }, {})
                    closeModal()
                  })
                }}>归档团体</button>
                : <button className="sm-btn primary" disabled={busy} onClick={() => {
                  void run('恢复团体', async () => {
                    await command('group.restore', { groupId: group.id }, {})
                    closeModal()
                  })
                }}>恢复团体</button>}
            </div>}
          </Modal>
        }
        if (modal.type === 'bind') {
          const seat = seats.find(item => item.id === modal.seatId)
          const boundIds = new Set(boundSeats.map(item => item.binding?.sessionId).filter(Boolean))
          const candidates = candidateSessions.filter(item => !item.parentSessionId && !item.origin && !boundIds.has(item.sessionId))
          return <Modal title={`${seat?.binding ? '换绑' : '绑定'}：${seat?.label ?? ''}`} onClose={closeModal}>
            <p className="sm-hint">这里只绑定已有普通会话，不创建会话，也不会唤醒会话。换绑不会把旧待发消息转给新会话。</p>
            {candidates.length === 0 && <div className="sm-alert">没有可绑定的普通会话。请先在 DSH 中创建一个普通会话，再回到这里按 ID 绑定。</div>}
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const sessionId = new FormData(event.currentTarget).get('sessionId')
              void run(seat?.binding ? '换绑' : '绑定', async () => {
                await command(seat?.binding ? 'binding.rebind' : 'binding.bind', { seatId: seat.id, sessionId }, { matrixRevision: matrix.revision, bindingEpoch: seat.bindingEpoch })
                closeModal()
              })
            }}>
              <Field label="会话 ID" hint={candidates.length ? `例如 ${candidates[0].sessionId}` : undefined}>
                <input className="sm-input sm-mono" name="sessionId" required list="sm-session-candidates" placeholder="粘贴已有普通会话的完整 ID" />
              </Field>
              <datalist id="sm-session-candidates">{candidates.map(candidate => <option key={candidate.sessionId} value={candidate.sessionId} />)}</datalist>
              <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>{busy ? '处理中…' : (seat?.binding ? '确认换绑' : '绑定')}</button><button className="sm-btn" type="button" onClick={closeModal}>取消</button></div>
            </form>
          </Modal>
        }
        if (modal.type === 'send') {
          const seat = seats.find(item => item.id === modal.seatId)
          return <Modal title={`向「${seat?.label ?? ''}」发送人工消息`} onClose={closeModal}>
            <p className="sm-hint">这是人工通过 Matrix 发出的消息，会唤醒休眠会话；来源不会伪装成自动消息。</p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              const text = form.get('text')
              const taskId = form.get('taskId') || undefined
              const docId = form.get('docId') || undefined
              const doc = (snapshot.docs ?? []).find(item => item.id === docId)
              const docRefs = doc ? [{ docId: doc.id, revision: doc.currentRevision }] : []
              void run('发送消息', async () => {
                await command('message.send', { seatId: seat.id, text, taskId, docRefs }, { controlEpoch: matrix.controlEpoch, bindingEpoch: seat.bindingEpoch })
                closeModal()
              })
            }}>
              <Field label="消息"><textarea className="sm-textarea" name="text" required rows={4} maxLength={16000} /></Field>
              <div className="sm-row">
                <div style={{ flex: 1 }}><Field label="关联任务（可选）"><select className="sm-select" name="taskId"><option value="">不关联</option>{(snapshot.tasks ?? []).filter(task => !['cancelled', 'superseded'].includes(task.status) && !hasChildren(task.id)).map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></Field></div>
                <div style={{ flex: 1 }}><Field label="引用资料（可选）"><select className="sm-select" name="docId"><option value="">不引用</option>{(snapshot.docs ?? []).filter(doc => !doc.withdrawnAt).map(doc => <option key={doc.id} value={doc.id}>{doc.title}@v{doc.currentRevision}</option>)}</select></Field></div>
              </div>
              <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>发送</button><button className="sm-btn" type="button" onClick={closeModal}>取消</button></div>
            </form>
          </Modal>
        }
        if (modal.type === 'clear') {
          const seat = seats.find(item => item.id === modal.seatId)
          const confirmation = modal.confirmation
          const snap = confirmation?.snapshot ?? {}
          return <Modal title={`清队并停止：${seat?.label ?? ''}`} onClose={closeModal}>
            <p className="sm-hint">确认由服务器签发并绑定当前轮次、绑定版本与队列快照。轮次、绑定或队列变化后旧确认立即失效；本次确认只能使用一次，且限时有效。</p>
            <dl className="sm-kv">
              <dt>当前轮次</dt><dd>{snap.turn ?? '无活动轮次'}</dd>
              <dt>DSH 队列</dt><dd>下一轮 {snap.nextTurn ?? 0} · 下一步 {snap.nextStep ?? 0}</dd>
              <dt>Matrix 自动队列</dt><dd>{snap.matrixQueued ?? 0}</dd>
              <dt>确认到期</dt><dd>{fmtTime(confirmation?.expiresAt)}</dd>
            </dl>
            <div className="sm-alert">这会中止当前轮，并丢弃该席位当前队列中的输入。普通“停止当前轮”不会丢弃队列。</div>
            <div className="sm-row">
              <button className="sm-btn danger" disabled={busy} onClick={() => {
                void run('清队停止', async () => {
                  await command('runtime.stopAndClear', {
                    seatId: modal.seatId, confirmationId: confirmation.confirmationId,
                  }, { bindingEpoch: seat?.bindingEpoch })
                  closeModal()
                })
              }}>{busy === '清队停止' ? '处理中…' : '使用此确认清队'}</button>
              <button className="sm-btn" type="button" onClick={closeModal}>取消</button>
            </div>
          </Modal>
        }
        if (modal.type === 'split') {
          const task = (snapshot.tasks ?? []).find(item => item.id === modal.taskId)
          if (!task) return null
          const activeSeatId = (task.assignments ?? []).find(assignment => !assignment.supersededAt)?.seatId
          const preferredSeatId = activeSeatId ?? task.claimSeatId ?? ''
          const defaultSeatId = boundSeats.some(seat => seat.id === preferredSeatId) ? preferredSeatId : ''
          return <SplitTaskModal
            task={task}
            boundSeats={boundSeats}
            defaultSeatId={defaultSeatId}
            busy={busy}
            onClose={closeModal}
            onSubmit={subtasks => {
              void run('拆分任务', async () => {
                const body = await command('task.split', { taskId: task.id, subtasks, version: task.version }, { taskVersion: task.version })
                const result = body?.result ?? {}
                const warnings = []
                if (result.supersededAssignments?.length) warnings.push(`原有 ${result.supersededAssignments.length} 条分派已被替换`)
                if (result.uncancelledMessages?.length) warnings.push(`${result.uncancelledMessages.length} 条已发出的原分派消息无法撤回，原负责人需停止处理父任务`)
                closeModal()
                setToast({
                  kind: result.uncancelledMessages?.length ? 'error' : 'success',
                  text: `已拆分为 ${result.subtasks?.length ?? subtasks.length} 个子任务${warnings.length ? `；${warnings.join('；')}` : ''}`,
                })
              })
            }}
          />
        }
        if (modal.type === 'role') {
          const task = (snapshot.tasks ?? []).find(item => item.id === modal.taskId)
          if (!task) return null
          return <Modal title={`设置负责职务：${task.title}`} onClose={closeModal}>
            <p className="sm-hint">留空表示不限职务。成员只能领取与该职务匹配或显式分派给本席位的任务；已分派的任务不受影响。</p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              const requiredRole = String(form.get('requiredRole') ?? '').trim()
              void run('设置职务', async () => {
                await command('task.update', {
                  taskId: task.id, version: task.version,
                  requiredRole: requiredRole || null,
                }, {})
                closeModal()
              })
            }}>
              <Field label="负责职务">
                <input className="sm-input" name="requiredRole" list="sm-role-edit-candidates" defaultValue={task.requiredRole ?? ''} maxLength={80} placeholder="留空表示不限职务" />
              </Field>
              <datalist id="sm-role-edit-candidates">{seats.map(seat => <option key={seat.id} value={seat.label} />)}</datalist>
              <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>保存</button><button className="sm-btn" type="button" onClick={closeModal}>取消</button></div>
            </form>
          </Modal>
        }
        if (modal.type === 'dispatch' || modal.type === 'artifact') {
          const task = (snapshot.tasks ?? []).find(item => item.id === modal.taskId)
          if (!task) return null
          if (modal.type === 'artifact') {
            return <Modal title={`添加成果引用：${task.title}`} onClose={closeModal}>
              <p className="sm-hint">成果引用固定文档修订或记录工作区文件的 SHA-256。人工验收时保留当时的引用，后续新版本不会改写旧证据。</p>
              <form className="sm-form" onSubmit={event => {
                event.preventDefault()
                const form = new FormData(event.currentTarget)
                const docValue = String(form.get('doc') ?? '')
                const [docId, revision] = docValue.split('@')
                const docs = snapshot.docs ?? []
                const doc = docs.find(item => item.id === docId)
                const filePath = String(form.get('filePath') ?? '').trim()
                const refs = []
                if (doc) refs.push({ docId: doc.id, revision: Number(revision) })
                if (filePath) refs.push({ kind: 'file', path: filePath })
                if (refs.length === 0) {
                  setToast({ kind: 'error', text: '请选择资料修订，或填写工作区文件相对路径。' })
                  return
                }
                void run('添加成果', async () => {
                  await command('task.addArtifact', { taskId: task.id, version: task.version, artifactRefs: refs }, {})
                  closeModal()
                })
              }}>
                <Field label="资料修订（可选）">
                  <select className="sm-select" name="doc">
                    <option value="">不添加资料修订</option>
                    {(snapshot.docs ?? []).filter(doc => !doc.withdrawnAt).flatMap(doc => doc.revisions.filter(rev => !rev.withdrawnAt).map(rev => <option key={`${doc.id}@${rev.n}`} value={`${doc.id}@${rev.n}`}>{doc.title} · v{rev.n}</option>))}
                  </select>
                </Field>
                <Field label="工作区文件（可选，相对项目目录）" hint="服务端读取当前团体项目目录内的普通文件并记录路径、字节数和 SHA-256；不复制文件内容，拒绝绝对路径和目录逃逸。">
                  <input className="sm-input sm-mono" name="filePath" maxLength={500} placeholder="例如 phase1/docs/report.md" />
                </Field>
                <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>添加</button><button className="sm-btn" type="button" onClick={closeModal}>取消</button></div>
              </form>
            </Modal>
          }
          return <Modal title={`${modal.reassign ? '重派' : '分派'}任务：${task.title}`} onClose={closeModal}>
            <p className="sm-hint">分派会发送一条来自人工的 Matrix 消息。重派不会自动取消或撤回旧负责人的消息与轮次，服务器仍会保留旧的指派记录。</p>
            <form className="sm-form" onSubmit={event => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              const seatId = form.get('seatId')
              const text = form.get('text')
              const target = seats.find(item => item.id === seatId)
              void run(modal.reassign ? '重派任务' : '分派任务', async () => {
                const expected = { controlEpoch: matrix.controlEpoch, bindingEpoch: target.bindingEpoch, taskVersion: task.version }
                if (modal.reassign) await command('task.reassign', { taskId: task.id, seatId, text }, expected)
                else await command('task.dispatch', { taskId: task.id, seatId, text }, expected)
                closeModal()
              })
            }}>
              <Field label="负责人席位">
                <select className="sm-select" name="seatId" required>
                  {boundSeats.map(seat => <option key={seat.id} value={seat.id}>{seat.label}</option>)}
                </select>
              </Field>
              <Field label="任务消息"><textarea className="sm-textarea" name="text" required rows={4} defaultValue={`请处理任务：${task.title}`} /></Field>
              <div className="sm-row"><button className="sm-btn primary" type="submit" disabled={busy}>{modal.reassign ? '重派' : '分派'}</button><button className="sm-btn" type="button" onClick={closeModal}>取消</button></div>
            </form>
          </Modal>
        }
        return null
      }

      const renderUpgradeModal = () => {
        if (!upgradeOpen) return null
        const plugin = pluginInfo
        const latest = plugin?.latest ?? null
        const runningTarget = upgradeTargetVersion ?? plugin?.upgrade?.inFlight?.targetVersion ?? null
        const last = plugin?.upgrade?.lastUpgrade ?? null
        const sourceLabel = plugin?.source?.label
          ?? (plugin?.source?.kind === 'local' ? '本地发布目录'
            : plugin?.source?.kind === 'registry' ? '插件仓库' : '—')
        const checkRequired = plugin?.checkRequired === true
        const canUpgrade = upgradeAvailable && !upgradeInFlight && !upgradeStarting
        return <Modal title="版本与在线热更新" onClose={() => setUpgradeOpen(false)}>
          <div className="sm-upgrade-body">
            <dl className="sm-kv">
              <dt>当前版本</dt><dd>{plugin?.currentVersion ? `v${plugin.currentVersion}` : '未知'}</dd>
              <dt>升级通道</dt><dd>{sourceLabel}</dd>
              <dt>最新版本</dt><dd>{latest?.version ? `v${latest.version}` : checkRequired ? '需要检查' : '—'}</dd>
              {latest?.tarball && <><dt>安装包</dt><dd className="sm-mono">{latest.tarball}</dd></>}
              {latest?.sha256 && <><dt>SHA-256</dt><dd className="sm-mono sm-upgrade-sha" title={latest.sha256}>{latest.sha256}</dd></>}
              {latest?.publishedAt && <><dt>发布时间</dt><dd>{fmtDateTime(latest.publishedAt)}</dd></>}
            </dl>
            {plugin?.error && <div className="sm-alert">升级检查失败：{plugin.error.message}</div>}
            {upgradeError && <div className="sm-error">{upgradeError}</div>}
            {last && ['failed', 'cancelled'].includes(last.status) && !runningTarget && <div className="sm-error">{last.error?.message ?? '上次热更新失败。'}</div>}
            {last?.status === 'restart-required' && !runningTarget && <div className="sm-alert">升级包已安装，但当前 DSH 需要重启后才能生效。</div>}
            {runningTarget
              ? <div className="sm-upgrade-progress" role="status">
                  <span className="sm-upgrade-spinner" aria-hidden="true" />
                  <div>
                    <strong>正在热更新到 v{runningTarget}…</strong>
                    <div className="sm-hint">安装完成后 DSH 会热替换 Session Matrix 插件，无需重启 DSH 或刷新页面；请保持本页打开。</div>
                  </div>
                </div>
              : <div className="sm-hint">
                  {upgradeAvailable
                    ? `将安装 v${latest.version} 并由 DSH 热替换插件；无需重启 DSH 或整页刷新，DSH 会话与矩阵数据保留；建议在自动调度空闲时执行。`
                    : checkRequired
                      ? '尚未检查插件仓库。点击“检查更新”获取可用版本。'
                      : '当前没有可安装的新版本。'}
                </div>}
            <div className="sm-upgrade-actions">
              <button className="sm-btn" disabled={upgradeCheckBusy || !!runningTarget} onClick={() => { void checkUpgrade() }}>
                {upgradeCheckBusy ? '检查中…' : '检查更新'}
              </button>
              {upgradeAvailable && !runningTarget && <button className="sm-btn primary" disabled={!canUpgrade} onClick={() => { void startUpgrade() }}>
                {upgradeStarting ? '正在准备…' : `一键热更新到 v${latest.version}`}
              </button>}
              {runningTarget && <span className="sm-hint">升级进行中…</span>}
            </div>
            <div className="sm-hint">热更新前会校验发布清单的包名、版本和 SHA-256；安装包由 DSH pluginManager 安装，失败时保留当前发布包以便重试。</div>
          </div>
        </Modal>
      }

      const content = tab === 'monitor' ? <>
        <div className="sm-monitor-toolbar">
          <div className="sm-monitor-toolbar-copy">
            <div className="sm-eyebrow">SESSION MATRIX / 监控</div>
            <div className="sm-monitor-toolbar-title">监控中心</div>
            <div className="sm-hint">只读监控席位、协作链和投递事件；查看快照不会唤醒会话。</div>
          </div>
          <div className="sm-monitor-toolbar-actions">
            <div className="sm-monitor-stats">
              <span><strong>{seats.length}</strong> 席位</span>
              <span><strong>{runningSeatCount}</strong> 运行中</span>
              <span><strong>{fmtTokens(usageTotal)}</strong> 会话用量</span>
              <span><strong>{messages.length}</strong> 事件</span>
              <span><strong>{tasks.length}</strong> 任务</span>
              <span className={(queuedMessages.length + uncertainMessages.length) > 0 ? 'warn' : ''}><strong>{queuedMessages.length}</strong> 队列</span>
            </div>
            <div className="sm-monitor-mode-toggle" role="group" aria-label="监控视图">
              {[['overview', '概览'], ['split', '实时分屏'], ['focus', '专注']].map(([key, label]) =>
                <button key={key} type="button" className={monitorMode === key ? 'active' : ''} aria-pressed={monitorMode === key} onClick={() => setMonitorMode(key)}>{label}</button>)}
            </div>
          </div>
        </div>
        {renderMonitor()}
      </> : tab === 'tasks' ? renderTasks() : tab === 'docs' ? renderDocs() : tab === 'graph' ? renderGraph() : renderConfig()

      return <div className="sm-root">
        <style>{CSS}</style>
        <div className="sm-shell">
          <div className="sm-header">
            <div className="sm-header-copy">
              <div className="sm-eyebrow">SESSION MATRIX / {tabLabel}</div>
              <div className="sm-title-row">
                <span className="sm-mark"><Icon size={19} /></span>
                <div style={{ minWidth: 0 }}>
                  <div className="sm-title">Session Matrix <span className="sm-title-sub">· {currentGroup?.name ?? matrix.name}</span></div>
                  <div className="sm-subtle">平级普通会话协调 · 一项目一团体 · {wsState === 'live' ? '状态实时' : '连接中断，使用最后快照'}{refreshing ? ' · 同步中…' : ''} · 修订 {matrix.revision}</div>
                </div>
              </div>
            </div>
            {headerActions}
          </div>
          {groupBar}
          {currentGroupArchived && <div className="sm-alert">当前团体已归档，只读。恢复团体后才能继续派发、执行和验收。</div>}
          {error && <div className="sm-error">{error}</div>}
          {hotUpdateNeedsReload && <div className="sm-alert">
            <div className="sm-row" style={{ justifyContent: 'space-between' }}>
              <span>新版本已生效，但前端模块未自动热替换。</span>
              <button className="sm-btn" type="button" onClick={() => window.location.reload()}>刷新页面</button>
            </div>
          </div>}
          {wsState !== 'live' && <div className="sm-alert">实时连接未建立。页面仍可发送明确命令，但监控只显示最后成功读取的快照；不会把旧状态显示为实时。</div>}
          <div className="sm-toolbar">
            <div className="sm-nav">{tabs}</div>
          </div>
          {busy && <div className="sm-subtle">正在处理：{busy}…</div>}
          {content}
        </div>
        {renderModal()}
        {renderUpgradeModal()}
        {docView && <Modal title={docView.data?.title ? `${docView.data.title} · v${docView.revision}` : '共享资料'} onClose={() => setDocView(null)}>
          {docView.loading && <div className="sm-subtle">正在读取…</div>}
          {docView.error && <div className="sm-error">{docView.error}</div>}
          {docView.data?.kind === 'text' && <div className="sm-activity-item" style={{ maxHeight: '55vh', overflow: 'auto' }}>{docView.data.text}</div>}
          {docView.data?.kind === 'attachment' && <div className="sm-hint">附件：{docView.data.name}（{docView.data.bytes} 字节）。<button className="sm-btn" onClick={() => window.open(`${apiBase()}/docs/${encodeURIComponent(docView.docId)}/revisions/${docView.revision}/file`, '_blank', 'noopener')}>下载</button></div>}
        </Modal>}
        {toast && <div className={`sm-toast ${toast.kind === 'error' ? 'sm-error' : 'sm-success'}`} role="status">{toast.text}</div>}
      </div>
    }

    function TaskPill({ tone = 'neutral', children, title }) {
      return <span className={`stv-pill ${tone}`} title={title}>{children}</span>
    }

    function taskStageOf(task) {
      if (task.status === 'open') return 'open'
      if (task.status === 'in_progress' || task.status === 'blocked') return 'progress'
      if (task.status === 'review') return 'review'
      if (task.status === 'done') return 'done'
      return 'other'
    }

    function taskAssigneeNames(task) {
      return [...new Set((task.assignees ?? []).map(item => item?.label).filter(Boolean))]
    }

    function taskHealthBadges(task) {
      const badges = []
      const warnings = task.health?.warnings ?? []
      if (warnings.some(warning => warning.code === 'no_progress')) badges.push('陈旧')
      if ((task.health?.possibleReplacedBy?.length ?? 0) > 0) badges.push('疑似被覆盖')
      return badges
    }

    function taskPendingDependencies(task, byId) {
      return (task.dependencies ?? []).filter(dependencyId => {
        const dependency = byId.get(dependencyId)
        return !dependency || !dependency.terminal
      }).length
    }

    function isAssignedToViewer(task, viewer) {
      return !!viewer?.seatId && !task.terminal && (task.assigneeSeatIds ?? []).includes(viewer.seatId)
    }

    function isPendingReview(task) {
      return task.status === 'review' && task.acceptance === 'pending'
    }

    function taskRoleMatchesViewer(task, viewer) {
      if (!task.requiredRole) return true
      const required = String(task.requiredRole).trim().toLowerCase()
      const own = String(viewer?.seatLabel ?? '').trim().toLowerCase()
      return !!required && !!own && required === own
    }

    function isClaimableForViewer(task, viewer, byId) {
      if (!viewer || viewer.role === 'unbound' || viewer.role === 'primary' || viewer.held) return false
      if (task.status !== 'open' || task.terminal || task.unassigned !== true) return false
      if ((task.dependencies ?? []).some(dependencyId => !byId.get(dependencyId)?.terminal)) return false
      return taskRoleMatchesViewer(task, viewer)
    }

    function isResponsibleTask(task, viewer) {
      if (!viewer || viewer.role === 'unbound') return false
      if (viewer.role === 'primary') return false
      if (viewer.role === 'reviewer') return isPendingReview(task) || isAssignedToViewer(task, viewer)
      return isAssignedToViewer(task, viewer)
    }

    function sortTasksForViewer(tasks, viewer) {
      return [...tasks].sort((left, right) => {
        const leftCurrent = isResponsibleTask(left, viewer) ? 0 : 1
        const rightCurrent = isResponsibleTask(right, viewer) ? 0 : 1
        if (leftCurrent !== rightCurrent) return leftCurrent - rightCurrent
        const leftWarning = (left.health?.warnings?.length ?? 0) > 0 ? 0 : 1
        const rightWarning = (right.health?.warnings?.length ?? 0) > 0 ? 0 : 1
        if (leftWarning !== rightWarning) return leftWarning - rightWarning
        return String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? ''))
          || String(left.taskId).localeCompare(String(right.taskId))
      })
    }

    function taskNextStep(task, view, viewer, byId) {
      if (task.status === 'done') return '已完成'
      if (task.status === 'cancelled') return '已取消'
      if (task.status === 'superseded') return '已被取代'
      if (task.status === 'blocked') return '需要解除阻塞'
      const responsible = isResponsibleTask(task, viewer)
      if (task.status === 'review') {
        if (viewer?.role === 'reviewer' && responsible) return '等待当前会话复核'
        const reviewerLabel = view?.seats?.find(seat => seat.id === view?.matrix?.effectiveReviewerSeatId)?.label
        return reviewerLabel ? `等待 ${reviewerLabel} 复核` : '等待评审席或 owner 验收'
      }
      const pending = taskPendingDependencies(task, byId)
      if (pending > 0) return `等待依赖任务完成（还剩 ${pending} 项）`
      const assignees = taskAssigneeNames(task)
      if (task.status === 'open') {
        if (isClaimableForViewer(task, viewer, byId)) return '职务匹配，等待当前会话领取'
        if (isAssignedToViewer(task, viewer)) return '等待当前会话开始'
        return assignees.length ? `等待 ${assignees.join('、')} 开始` : '等待主控分派或成员领取'
      }
      if (task.status === 'in_progress') {
        if (isAssignedToViewer(task, viewer)) return '等待当前会话提交任务报告'
        return assignees.length ? `等待 ${assignees.join('、')} 提交任务报告` : '等待成员提交任务报告'
      }
      return '等待下一步'
    }

    function TaskCard({ task, view, viewer, byId, showStatus = false }) {
      const responsible = isResponsibleTask(task, viewer)
      const health = taskHealthBadges(task)
      const assignees = taskAssigneeNames(task)
      const progress = task.subtaskProgress
      const terminal = ['done', 'cancelled', 'superseded'].includes(task.status)
      const tags = []
      if (responsible) tags.push(<TaskPill key="current" tone="brand">当前会话</TaskPill>)
      if (showStatus) tags.push(<TaskPill key="status" tone={taskStatusTone(task.status)}>{taskLabel(task.status)}</TaskPill>)
      if (task.status === 'blocked' && !showStatus) tags.push(<TaskPill key="blocked" tone="error">阻塞</TaskPill>)
      if (task.status === 'review' && task.acceptance === 'pending') tags.push(<TaskPill key="acceptance" tone="warn">{acceptanceLabel(task.acceptance)}</TaskPill>)
      if (task.acceptance === 'returned') tags.push(<TaskPill key="acceptance" tone="error">{acceptanceLabel(task.acceptance)}</TaskPill>)
      if (task.status === 'done' && task.acceptance === 'accepted') tags.push(<TaskPill key="accepted" tone="good">已验收</TaskPill>)
      return <article className={`stv-card ${responsible ? 'current' : ''} ${terminal ? 'terminal' : ''}`} data-task-id={task.taskId}>
        <div className="stv-card-title">{task.title}</div>
        {tags.length > 0 && <div className="stv-card-tags">{tags}</div>}
        <div className="stv-card-meta">
          <span>{assignees.length ? <>指派：<strong>{assignees.join('、')}</strong></> : '未分派'}</span>
          {task.requiredRole && <span className="stv-card-role">负责职务 <strong>{task.requiredRole}</strong></span>}
          {progress && <span>子任务 {progress.settled}/{progress.total}</span>}
          <span title={fmtDateTime(task.updatedAt)}>更新 {fmtShortDateTime(task.updatedAt)}</span>
        </div>
        {health.length > 0 && <div className="stv-card-warn">
          {health.map(label => <TaskPill key={label} tone="warn">{label}</TaskPill>)}
        </div>}
        {task.latestReport && <div className="stv-card-report">
          <div className="stv-card-report-label">最新成员汇报 · {task.latestReport.seatLabel ?? '成员'} · {fmtShortDateTime(task.latestReport.at)}</div>
          <div className="stv-card-report-text">{task.latestReport.text || '（未填写汇报正文）'}</div>
        </div>}
        {!terminal && <div className="stv-card-next">下一步：{taskNextStep(task, view, viewer, byId)}</div>}
      </article>
    }

    function SessionTaskView({ sessionId, ctx }) {
      const [view, setView] = useState(null)
      const [loading, setLoading] = useState(true)
      const [refreshing, setRefreshing] = useState(false)
      const [error, setError] = useState(null)
      const [showDone, setShowDone] = useState(false)
      const [showOther, setShowOther] = useState(false)
      const viewRef = useRef(null)
      const loadRef = useRef(null)
      const loadSeq = useRef(0)

      useEffect(() => {
        let disposed = false
        let socket = null
        let reconnectTimer = null
        let refreshTimer = null
        let retry = 0
        setView(null)
        viewRef.current = null
        setError(null)
        setLoading(true)
        setRefreshing(false)
        setShowDone(false)
        setShowOther(false)

        const scheduleRefresh = () => {
          if (disposed || refreshTimer) return
          refreshTimer = setTimeout(() => {
            refreshTimer = null
            void loadRef.current?.()
          }, 90)
        }

        const refresh = async () => {
          if (disposed) return
          if (!sessionId) {
            setError('当前会话 ID 不可用。')
            setLoading(false)
            return
          }
          const seq = ++loadSeq.current
          if (!viewRef.current) setLoading(true)
          setRefreshing(true)
          const init = typeof AbortSignal?.timeout === 'function'
            ? { signal: AbortSignal.timeout(15000) }
            : undefined
          try {
            const body = await request(`/session-tasks?sessionId=${encodeURIComponent(sessionId)}`, init)
            if (disposed || seq !== loadSeq.current) return
            if (!body?.view || body.view.sessionId !== sessionId) {
              throw new Error('任务入口返回了不匹配的会话。')
            }
            viewRef.current = body.view
            setView(body.view)
            setError(null)
          } catch (err) {
            if (disposed || seq !== loadSeq.current) return
            setError(errorText(err))
          } finally {
            if (!disposed && seq === loadSeq.current) {
              setLoading(false)
              setRefreshing(false)
            }
          }
        }
        loadRef.current = refresh

        const connect = () => {
          if (disposed || typeof WebSocket === 'undefined') return
          try {
            socket = new WebSocket(wsUrl())
          } catch {
            reconnectTimer = setTimeout(connect, 2000)
            return
          }
          socket.onopen = () => {
            if (disposed) return
            retry = 0
            try {
              socket.send(JSON.stringify({ op: 'subscribe', protocol: 1, groupId: viewRef.current?.group?.id ?? null }))
            } catch {}
          }
          socket.onmessage = event => {
            if (disposed) return
            let message
            try { message = JSON.parse(event.data) } catch { return }
            if (message?.type !== 'changed') return
            const current = viewRef.current
            if (!current) return scheduleRefresh()
            if (current.group?.id && message.groupId && message.groupId !== current.group.id) return
            scheduleRefresh()
          }
          socket.onclose = () => {
            if (disposed) return
            retry += 1
            reconnectTimer = setTimeout(connect, Math.min(15000, 1000 * (2 ** Math.min(4, retry - 1))))
          }
          socket.onerror = () => {}
        }

        void refresh()
        connect()
        return () => {
          disposed = true
          loadSeq.current += 1
          if (refreshTimer) clearTimeout(refreshTimer)
          if (reconnectTimer) clearTimeout(reconnectTimer)
          try { socket?.close() } catch {}
          if (loadRef.current === refresh) loadRef.current = null
        }
      }, [sessionId])

      const reload = () => { void loadRef.current?.() }
      const workspace = view?.workspace ?? null
      const group = view?.group ?? null
      const matrix = view?.matrix ?? null
      const viewer = view?.viewer ?? { role: 'unbound', seatId: null, seatLabel: null, held: false }
      const tasks = Array.isArray(view?.tasks) ? view.tasks : []
      const summary = view?.board?.summary ?? null
      const byId = new Map(tasks.map(task => [task.taskId, task]))
      const mode = matrix?.controlMode ?? group?.controlMode ?? null
      const role = viewer.role ?? 'unbound'
      const roleName = { primary: '主控', reviewer: '评审席', member: '成员', unbound: '未绑定' }[role] ?? role

      const responsibleTasks = sortTasksForViewer(tasks.filter(task => isResponsibleTask(task, viewer)), viewer)
      const claimableForViewer = sortTasksForViewer(tasks.filter(task => isClaimableForViewer(task, viewer, byId)), viewer)
      const pendingReviewTasks = tasks.filter(isPendingReview)
      const assignedToViewer = tasks.filter(task => isAssignedToViewer(task, viewer))
      const assignedNonReview = assignedToViewer.filter(task => !isPendingReview(task))

      const activeTasks = tasks.filter(task => taskStageOf(task) !== 'other')
      const openTasks = sortTasksForViewer(activeTasks.filter(task => task.status === 'open'), viewer)
      const progressTasks = sortTasksForViewer(activeTasks.filter(task => task.status === 'in_progress' || task.status === 'blocked'), viewer)
      const reviewTasks = sortTasksForViewer(activeTasks.filter(task => task.status === 'review'), viewer)
      const doneTasks = sortTasksForViewer(activeTasks.filter(task => task.status === 'done'), viewer)
      const otherTasks = sortTasksForViewer(tasks.filter(task => taskStageOf(task) === 'other'), viewer)
      const stages = [
        { key: 'open', title: '待处理', cls: 'open', tasks: openTasks },
        { key: 'progress', title: '进行中', cls: 'progress', tasks: progressTasks },
        { key: 'review', title: '待复核', cls: 'review', tasks: reviewTasks },
        { key: 'done', title: '完成', cls: 'done', tasks: doneTasks },
      ]

      const statusCounts = summary?.byStatus ?? {}
      const doneCount = statusCounts.done ?? 0
      const cancelledCount = statusCounts.cancelled ?? 0
      const supersededCount = statusCounts.superseded ?? 0
      const effectiveTotal = Math.max(0, (summary?.total ?? 0) - cancelledCount - supersededCount)
      const progressSegments = effectiveTotal > 0 ? [
        { key: 'done', count: doneCount },
        { key: 'review', count: statusCounts.review ?? 0 },
        { key: 'progress', count: statusCounts.in_progress ?? 0 },
        { key: 'blocked', count: statusCounts.blocked ?? 0 },
        { key: 'open', count: statusCounts.open ?? 0 },
      ] : []

      const openMatrix = (tab, options = {}) => {
        navigateToMatrix(ctx, { tab, groupId: group?.id ?? null, ...options })
      }
      const openRelation = () => navigateToMatrix(ctx, { tab: 'graph', groupId: group?.id ?? null })

      const renderEmpty = ({ icon, title, copy, actions = [] }) => <div className="stv-empty">
        <div className="stv-empty-icon">{icon ?? <Icon size={18} />}</div>
        <h2 className="stv-empty-title">{title}</h2>
        <p className="stv-empty-copy">{copy}</p>
        {actions.length > 0 && <div className="stv-empty-actions">
          {actions.map((action, index) => <button key={action.label} className={`stv-btn ${index === 0 ? 'primary' : ''}`} type="button" disabled={action.disabled} onClick={action.onClick}>{action.label}</button>)}
        </div>}
      </div>

      const renderRole = () => {
        if (role === 'unbound') {
          return <section className="stv-panel stv-role unbound" aria-label="当前会话负责">
            <div className="stv-panel-head">
              <div className="stv-role-identity">
                <h2 className="stv-section-title">当前会话负责</h2>
                <span className="stv-role-name">未绑定</span>
              </div>
              <span className="stv-section-note">不会发送消息或唤醒会话</span>
            </div>
            <p className="stv-role-desc">当前会话未绑定：当前会话不是这个团体的成员。下方仍显示当前工作区团体的任务；要显示“当前会话负责什么”，请先把当前会话绑定为席位。</p>
            <div className="stv-role-actions">
              <button className="stv-btn" type="button" onClick={openRelation}>打开关系页</button>
            </div>
          </section>
        }
        const stats = [
          { label: '未完成', value: summary?.unfinished ?? 0, tone: '' },
          { label: '待分派', value: summary?.unassigned ?? 0, tone: '' },
          { label: '阻塞', value: statusCounts.blocked ?? 0, tone: 'danger' },
          { label: '待复核', value: summary?.pendingAcceptance ?? 0, tone: 'warn' },
          { label: '陈旧', value: summary?.stale ?? 0, tone: 'warn' },
        ]
        return <section className="stv-panel stv-role" aria-label="当前会话负责">
          <div className="stv-panel-head">
            <div className="stv-role-identity">
              <h2 className="stv-section-title">当前会话负责</h2>
              <span className="stv-role-name">{roleName}</span>
              {viewer.seatLabel && viewer.seatLabel !== roleName && <span className="stv-section-note">{viewer.seatLabel}</span>}
              {viewer.held && <TaskPill tone="warn">人工接管</TaskPill>}
            </div>
            <span className="stv-section-note">不会发送消息或唤醒会话</span>
          </div>
          {role === 'primary' && <>
            <p className="stv-role-desc">统筹本组的派单、跟踪与收尾；下面列出需要主控关注的事项数量。</p>
            <dl className="stv-stats">
              {stats.map(item => {
                const className = item.value === 0 ? 'stv-stat zero' : item.tone ? `stv-stat ${item.tone}` : 'stv-stat'
                return <div className={className} key={item.label}>
                  <dt className="stv-stat-label">{item.label}</dt>
                  <dd className="stv-stat-value">{item.value}</dd>
                </div>
              })}
            </dl>
          </>}
          {role === 'member' && <>
            <p className="stv-role-desc">{responsibleTasks.length > 0
              ? `负责 ${responsibleTasks.length} 项未完成任务。`
              : '当前会话暂无待处理任务。'}{responsibleTasks.length === 0 && (summary?.unfinished ?? 0) > 0 ? ` 本组还有 ${summary.unfinished} 项未完成任务。` : ''}</p>
            {claimableForViewer.length > 0 && <p className="stv-role-desc">职务匹配、可领取 {claimableForViewer.length} 项：{claimableForViewer.slice(0, 3).map(task => task.title).join('、')}{claimableForViewer.length > 3 ? ' 等' : ''}。请在当前会话让 Agent 调用 matrix_task action=claim 领取。</p>}
            {responsibleTasks.length > 0 && renderResponsibleList()}
          </>}
          {role === 'reviewer' && <>
            <p className="stv-role-desc">{pendingReviewTasks.length > 0
              ? `负责复核 ${pendingReviewTasks.length} 项待复核任务。`
              : '当前没有待复核任务。'}{assignedNonReview.length > 0 ? ` 另有 ${assignedNonReview.length} 项指派任务。` : ''}</p>
            {responsibleTasks.length > 0 && renderResponsibleList()}
          </>}
        </section>
      }

      const renderResponsibleList = () => <>
        <div className="stv-role-list">
          {responsibleTasks.slice(0, 4).map(task => <div className="stv-role-task" key={task.taskId}>
            <div className="stv-role-task-title">{task.title}</div>
            <TaskPill tone={taskStatusTone(task.status)}>{taskLabel(task.status)}</TaskPill>
            <div className="stv-role-task-next">下一步：{taskNextStep(task, view, viewer, byId)}</div>
          </div>)}
        </div>
        {responsibleTasks.length > 4 && <p className="stv-section-note">另有 {responsibleTasks.length - 4} 项，见下方流程。</p>}
      </>

      const renderProgress = () => {
        if (!summary) return null
        return <section className="stv-panel stv-progress-panel" aria-label="本组进度">
          <div className="stv-panel-head">
            <h2 className="stv-section-title">本组进度</h2>
            <span className="stv-section-note">与看板同口径</span>
          </div>
          <div className="stv-progress">
            <div className="stv-progress-top">
              <div className="stv-progress-figure">{doneCount}<span>/ {effectiveTotal} 已完成</span></div>
              <div className="stv-progress-note">
                共 {summary.total ?? 0} 项{(cancelledCount + supersededCount) > 0 ? `（已取消 ${cancelledCount}、被取代 ${supersededCount} 另计）` : ''}
              </div>
            </div>
            {effectiveTotal > 0
              ? <div className="stv-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={effectiveTotal} aria-valuenow={doneCount} aria-label={`完成 ${doneCount} 项，共 ${effectiveTotal} 项`}>
                  {progressSegments.map(segment => segment.count > 0 && <span key={segment.key} className={`stv-progress-seg ${segment.key}`} style={{ width: `${(segment.count / effectiveTotal) * 100}%` }} />)}
                </div>
              : <div className="stv-progress-track" aria-hidden="true" />}
            <div className="stv-counts">
              <span className="stv-count done">完成 {doneCount}</span>
              <span className="stv-count open">待处理 {statusCounts.open ?? 0}</span>
              <span className="stv-count progress">进行中 {statusCounts.in_progress ?? 0}</span>
              <span className="stv-count blocked">阻塞 {statusCounts.blocked ?? 0}</span>
              <span className="stv-count review">待复核 {statusCounts.review ?? 0}</span>
            </div>
            {((summary.stale ?? 0) > 0 || (summary.possibleCovered ?? 0) > 0) && <div className="stv-health">
              {(summary.stale ?? 0) > 0 && <TaskPill tone="warn">陈旧 {summary.stale}</TaskPill>}
              {(summary.possibleCovered ?? 0) > 0 && <TaskPill tone="warn">疑似被覆盖 {summary.possibleCovered}</TaskPill>}
              <span className="stv-section-note">仅提示，不会自动关闭或取代任务。</span>
            </div>}
          </div>
        </section>
      }

      const renderStageBody = stage => {
        if (stage.tasks.length === 0) return <div className="stv-stage-empty">暂无</div>
        return stage.tasks.map(task => <TaskCard key={task.taskId} task={task} view={view} viewer={viewer} byId={byId} />)
      }

      const renderFlow = () => {
        const activeStages = stages.filter(stage => stage.key !== 'done')
        const doneStage = stages.find(stage => stage.key === 'done')
        const doneTasks = doneStage?.tasks ?? []
        return <section className="stv-section stv-flow-section" aria-label="任务流程">
        <div className="stv-section-head">
          <h2 className="stv-section-title">任务流程</h2>
          <span className="stv-section-note">当前会话任务优先</span>
        </div>
        <div className="stv-flow">
          {activeStages.map(stage => <div className={`stv-stage ${stage.cls}`} key={stage.key} role="group" aria-label={`${stage.title}任务`}>
            <div className="stv-stage-head">
              <div className="stv-stage-title"><span className="stv-stage-dot" />{stage.title}</div>
              <span className="stv-stage-count">{stage.tasks.length}</span>
            </div>
            <div className="stv-stage-body">{renderStageBody(stage)}</div>
          </div>)}
          <div className="stv-stage done" role="group" aria-label="已完成任务">
            <button
              className="stv-stage-head stv-stage-toggle"
              type="button"
              aria-expanded={showDone}
              aria-label={showDone ? `收起已完成 ${doneTasks.length} 项` : `展开已完成 ${doneTasks.length} 项`}
              disabled={doneTasks.length === 0}
              onClick={() => setShowDone(value => !value)}
            >
              <span className="stv-stage-title"><span className="stv-stage-dot" />完成</span>
              <span className="stv-stage-toggle-side">
                <span className="stv-stage-count">{doneTasks.length}</span>
                {doneTasks.length > 0 && <>
                  <span className="stv-stage-toggle-label">{showDone ? '收起' : '展开'}</span>
                  <span className={`stv-chevron ${showDone ? 'open' : ''}`} aria-hidden="true" />
                </>}
              </span>
            </button>
            {showDone && doneTasks.length > 0 && <div className="stv-stage-body stv-done-grid">
              {doneTasks.map(task => <TaskCard key={task.taskId} task={task} view={view} viewer={viewer} byId={byId} />)}
            </div>}
            {!showDone && doneTasks.length === 0 && <div className="stv-stage-empty">暂无</div>}
          </div>
        </div>
        {otherTasks.length > 0 && <div className="stv-terminal">
          <button className="stv-fold-head" type="button" aria-expanded={showOther} onClick={() => setShowOther(value => !value)}>
            <span className="stv-fold-title"><span className="stv-other-dot" />已取消 / 已被取代<span className="stv-stage-count">{otherTasks.length}</span></span>
            <span className="stv-fold-side">
              <span className="stv-section-note">不计入完成进度</span>
              <span className="stv-fold-label">{showOther ? '收起' : '展开'}</span>
              <span className={`stv-chevron ${showOther ? 'open' : ''}`} aria-hidden="true" />
            </span>
          </button>
          {showOther && <div className="stv-terminal-grid">
            {otherTasks.map(task => <TaskCard key={task.taskId} task={task} view={view} viewer={viewer} byId={byId} showStatus />)}
          </div>}
        </div>}
      </section>
      }

      const renderReady = () => <>
        <div className="stv-overview">
          {renderRole()}
          {renderProgress()}
        </div>
        {renderFlow()}
      </>

      const showFullPanelButton = !!view && view.state === 'ready' && tasks.length > 0

      return <div className="stv-root" data-session-matrix-task-view="true">
        <style>{TASK_VIEW_CSS}</style>
        <div className="stv-shell">
          <div className="stv-head">
            <div className="stv-head-copy">
              <div className="stv-eyebrow">SESSION MATRIX / 任务</div>
              <div className="stv-title-row">
                <span className="stv-mark"><Icon size={18} /></span>
                <h1 className="stv-title">{group?.name ?? '当前工作区任务'}</h1>
              </div>
              {view && <div className="stv-context">
                {workspace
                  ? <span className="stv-context-item"><span className="stv-context-label">工作区</span><span className="stv-context-value" title={workspace.path ?? ''}>{workspace.title ?? workspace.path}</span></span>
                  : <span className="stv-context-item"><span className="stv-context-value">当前会话尚未归入工作区</span></span>}
                {group && <>
                  <span className="stv-context-sep" />
                  <span className="stv-context-item"><span className="stv-context-label">团体</span><span className="stv-context-value">{group.name}</span></span>
                </>}
                {mode && <TaskPill tone={mode === 'auto' ? 'brand' : 'neutral'}>{mode === 'auto' ? '自动调度' : '人工控制'}</TaskPill>}
                <span className="stv-context-sep" />
                <TaskPill tone="neutral" title="只读：不写任务、不发送消息、不唤醒会话">只读</TaskPill>
                <span className="stv-context-note">仅当前工作区</span>
              </div>}
            </div>
            <div className="stv-head-actions">
              <button className="stv-btn" type="button" disabled={refreshing} onClick={reload}>{refreshing ? '刷新中…' : '刷新'}</button>
              {showFullPanelButton && <button className="stv-btn primary" type="button" onClick={() => openMatrix('tasks')}>打开完整 Session Matrix</button>}
            </div>
          </div>
          {error && view && <div className="stv-banner error">刷新失败：{error}。当前仍显示上一次读取的状态。</div>}
          {loading && !view && <div className="stv-loading"><span className="stv-loading-dot" />正在读取当前工作区的任务…</div>}
          {!loading && !view && <div className="stv-banner error">{error ?? '读取任务入口失败。'}</div>}
          {!loading && !view && <div className="stv-section"><button className="stv-btn" type="button" disabled={refreshing} onClick={reload}>{refreshing ? '重试中…' : '重试'}</button></div>}
          {view && view.state === 'no_workspace' && renderEmpty({
            title: '当前会话尚未加入工作区',
            copy: '把它放入 DSH 工作区后，这里会显示该工作区的 Session Matrix 团体任务。',
          })}
          {view && view.state === 'no_group' && renderEmpty({
            title: '当前工作区还没有 Session Matrix 团体',
            copy: `这个入口只显示绑定到当前工作区的团体任务。为「${workspace?.title ?? workspace?.path ?? '当前工作区'}」创建团体后，任务会出现在这里；其他工作区的团体不会混入。`,
            actions: [
              { label: '创建团体', onClick: () => openMatrix('monitor', { clearGroup: true, openGroupCreate: true, projectPath: workspace?.path ?? null }) },
            ],
          })}
          {view && view.state === 'archived' && renderEmpty({
            title: '该工作区的团体已归档',
            copy: `团体「${group?.name ?? '未命名团体'}」已归档。恢复团体后任务会重新显示；归档期间不参与自动流程。`,
            actions: [{ label: '打开 Session Matrix', onClick: () => openMatrix('tasks') }],
          })}
          {view && view.state === 'ready' && tasks.length === 0 && renderEmpty({
            title: '当前工作区还没有任务',
            copy: `团体「${group?.name ?? '未命名团体'}」已创建，但还没有任务。主控创建并派单，或 owner 在任务页创建任务后，这里会显示当前会话负责的工作、进度和流程。`,
            actions: [{ label: '打开 Session Matrix', onClick: () => openMatrix('tasks') }],
          })}
          {view && view.state === 'ready' && tasks.length > 0 && renderReady()}
        </div>
      </div>
    }

    return {
      inject: ['slots', 'layout', 'uiWorkspace'],
      apply(ctx) {
        const Wrapped = () => <Page ctx={ctx} />
        const TasksView = props => <SessionTaskView {...props} ctx={ctx} />
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'session-matrix' }, Wrapped))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'session-matrix', order: 20, label: () => 'Session Matrix',
        }, Icon))
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'session-matrix-tasks', order: 50, label: () => '任务',
        }, TasksView))
        if (readHotUpdateMarker()?.reopenPanel) {
          let attempts = 0
          const reopen = () => {
            if (!readHotUpdateMarker()?.reopenPanel) return
            try {
              ctx.layout.selectPanel('session-matrix')
              return
            } catch {}
            attempts += 1
            if (attempts < 40) setTimeout(reopen, 50)
          }
          setTimeout(reopen, 0)
        }
      },
    }
  },
})
