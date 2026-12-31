import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const fixture = {
  protocolVersion: 1,
  groupId: 'group_demo',
  group: { id: 'group_demo', name: 'Admin-OS 项目组', projectPath: '/home/llama/admin-os', archivedAt: null, seatCount: 3, taskCount: 2, pendingReviewCount: 0, queuedMessageCount: 0, controlMode: 'manual' },
  groups: [
    { id: 'group_demo', name: 'Admin-OS 项目组', projectPath: '/home/llama/admin-os', archivedAt: null, seatCount: 3, taskCount: 2, pendingReviewCount: 0, queuedMessageCount: 0, controlMode: 'manual' },
    { id: 'group_second', name: 'WordPress 项目组', projectPath: '/home/llama/WordPress', archivedAt: null, seatCount: 4, taskCount: 5, pendingReviewCount: 1, queuedMessageCount: 0, controlMode: 'auto' },
  ],
  matrix: { id: 'matrix_demo', name: 'Demo Matrix', revision: 9, controlEpoch: 3, controlMode: 'manual', primarySeatId: 'seat_primary', reviewerSeatId: 'seat_member', effectiveReviewerSeatId: 'seat_member', createdAt: '2026-12-17T00:00:00.000Z' },
  limits: {
    maxHop: 6, maxAutoMessages: 24, maxAutoTurns: 12, autoWindowMs: 600000, maxAutoWakesPerWindow: 12,
    maxAutoConcurrent: 2, maxAutoPendingPerTarget: 1, repeatedEdgeLimit: 3,
    autoClaimEnabled: true, autoReviewEnabled: true, taskTimeoutAlertsEnabled: true,
    maxAutoQueuePerTarget: 8, maxAutoQueueTotal: 32, maxMessageChars: 16000, maxDocChars: 262144,
    maxAttachmentBytes: 20971520, maxAttachmentReadBytes: 65536, clearConfirmationTtlMs: 60000,
    taskTimeouts: { queuedMs: 300000, startedMs: 120000, executingMs: 1800000 },
  },
  scanEnvironment: { autoClaimDisabledByEnv: false, autoReviewDisabledByEnv: false },
  seats: [
    { id: 'seat_primary', label: '主控席位', held: false, bindingEpoch: 1, activeBindingId: 'bind_primary', binding: { id: 'bind_primary', seatId: 'seat_primary', sessionId: 'session-primary', bindingEpoch: 1, createdAt: '2026-12-17T00:00:00.000Z', endedAt: null } },
    { id: 'seat_member', label: '研究席位', held: false, bindingEpoch: 2, activeBindingId: 'bind_member', createdBy: 'agent', createdBySeatId: 'seat_primary', agentPreset: 'standard', persona: '你负责接口研究与核对，输出可验证的结论。', binding: { id: 'bind_member', seatId: 'seat_member', sessionId: 'session-member', bindingEpoch: 2, createdAt: '2026-12-17T00:00:00.000Z', endedAt: null } },
    { id: 'seat_empty', label: '待绑定席位', held: false, bindingEpoch: 0, activeBindingId: null, binding: null },
  ],
  bindings: [],
  messages: [
    { id: 'msg_1', deliveryId: 'del_1', chainId: 'chain_1', hop: 0, origin: 'human', originSeatId: null, targetSeatId: 'seat_primary', targetSessionId: 'session-primary', text: '请安排一个任务。', status: 'ended', createdAt: '2026-12-17T01:00:00.000Z', evidence: [{ kind: 'committed', at: '2026-12-17T01:00:01.000Z', turn: 1 }, { kind: 'turn_ended', at: '2026-12-17T01:00:02.000Z', turn: 1, seq: 20 }] },
    { id: 'msg_2', deliveryId: 'del_2', chainId: 'chain_1', hop: 1, origin: 'agent', originSeatId: 'seat_primary', targetSeatId: 'seat_member', targetSessionId: 'session-member', text: '请核对接口表。', status: 'accepted', createdAt: '2026-12-17T01:00:03.000Z', evidence: [{ kind: 'accepted', at: '2026-12-17T01:00:03.500Z' }] },
    { id: 'msg_3', deliveryId: 'del_3', chainId: 'chain_1', hop: 2, origin: 'agent', originSeatId: 'seat_member', targetSeatId: 'seat_primary', targetSessionId: 'session-primary', text: '接口表核对完成。', status: 'ended', createdAt: '2026-12-17T01:00:05.000Z', evidence: [{ kind: 'committed', at: '2026-12-17T01:00:05.500Z', turn: 2 }, { kind: 'turn_ended', at: '2026-12-17T01:00:06.000Z', turn: 2, seq: 24 }] },
  ],
  chains: [{ id: 'chain_1', rootMessageId: 'msg_1', rootSeatId: 'seat_primary', state: 'active', breaker: null, limits: { maxHop: 6, maxAutoMessages: 24, maxAutoTurns: 12, autoWindowMs: 600000, maxAutoWakesPerWindow: 12, maxAutoConcurrent: 2, maxAutoPendingPerTarget: 1, repeatedEdgeLimit: 3 }, counters: { messages: 1, wakesReserved: 1, turns: [] }, edgeCounts: {} }],
  tasks: [
    { id: 'task_1', title: '核对接口', description: '检查接口表并给出缺口。', status: 'in_progress', acceptance: 'pending', version: 2, dependencies: [], assignments: [{ id: 'assign_1', seatId: 'seat_member', messageId: 'msg_2', claimedBy: 'auto' }], artifactRefs: [], notes: [], createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T01:00:00.000Z' },
    { id: 'task_2', title: '待分派任务', description: '验证未分派入口。', status: 'open', acceptance: 'pending', version: 1, dependencies: [], assignments: [], artifactRefs: [], notes: [], createdAt: '2026-12-17T00:00:00.000Z', updatedAt: '2026-12-17T01:00:00.000Z' },
  ],
  docs: [{ id: 'doc_1', title: '接口资料', currentRevision: 2, withdrawnAt: null, revisions: [{ n: 1, kind: 'text', createdAt: '2026-12-17T00:00:00.000Z', withdrawnAt: null, bytes: 12 }, { n: 2, kind: 'text', createdAt: '2026-12-17T00:10:00.000Z', withdrawnAt: null, bytes: 15 }] }],
  sessions: [
    { sessionId: 'session-primary', running: false, agentAvailable: true, parentSessionId: null, origin: null, tokenUsage: { uncachedInputTokens: 1200, cacheReadTokens: 3400, cacheWriteTokens: 0, outputTokens: 420 } },
    { sessionId: 'session-member', running: true, agentAvailable: true, parentSessionId: null, origin: null, tokenUsage: { uncachedInputTokens: 900, cacheReadTokens: 1500, cacheWriteTokens: 200, outputTokens: 350 } },
    { sessionId: 'session-free', running: false, agentAvailable: true, parentSessionId: null, origin: null },
  ],
  panes: [{
    bindingId: 'bind_primary', bindingEpoch: 1, sessionId: 'session-primary', status: 'snapshot', cursor: 20,
    activities: [
      { seq: 10, time: '2026-12-17T01:00:00.000Z', kind: 'user', text: '请安排一个任务。' },
      { seq: 15, time: '2026-12-17T01:00:01.000Z', kind: 'assistant', text: '已经分派给研究席位。' },
      { seq: 20, time: '2026-12-17T01:00:02.000Z', kind: 'turn-end', turn: 1, reason: 'completed' },
    ],
  }],
  plugin: {
    currentVersion: '1.6.1',
    source: { kind: 'local', label: '本地发布目录' },
    latest: {
      version: '1.6.2',
      sha256: 'a'.repeat(64),
      tarball: 'local-dsh-session-matrix-1.6.2.tgz',
      publishedAt: '2026-12-18T10:00:00.000Z',
      source: 'local',
    },
    available: true,
    checkRequired: false,
    checkedAt: '2026-12-18T10:00:00.000Z',
    error: null,
    upgrade: { inFlight: null, lastUpgrade: null },
  },
  revision: 9,
}

function tick(ms = 20) { return new Promise(resolve => setTimeout(resolve, ms)) }

test('native React page renders all tabs from a real-shaped snapshot in jsdom', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://matrix.test/', runScripts: 'dangerously', pretendToBeVisual: true })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  window.fetch = async (url, init) => {
    requests.push({ url: String(url), init })
    if (String(url).includes('/bootstrap')) return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: structuredClone(fixture) }) }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  class MockWebSocket {
    constructor(url) { this.url = url; MockWebSocket.last = this; setTimeout(() => this.onopen?.(), 0) }
    send() {}
    close() { this.closed = true; this.onclose?.() }
  }
  window.WebSocket = MockWebSocket
  window.confirm = () => true

  let loaded
  window.__ModuleLoader__ = { load(entry) { loaded = entry } }
  window.eval(await readFile(new URL('../client.js', import.meta.url), 'utf8'))
  assert.ok(loaded)
  const plugin = loaded.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected runtime require: ${name}`)
  })
  let mainComponent
  const ctx = {
    slots: {
      inject(_key, callback) { return callback() },
      register(options, component) { if (options.name === 'main') mainComponent = component; return () => {} },
    },
    layout: {},
    uiWorkspace: {},
  }
  plugin.apply(ctx)
  assert.ok(mainComponent)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => { root.render(React.createElement(mainComponent)); await tick(50) })
  const text = document.body.textContent
  assert.match(text, /Session Matrix/)
  assert.match(text, /Agent 网络/)
  assert.match(text, /监控中心/)
  assert.match(text, /会话用量/)
  assert.ok(document.querySelector('.sm-monitor-toolbar'))
  assert.ok(document.querySelector('.sm-monitor-mode-toggle'))
  assert.match(text, /Admin-OS 项目组/)
  assert.match(text, /\/home\/llama\/admin-os/)
  assert.match(text, /事件检查/)
  assert.match(text, /跨 Agent 协作/)
  assert.match(text, /协作任务/)
  assert.match(text, /发现 v1.6.2/)
  assert.match(text, /一键热更新/)
  assert.ok(requests.some(request => request.url.includes('/bootstrap') && request.url.includes('panes=0')), 'overview should request sessions without pane snapshots')
  assert.ok(requests.some(request => request.url.includes('/bootstrap') && request.url.includes('compact=1')), 'the Web UI should use the compact snapshot')
  assert.match(text, /显示 3 \/ 3/)
  assert.equal(document.querySelectorAll('.sm-node').length, 3)
  assert.ok(document.querySelectorAll('.sm-lane-label').length >= 2)
  assert.match(document.querySelector('.sm-event-detail')?.textContent ?? '', /参与者/)
  assert.match(document.querySelector('.sm-event-detail')?.textContent ?? '', /回执链/)
  assert.ok(requests.some(request => request.url.includes('/bootstrap')))
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(30) })
  }
  const groupSelect = document.querySelector('select[aria-label="选择团体"]')
  assert.ok(groupSelect)
  assert.deepEqual([...groupSelect.options].map(option => option.textContent), ['Admin-OS 项目组', 'WordPress 项目组'])
  await act(async () => {
    groupSelect.value = 'group_second'
    groupSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick(50)
  })
  assert.ok(requests.some(request => request.url.includes('bootstrap?groupId=group_second')))
  await click('发现 v1.6.2')
  assert.match(document.body.textContent, /版本与在线热更新/)
  assert.match(document.body.textContent, /一键热更新到 v1.6.2/)
  const closeUpgrade = [...document.querySelectorAll('.sm-modal button')].find(button => button.getAttribute('aria-label') === '关闭')
  assert.ok(closeUpgrade)
  await act(async () => { closeUpgrade.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(30) })
  const eventListText = () => document.querySelector('.sm-event-list')?.textContent ?? ''
  await click('委派 1')
  assert.match(eventListText(), /请核对接口表。/)
  assert.doesNotMatch(eventListText(), /请安排一个任务。/)
  await click('回报 1')
  assert.match(eventListText(), /接口表核对完成。/)
  assert.doesNotMatch(eventListText(), /请核对接口表。/)
  await click('全部 3')
  const sourceSelect = document.querySelector('select[aria-label="事件来源筛选"]')
  assert.ok(sourceSelect)
  await act(async () => {
    sourceSelect.value = 'agent'
    sourceSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick(30)
  })
  assert.match(eventListText(), /接口表核对完成。/)
  assert.doesNotMatch(eventListText(), /请安排一个任务。/)
  await act(async () => {
    sourceSelect.value = 'all'
    sourceSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick(30)
  })
  await click('进行中 1')
  assert.match(document.querySelector('.sm-task-list')?.textContent ?? '', /核对接口/)
  await click('全部 2')
  await click('实时分屏')
  await tick(40)
  assert.ok(requests.some(request => /\/bootstrap(\?|$)/.test(request.url) && !request.url.includes('panes=0')), 'split view should request pane snapshots')
  assert.match(document.body.textContent, /分屏席位/)
  assert.match(document.body.textContent, /会话公开活动/)
  assert.match(document.body.textContent, /主控创建/)
  assert.match(document.body.textContent, /你负责接口研究与核对/)
  await click('任务')
  assert.match(document.body.textContent, /新建任务/)
  assert.match(document.body.textContent, /核对接口/)
  assert.match(document.body.textContent, /自动领取/)
  assert.match(document.body.textContent, /自动评审席：研究席位/)
  assert.match(document.body.textContent, /任务进入待复核后会通知评审席/)
  await click('看板')
  assert.ok(document.querySelectorAll('.sm-column').length >= 5)
  await click('列表')
  assert.ok(document.querySelector('.sm-task-worklist'))
  const unassignedCard = [...document.querySelectorAll('.sm-task')].find(card => card.textContent.includes('待分派任务'))
  assert.ok(unassignedCard)
  const cardButtons = [...unassignedCard.querySelectorAll('button')].map(button => button.textContent.trim())
  assert.ok(cardButtons.includes('分派'))
  assert.ok(!cardButtons.includes('重派'))
  await click('新建任务')
  assert.match(document.body.textContent, /创建并分派/)
  const form = document.querySelector('form.sm-form')
  const titleInput = form.querySelector('input[name="title"]')
  const seatSelect = form.querySelector('select[name="seatId"]')
  assert.deepEqual([...seatSelect.options].map(option => option.textContent), ['暂不分派', '主控席位', '研究席位'])
  titleInput.value = 'UI 创建并分派任务'
  titleInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  seatSelect.value = 'seat_member'
  seatSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  await click('创建并分派')
  const createCommand = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'task.create')
  assert.ok(createCommand)
  assert.equal(createCommand.payload.seatId, 'seat_member')
  assert.deepEqual(createCommand.payload.dependencies, [])
  const splitTargetCard = [...document.querySelectorAll('.sm-task')].find(card => card.textContent.includes('待分派任务'))
  const splitButton = [...splitTargetCard.querySelectorAll('button')].find(button => button.textContent.trim() === '拆分为子任务')
  assert.ok(splitButton, 'unassigned leaf task should expose split')
  await act(async () => {
    splitButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(30)
  })
  assert.match(document.body.textContent, /拆分为子任务：待分派任务/)
  const splitModal = document.querySelector('.sm-modal')
  assert.ok(splitModal)
  const splitInputs = [...splitModal.querySelectorAll('.sm-split-row input')]
  assert.equal(splitInputs.length, 2)
  await act(async () => {
    const setInputValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setInputValue.call(splitInputs[0], '子任务 A')
    splitInputs[0].dispatchEvent(new window.Event('input', { bubbles: true }))
    setInputValue.call(splitInputs[1], '子任务 B')
    splitInputs[1].dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick(20)
  })
  assert.deepEqual(splitInputs.map(input => input.value), ['子任务 A', '子任务 B'])
  await act(async () => {
    splitModal.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(40)
  })
  const splitCommand = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'task.split')
  assert.ok(splitCommand)
  assert.equal(splitCommand.payload.taskId, 'task_2')
  assert.equal(splitCommand.payload.version, 1)
  assert.deepEqual(splitCommand.payload.subtasks.map(item => item.title), ['子任务 A', '子任务 B'])
  await click('资料')
  assert.match(document.body.textContent, /资料中心/)
  assert.match(document.body.textContent, /发布资料/)
  assert.match(document.body.textContent, /共享资料/)
  assert.match(document.body.textContent, /修订历史/)
  assert.match(document.body.textContent, /接口资料/)
  await click('发布资料')
  assert.match(document.body.textContent, /发布共享文本/)
  assert.match(document.body.textContent, /上传文件/)
  const docForm = document.querySelector('form.sm-form')
  const docTitle = docForm.querySelector('input[name="title"]')
  const docText = docForm.querySelector('textarea[name="text"]')
  docTitle.value = 'UI 资料'
  docTitle.dispatchEvent(new window.Event('input', { bubbles: true }))
  docText.value = 'UI 资料正文'
  docText.dispatchEvent(new window.Event('input', { bubbles: true }))
  await act(async () => {
    docForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(50)
  })
  const docCommand = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'doc.publishText')
  assert.ok(docCommand)
  assert.equal(docCommand.payload.title, 'UI 资料')
  assert.equal(docCommand.payload.text, 'UI 资料正文')
  await click('关系')
  assert.match(document.body.textContent, /关系中心/)
  assert.match(document.body.textContent, /席位目录/)
  assert.match(document.body.textContent, /席位关系图/)
  assert.match(document.body.textContent, /选中席位/)
  assert.match(document.body.textContent, /尚未指定主控|主控/)
  const graphNodes = [...document.querySelectorAll('.sm-graph .node')]
  assert.ok(graphNodes.length > 0)
  const researchTile = [...document.querySelectorAll('.sm-relation-seat')].find(tile => tile.textContent.includes('研究席位'))
  assert.ok(researchTile)
  await act(async () => {
    researchTile.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(30)
  })
  assert.match(document.querySelector('.sm-relation-inspector')?.textContent ?? '', /研究席位/)
  assert.match(document.querySelector('.sm-relation-inspector')?.textContent ?? '', /你负责接口研究与核对/)
  for (const node of graphNodes) {
    const circle = node.querySelector('circle')
    for (const label of node.querySelectorAll('text')) {
      assert.equal(label.getAttribute('x'), circle.getAttribute('cx'))
    }
  }
  await click('新建团体')
  assert.match(document.body.textContent, /新建项目团体/)
  const groupModal = document.querySelector('.sm-modal')
  assert.ok(groupModal)
  const groupForm = groupModal.querySelector('form')
  const groupNameInput = groupForm.querySelector('input[name="name"]')
  const groupPathInput = groupForm.querySelector('input[name="projectPath"]')
  await act(async () => {
    const setInputValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setInputValue.call(groupNameInput, 'UI 新团体')
    groupNameInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    setInputValue.call(groupPathInput, '/tmp/ui-project')
    groupPathInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick(20)
  })
  await act(async () => {
    groupForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(40)
  })
  const groupCreateCommand = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'group.create')
  assert.ok(groupCreateCommand)
  assert.equal(groupCreateCommand.payload.name, 'UI 新团体')
  assert.equal(groupCreateCommand.payload.projectPath, '/tmp/ui-project')
  assert.deepEqual(groupCreateCommand.payload.seatLabels, ['主控', '前端', '后端', '审查'])
  await act(async () => root.unmount())
  window.close()
})

test('the configuration page loads current limits and submits a validated update', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://matrix.test/', runScripts: 'dangerously', pretendToBeVisual: true })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  window.fetch = async (url, init) => {
    requests.push({ url: String(url), init })
    if (String(url).includes('/bootstrap')) return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: structuredClone(fixture) }) }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  class MockWebSocket {
    constructor(url) { this.url = url; MockWebSocket.last = this; setTimeout(() => this.onopen?.(), 0) }
    send() {}
    close() { this.closed = true; this.onclose?.() }
  }
  window.WebSocket = MockWebSocket
  window.confirm = () => true

  let loaded
  window.__ModuleLoader__ = { load(entry) { loaded = entry } }
  window.eval(await readFile(new URL('../client.js', import.meta.url), 'utf8'))
  assert.ok(loaded)
  const plugin = loaded.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected runtime require: ${name}`)
  })
  let mainComponent
  const ctx = {
    slots: {
      inject(_key, callback) { return callback() },
      register(options, component) { if (options.name === 'main') mainComponent = component; return () => {} },
    },
    layout: {},
    uiWorkspace: {},
  }
  plugin.apply(ctx)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => { root.render(React.createElement(mainComponent)); await tick(50) })
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(40) })
  }
  await click('配置')
  assert.match(document.body.textContent, /当前团体配置/)
  assert.match(document.body.textContent, /自动调度/)
  assert.match(document.body.textContent, /空闲成员自动领取/)
  assert.match(document.body.textContent, /任务超时告警/)
  const concurrent = document.querySelector('input[name="maxAutoConcurrent"]')
  assert.ok(concurrent)
  assert.equal(concurrent.value, '2')
  const autoClaim = document.querySelector('input[name="autoClaimEnabled"]')
  assert.ok(autoClaim)
  assert.equal(autoClaim.checked, true)
  await act(async () => {
    document.querySelector('input[name="autoClaimEnabled"]').click()
    await tick(30)
  })
  assert.equal(document.querySelector('input[name="autoClaimEnabled"]').checked, false)
  await act(async () => {
    document.querySelector('form.sm-config-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(80)
  })
  const command = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'limits.update')
  assert.ok(command)
  assert.equal(command.payload.maxAutoConcurrent, 2)
  assert.equal(command.payload.autoClaimEnabled, false)
  assert.equal(command.payload.autoWindowMs, 600000)
  assert.equal(command.payload.queuedMs, 300000)
  assert.match(document.body.textContent, /配置已保存/)
  await click('恢复默认')
  assert.match(document.body.textContent, /恢复当前团体默认配置/)
  await act(async () => root.unmount())
  window.close()
})

async function mountMatrixPage(snapshot, { bootstrapDelayMs = 0, settleMs = 60, messageDetails = {} } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://matrix.test/', runScripts: 'dangerously', pretendToBeVisual: true })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  const stats = { bootstrapRequests: 0, inFlight: 0, maxInFlight: 0 }
  window.fetch = async (url, init) => {
    requests.push({ url: String(url), init })
    if (String(url).includes('/bootstrap')) {
      stats.bootstrapRequests += 1
      stats.inFlight += 1
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight)
      try {
        if (bootstrapDelayMs) await tick(bootstrapDelayMs)
        return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: structuredClone(snapshot) }) }
      } finally {
        stats.inFlight -= 1
      }
    }
    if (String(url).includes('/messages/')) {
      const id = decodeURIComponent(String(url).split('/messages/')[1].split(/[?/#]/)[0])
      if (messageDetails[id]) return { ok: true, status: 200, json: async () => ({ ok: true, message: structuredClone(messageDetails[id]) }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  const sockets = []
  class MockWebSocket {
    constructor(url) { this.url = url; MockWebSocket.last = this; sockets.push(this); setTimeout(() => this.onopen?.(), 0) }
    send() {}
    close() { this.closed = true; this.onclose?.() }
  }
  window.WebSocket = MockWebSocket
  window.confirm = () => true
  let loaded
  window.__ModuleLoader__ = { load(entry) { loaded = entry } }
  window.eval(await readFile(new URL('../client.js', import.meta.url), 'utf8'))
  assert.ok(loaded)
  const plugin = loaded.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected runtime require: ${name}`)
  })
  let mainComponent
  const ctx = {
    slots: {
      inject(_key, callback) { return callback() },
      register(options, component) { if (options.name === 'main') mainComponent = component; return () => {} },
    },
    layout: {},
    uiWorkspace: {},
  }
  plugin.apply(ctx)
  assert.ok(mainComponent)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => { root.render(React.createElement(mainComponent)); await tick(settleMs) })
  return { window, requests, root, stats, sockets }
}

function queuedSnapshot(controlMode) {
  const snapshot = structuredClone(fixture)
  snapshot.matrix.controlMode = controlMode
  snapshot.messages.push(
    {
      id: 'msg_q1', deliveryId: 'del_q1', chainId: 'chain_1', hop: 1, origin: 'agent',
      originSeatId: 'seat_member', targetSeatId: 'seat_primary', targetSessionId: 'session-primary',
      targetBindingId: 'bind_primary', targetBindingEpoch: 1,
      text: 'C01 v10 仍不通过，暂不 accept。\n第 2 行\n第 3 行\n第 4 行\n第 5 行',
      status: 'queued', createdAt: '2026-12-17T01:02:00.000Z', queuedAt: '2026-12-17T01:02:01.000Z',
      requiresManualRelease: true, frozenAt: '2026-12-17T01:02:02.000Z', freezeReason: 'manual_control',
    },
    {
      id: 'msg_q2', deliveryId: 'del_q2', chainId: 'chain_1', hop: 1, origin: 'agent',
      originSeatId: 'seat_member', targetSeatId: 'seat_primary', targetSessionId: 'session-primary',
      targetBindingId: 'bind_primary', targetBindingEpoch: 1,
      text: '第二条排队消息，等待队首。',
      status: 'queued', createdAt: '2026-12-17T01:02:10.000Z', queuedAt: '2026-12-17T01:02:11.000Z',
      requiresManualRelease: true, frozenAt: '2026-12-17T01:02:12.000Z', freezeReason: 'manual_control',
    },
    {
      id: 'msg_q3', deliveryId: 'del_q3', chainId: 'chain_1', hop: 1, origin: 'agent',
      originSeatId: 'seat_member', targetSeatId: 'seat_primary', targetSessionId: 'session-primary',
      targetBindingId: 'bind_primary', targetBindingEpoch: 1,
      text: '第三条在自动模式下等待目标空闲。',
      status: 'queued', createdAt: '2026-12-17T01:02:20.000Z', queuedAt: '2026-12-17T01:02:21.000Z',
    },
  )
  return snapshot
}

test('monitor auto-wait queue groups frozen messages by target and expands long text', async () => {
  const snapshot = queuedSnapshot('manual')
  const { window, root } = await mountMatrixPage(snapshot)
  const panel = document.querySelector('.sm-queue-panel')
  assert.ok(panel)
  assert.equal(document.querySelectorAll('.sm-queue-group').length, 1)
  assert.equal(document.querySelectorAll('.sm-queue-item').length, 3)
  assert.match(panel.textContent, /自动等待队列/)
  assert.match(panel.textContent, /共 3 条/)
  assert.match(panel.textContent, /已冻结 2/)
  assert.match(panel.textContent, /等待空闲 1/)
  assert.match(panel.textContent, /人工控制/)
  assert.match(panel.textContent, /已冻结 · 人工控制/)
  assert.deepEqual([...panel.querySelectorAll('.sm-queue-order')].map(node => node.textContent), ['#1', '#2', '#3'])
  assert.match(panel.textContent, /队首 · 需人工放行/)
  assert.match(panel.textContent, /排队中 · 等待队首/)
  assert.equal([...panel.querySelectorAll('button')].some(button => button.textContent.trim() === '人工放行'), false)

  const toggle = [...panel.querySelectorAll('button')].find(button => button.textContent.trim() === '展开全文')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  const textNode = document.querySelector('#sm-queue-text-msg_q1')
  assert.ok(textNode)
  assert.equal(textNode.classList.contains('expanded'), false)
  await act(async () => { toggle.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(20) })
  const expandedText = document.querySelector('#sm-queue-text-msg_q1')
  assert.equal(expandedText.classList.contains('expanded'), true)
  const collapse = [...document.querySelectorAll('.sm-queue-panel button')].find(button => button.textContent.trim() === '收起')
  assert.ok(collapse)
  assert.equal(collapse.getAttribute('aria-expanded'), 'true')

  await act(async () => root.unmount())
  window.close()
})

test('monitor auto-wait queue only offers per-item release for the frozen queue head in automatic mode', async () => {
  const snapshot = queuedSnapshot('auto')
  const { window, requests, root } = await mountMatrixPage(snapshot)
  const panel = document.querySelector('.sm-queue-panel')
  assert.ok(panel)
  assert.match(panel.textContent, /自动协调/)
  const releaseButtons = [...panel.querySelectorAll('button')].filter(button => button.textContent.trim() === '人工放行')
  assert.equal(releaseButtons.length, 1)
  assert.ok(releaseButtons[0].closest('.sm-queue-item')?.querySelector('#sm-queue-text-msg_q1'))
  assert.equal(panel.querySelector('#sm-queue-text-msg_q3')?.textContent, '第三条在自动模式下等待目标空闲。')

  await act(async () => {
    releaseButtons[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(80)
  })
  const releaseCommand = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'queue.release')
  assert.ok(releaseCommand)
  assert.equal(releaseCommand.payload.messageId, 'msg_q1')
  assert.equal(releaseCommand.expected.controlEpoch, snapshot.matrix.controlEpoch)

  await act(async () => root.unmount())
  window.close()
})

test('monitor refresh serializes bursts and fetches pane snapshots only for split or focus', async () => {
  const snapshot = structuredClone(fixture)
  const { window, requests, root, stats, sockets } = await mountMatrixPage(snapshot, { bootstrapDelayMs: 200, settleMs: 30 })
  assert.equal(stats.maxInFlight, 1)
  assert.ok(requests.filter(request => request.url.includes('/bootstrap')).every(request => request.url.includes('panes=0')))
  await act(async () => { await tick(500) })
  assert.equal(stats.maxInFlight, 1, 'mount-time refreshes must not overlap')

  const socket = sockets[0]
  assert.ok(socket)
  const before = stats.bootstrapRequests
  const refreshButton = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '刷新')
  assert.ok(refreshButton)
  await act(async () => {
    refreshButton.click()
    await tick(30)
    for (let index = 0; index < 3; index += 1) {
      socket.onmessage({ data: JSON.stringify({ type: 'changed', groupId: snapshot.groupId, revision: 10 + index }) })
    }
    await tick(120)
    for (let index = 0; index < 2; index += 1) {
      socket.onmessage({ data: JSON.stringify({ type: 'changed', groupId: snapshot.groupId, revision: 20 + index }) })
    }
    await tick(900)
  })
  assert.equal(stats.maxInFlight, 1, 'refresh bursts must never overlap')
  assert.ok(stats.bootstrapRequests - before <= 3, `expected coalesced refresh requests, saw ${stats.bootstrapRequests - before}`)

  const splitButton = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '实时分屏')
  assert.ok(splitButton)
  const beforeSplit = stats.bootstrapRequests
  await act(async () => {
    splitButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(500)
  })
  const splitRequests = requests
    .filter(request => request.url.includes('/bootstrap'))
    .slice(-(stats.bootstrapRequests - beforeSplit))
  assert.ok(splitRequests.length >= 1)
  assert.ok(splitRequests.some(request => !request.url.includes('panes=0')), 'split view should request pane snapshots')
  await act(async () => root.unmount())
  window.close()
})

test('compact messages load the complete evidence chain only for the selected event', async () => {
  const snapshot = structuredClone(fixture)
  const target = snapshot.messages.find(message => message.id === 'msg_3')
  target.evidenceTotal = 5
  target.evidence = target.evidence.slice(0, 2)
  const full = structuredClone(fixture.messages.find(message => message.id === 'msg_3'))
  full.evidence = Array.from({ length: 5 }, (_, index) => ({
    kind: 'committed', at: `2026-12-17T01:00:0${index}.000Z`, turn: index + 1,
  }))
  const { window, requests, root } = await mountMatrixPage(snapshot, { messageDetails: { msg_3: full } })
  await act(async () => { await tick(80) })
  assert.ok(requests.some(request => request.url.includes('/messages/msg_3')))
  assert.equal(document.querySelectorAll('.sm-event-detail .sm-evidence-item').length, 5)
  assert.match(document.querySelector('.sm-event-detail')?.textContent ?? '', /轮次 5/)
  await act(async () => root.unmount())
  window.close()
})

test('task health, superseded terminal state and owner cleanup are visible and actionable', async () => {
  const snapshot = structuredClone(fixture)
  const stale = snapshot.tasks.find(task => task.id === 'task_1')
  stale.health = {
    stale: true,
    warnings: [
      { code: 'no_progress', ageMs: 13 * 60 * 60 * 1000, thresholdMs: 12 * 60 * 60 * 1000, since: '2026-12-16T12:00:00.000Z', message: 'no progress' },
      { code: 'possibly_covered', replacedBy: ['task_replacement'], message: 'possibly covered' },
    ],
    lastProgressAt: '2026-12-16T12:00:00.000Z',
    thresholdMs: 12 * 60 * 60 * 1000,
    possibleReplacedBy: [{ taskId: 'task_replacement', title: '研究：后续替代任务', status: 'done', acceptance: 'accepted' }],
  }
  snapshot.tasks.push(
    {
      id: 'task_replacement', title: '研究：后续替代任务', description: '已完成并覆盖旧任务。',
      status: 'done', acceptance: 'accepted', version: 2, dependencies: [],
      assignments: [{ id: 'assign_replacement', seatId: 'seat_member', messageId: 'msg_2', claimedBy: 'auto' }],
      artifactRefs: [], notes: [], createdAt: '2026-12-17T01:30:00.000Z', updatedAt: '2026-12-17T02:00:00.000Z',
    },
    {
      id: 'task_superseded', title: '研究：旧的 P1 已取代任务', description: '已经由后续任务覆盖。',
      status: 'superseded', acceptance: 'pending', version: 4, dependencies: [],
      assignments: [{ id: 'assign_superseded', seatId: 'seat_member', messageId: 'msg_2', claimedBy: 'auto' }],
      artifactRefs: [], notes: [], createdAt: '2026-12-16T11:00:00.000Z', updatedAt: '2026-12-18T03:00:00.000Z',
      supersededAt: '2026-12-18T03:00:00.000Z', supersededBy: 'owner', supersededReason: '已被后续任务覆盖',
      replacedBy: 'task_replacement', supersededFromStatus: 'open',
      health: { stale: false, warnings: [], lastProgressAt: '2026-12-18T03:00:00.000Z', thresholdMs: 12 * 60 * 60 * 1000, possibleReplacedBy: [] },
    },
  )
  snapshot.group.taskCount = snapshot.tasks.length
  const { window, requests, root } = await mountMatrixPage(snapshot)
  const click = async label => {
    const normalized = value => value.replace(/\s+/g, '')
    const button = [...document.querySelectorAll('button')].find(item => normalized(item.textContent.trim()) === normalized(label))
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(40) })
  }
  assert.match(document.body.textContent, /任务健康/)
  assert.match(document.body.textContent, /陈旧告警 1/)
  assert.match(document.body.textContent, /疑似已被后续任务覆盖：研究：后续替代任务/)
  await click('任务')
  assert.match(document.body.textContent, /陈旧任务告警/)
  assert.match(document.body.textContent, /被取代\s*1/)
  const supersededCard = [...document.querySelectorAll('.sm-task')].find(card => card.textContent.includes('研究：旧的 P1 已取代任务'))
  assert.ok(supersededCard)
  assert.match(supersededCard.textContent, /被取代：已被后续任务覆盖/)
  assert.match(supersededCard.textContent, /操作者：人工/)
  assert.match(supersededCard.textContent, /替代任务：研究：后续替代任务/)
  assert.ok(![...supersededCard.querySelectorAll('button')].some(button => button.textContent.trim() === '人工验收'))
  assert.doesNotMatch(supersededCard.textContent, /待验收/)
  await click('被取代 1')
  assert.ok([...document.querySelectorAll('.sm-task')].some(card => card.textContent.includes('研究：旧的 P1 已取代任务')))
  assert.ok(![...document.querySelectorAll('.sm-task')].some(card => card.textContent.includes('核对接口')))
  await click('全部 4')
  const staleButton = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '标记被取代')
  assert.ok(staleButton)
  await act(async () => {
    staleButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(30)
  })
  const modal = document.querySelector('.sm-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /标记被取代：核对接口/)
  const reason = modal.querySelector('textarea[name="reason"]')
  const replacement = modal.querySelector('select[name="replacedBy"]')
  assert.ok(reason)
  assert.ok(replacement)
  await act(async () => {
    const setTextarea = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setTextarea.call(reason, '任务已被后续任务和测试覆盖')
    reason.dispatchEvent(new window.Event('input', { bubbles: true }))
    replacement.value = 'task_replacement'
    replacement.dispatchEvent(new window.Event('change', { bubbles: true }))
    await tick(20)
  })
  await act(async () => {
    modal.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(60)
  })
  const command = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'task.supersede')
  assert.ok(command)
  assert.equal(command.payload.taskId, 'task_1')
  assert.equal(command.payload.reason, '任务已被后续任务和测试覆盖')
  assert.equal(command.payload.replacedBy, 'task_replacement')
  assert.equal(command.payload.version, 2)
  await act(async () => root.unmount())
  window.close()
})

test('the task board shows required role and member reports without a primary relay', async () => {
  const snapshot = structuredClone(fixture)
  const task = snapshot.tasks.find(item => item.id === 'task_1')
  task.requiredRole = '研究席位'
  task.reports = [{
    id: 'report_board_1', at: '2026-12-17T01:10:00.000Z', seatId: 'seat_member', seatLabel: '研究席位',
    actor: 'member', status: 'review', text: '接口表已核对，缺口清单已提交。', taskVersion: 3,
  }]
  task.latestReport = task.reports[0]
  task.reportCount = 1
  const { window, requests, root } = await mountMatrixPage(snapshot)
  const click = async label => {
    const normalized = value => value.replace(/\s+/g, '')
    const button = [...document.querySelectorAll('button')].find(item => normalized(item.textContent.trim()) === normalized(label))
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(40) })
  }
  await click('任务')
  const card = [...document.querySelectorAll('.sm-task')].find(item => item.textContent.includes('核对接口'))
  assert.ok(card)
  assert.match(card.textContent, /负责职务\s*研究席位/)
  assert.match(card.textContent, /成员汇报（1）/)
  assert.match(card.textContent, /接口表已核对，缺口清单已提交。/)
  const roleButton = [...card.querySelectorAll('button')].find(item => item.textContent.trim() === '设置职务')
  assert.ok(roleButton)
  await act(async () => { roleButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(30) })
  const modal = document.querySelector('.sm-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /设置负责职务/)
  assert.equal(modal.querySelector('input[name="requiredRole"]')?.value, '研究席位')
  await act(async () => root.unmount())
  window.close()
})

test('the relationship page can edit a bound seat persona without recreating a session', async () => {
  const snapshot = structuredClone(fixture)
  const { window, requests, root } = await mountMatrixPage(snapshot)
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(40) })
  }
  await click('关系')
  assert.match(document.body.textContent, /关系中心/)
  await click('编辑人设')
  const modal = document.querySelector('.sm-modal')
  assert.ok(modal)
  assert.match(modal.textContent, /编辑人设：/)
  const textarea = modal.querySelector('textarea[name="persona"]')
  assert.ok(textarea)
  await act(async () => {
    const setTextarea = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setTextarea.call(textarea, '新的绑定席位人设，用于回归验证。')
    textarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick(20)
  })
  await act(async () => {
    modal.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(60)
  })
  const command = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'seat.persona')
  assert.ok(command)
  assert.equal(command.payload.persona, '新的绑定席位人设，用于回归验证。')
  assert.equal(command.payload.seatId, 'seat_primary')
  await act(async () => root.unmount())
  window.close()
})

test('the task artifact modal can reference a workspace file for server-side SHA-256', async () => {
  const snapshot = structuredClone(fixture)
  const { window, requests, root } = await mountMatrixPage(snapshot)
  const click = async label => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.ok(button, `button ${label} should exist`)
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(40) })
  }
  await click('任务')
  const taskCard = [...document.querySelectorAll('.sm-task')].find(card => card.textContent.includes('核对接口'))
  assert.ok(taskCard)
  const addButton = [...taskCard.querySelectorAll('button')].find(button => button.textContent.trim() === '添加成果')
  assert.ok(addButton)
  await act(async () => {
    addButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(30)
  })
  const modal = document.querySelector('.sm-modal')
  assert.ok(modal)
  const fileInput = modal.querySelector('input[name="filePath"]')
  assert.ok(fileInput)
  await act(async () => {
    const setInput = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setInput.call(fileInput, 'phase1/docs/report.md')
    fileInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    await tick(20)
  })
  await act(async () => {
    modal.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
    await tick(60)
  })
  const command = requests
    .filter(request => request.url.endsWith('/commands'))
    .map(request => JSON.parse(request.init.body))
    .find(body => body.command === 'task.addArtifact')
  assert.ok(command)
  assert.deepEqual(command.payload.artifactRefs, [{ kind: 'file', path: 'phase1/docs/report.md' }])
  await act(async () => root.unmount())
  window.close()
})
