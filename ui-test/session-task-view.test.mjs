import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

function tick(ms = 25) { return new Promise(resolve => setTimeout(resolve, ms)) }

function visibleText(container) {
  const copy = container.cloneNode(true)
  for (const style of copy.querySelectorAll('style')) style.remove()
  return copy.textContent
}

function makeTask(overrides = {}) {
  const at = '2026-12-22T02:00:00.000Z'
  return {
    taskId: 'task_default',
    title: '默认任务',
    status: 'open',
    acceptance: 'pending',
    version: 1,
    parentTaskId: null,
    dependencies: [],
    assignees: [],
    assigneeSeatIds: [],
    activeAssignments: [],
    activeAssignment: false,
    activeWork: false,
    terminal: false,
    pendingAcceptance: false,
    unassigned: true,
    health: { stale: false, warnings: [], lastProgressAt: at, thresholdMs: 43200000, possibleReplacedBy: [] },
    createdAt: at,
    updatedAt: at,
    subtaskProgress: null,
    requiredRole: null,
    latestReport: null,
    reportCount: 0,
    ...overrides,
  }
}

function summary(overrides = {}) {
  return {
    scope: 'group',
    total: 3,
    byStatus: { open: 1, in_progress: 1, blocked: 0, review: 1, done: 0, cancelled: 0, superseded: 0 },
    terminal: 0,
    unfinished: 3,
    activeWork: 1,
    activeAssignment: 1,
    pendingAcceptance: 1,
    unassigned: 1,
    stale: 0,
    possibleCovered: 0,
    superseded: 0,
    activeWorkSeatIds: ['seat_member'],
    ...overrides,
  }
}

function baseView(overrides = {}) {
  return {
    protocolVersion: 1,
    sessionId: 'session-member',
    state: 'ready',
    workspace: { id: 'ws-admin', title: 'Admin-OS', path: '/home/llama/admin-os' },
    group: {
      id: 'group_admin', name: 'Admin-OS 项目组', projectPath: '/home/llama/admin-os',
      archivedAt: null, revision: 12, controlMode: 'auto', taskCount: 3,
    },
    matrix: {
      id: 'matrix_admin', name: 'Admin-OS 项目组', revision: 12, controlEpoch: 2, controlMode: 'auto',
      primarySeatId: 'seat_primary', reviewerSeatId: 'seat_review', effectiveReviewerSeatId: 'seat_review',
    },
    seats: [
      { id: 'seat_primary', label: '主控', held: false, primary: true, reviewer: false, bound: true },
      { id: 'seat_member', label: '后端', held: false, primary: false, reviewer: false, bound: true },
      { id: 'seat_review', label: '审查', held: false, primary: false, reviewer: true, bound: true },
    ],
    viewer: { role: 'member', seatId: 'seat_member', seatLabel: '后端', held: false, bindingId: 'bind_member' },
    board: {
      scope: 'group',
      summary: summary(),
      staleTaskIds: [],
      activeWorkTaskIds: ['task_progress'],
      pendingAcceptanceTaskIds: ['task_review'],
      possibleCoveredTaskIds: [],
    },
    tasks: [
      makeTask({
        taskId: 'task_progress', title: '修复登录重试', status: 'in_progress',
        assignees: [{ seatId: 'seat_member', label: '后端' }], assigneeSeatIds: ['seat_member'],
        activeAssignments: [{ assignmentId: 'assign_1', seatId: 'seat_member', seatLabel: '后端' }],
        activeAssignment: true, activeWork: true, unassigned: false,
      }),
      makeTask({ taskId: 'task_review', title: '复核接口文档', status: 'review', pendingAcceptance: true, unassigned: false }),
      makeTask({ taskId: 'task_open', title: '整理发布说明', status: 'open' }),
    ],
    ...overrides,
  }
}

async function mountTaskView(viewFixture, options = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://matrix.test/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const requests = []
  window.fetch = async (url, init) => {
    requests.push({ url: String(url), init })
    if (String(url).includes('/session-tasks?sessionId=')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, view: structuredClone(viewFixture) }) }
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, error: { code: 'not_found', message: 'not found' } }) }
  }
  class MockWebSocket {
    constructor(url) {
      this.url = url
      this.sent = []
      MockWebSocket.last = this
      setTimeout(() => this.onopen?.(), 0)
    }
    send(message) { this.sent.push(message) }
    close() { this.onclose?.() }
  }
  window.WebSocket = MockWebSocket

  let loaded
  window.__ModuleLoader__ = { load(entry) { loaded = entry } }
  window.eval(await readFile(new URL('../client.js', import.meta.url), 'utf8'))
  assert.ok(loaded)
  const plugin = loaded.factory(name => {
    if (name === 'react') return React
    throw new Error(`unexpected runtime require: ${name}`)
  })
  let viewComponent
  let selectedPanel
  const ctx = {
    slots: {
      inject(_key, callback) { return callback() },
      register(options, component) {
        if (options.name === 'conversation.view') viewComponent = component
        return () => {}
      },
    },
    layout: { selectPanel(panel) { selectedPanel = panel } },
    uiWorkspace: {},
  }
  plugin.apply(ctx)
  assert.ok(viewComponent, 'the conversation view must be registered')
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const sessionId = options.sessionId ?? viewFixture.sessionId
  await act(async () => {
    root.render(React.createElement(viewComponent, { sessionId }))
    await tick(60)
  })
  return {
    window, root, container, requests, ctx, viewComponent,
    get selectedPanel() { return selectedPanel },
  }
}

async function clickButton(window, label) {
  const button = [...window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  assert.ok(button, `button ${label} should exist`)
  await act(async () => {
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(50)
  })
}

async function clickElement(window, element) {
  assert.ok(element, 'element should exist')
  await act(async () => {
    element.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick(50)
  })
}

test('the task entry shows the current session role, progress and four-stage flow', async () => {
  const mounted = await mountTaskView(baseView())
  const text = visibleText(mounted.container)
  assert.match(text, /Admin-OS 项目组/)
  assert.match(text, /工作区/)
  assert.match(text, /自动调度/)
  assert.match(text, /仅当前工作区/)
  assert.match(text, /当前会话负责/)
  assert.match(text, /负责 1 项未完成任务/)
  assert.match(text, /下一步：等待当前会话提交任务报告/)
  assert.match(text, /本组进度/)
  assert.match(text, /0\/ 3 已完成/)
  assert.match(text, /任务流程/)
  for (const stage of ['待处理', '进行中', '待复核', '完成']) assert.match(text, new RegExp(stage))
  const current = mounted.container.querySelector('.stv-card.current')
  assert.ok(current, 'the current session task card should be highlighted')
  assert.match(current.textContent, /修复登录重试/)
  assert.match(current.textContent, /当前会话/)
  assert.match(mounted.container.querySelector('.stv-role')?.textContent ?? '', /后端/)
  assert.ok(mounted.requests.some(request => request.url.includes('/session-tasks?sessionId=session-member')))
  assert.equal(mounted.requests.some(request => request.url.includes('/bootstrap')), false)
  assert.equal(mounted.container.querySelectorAll('.stv-stage').length, 4)
  assert.equal(mounted.container.querySelectorAll('.stv-progress-seg').length, 3)
  assert.equal(mounted.container.querySelectorAll('.stv-overview .stv-panel').length, 2)
  assert.ok(mounted.container.querySelector('.stv-context'))
  assert.ok(mounted.container.querySelector('.stv-stage.done'))
  assert.ok(mounted.container.querySelector('.stv-progress-track[role="progressbar"]'))
  const openCard = mounted.container.querySelector('.stv-stage.open .stv-card')
  assert.ok(openCard)
  assert.equal([...openCard.querySelectorAll('.stv-pill')].some(pill => pill.textContent.trim() === '待处理'), false, 'stage cards should not repeat the lane status')

  const taskFetches = () => mounted.requests.filter(request => request.url.includes('/session-tasks')).length
  const beforeChange = taskFetches()
  await act(async () => {
    mounted.window.WebSocket.last.onmessage({ data: JSON.stringify({ type: 'changed', groupId: 'another-group' }) })
    await tick(150)
  })
  assert.equal(taskFetches(), beforeChange, 'another group change must not refresh the view')
  await act(async () => {
    mounted.window.WebSocket.last.onmessage({ data: JSON.stringify({ type: 'changed', groupId: 'group_admin' }) })
    await tick(250)
  })
  assert.ok(taskFetches() > beforeChange, 'the current group change should refresh the view')

  await clickButton(mounted.window, '打开完整 Session Matrix')
  assert.equal(mounted.selectedPanel, 'session-matrix')
  const marker = JSON.parse(mounted.window.sessionStorage.getItem('session-matrix-navigation'))
  assert.equal(marker.tab, 'tasks')
  assert.equal(marker.groupId, 'group_admin')

  await clickButton(mounted.window, '刷新')
  assert.ok(taskFetches() >= beforeChange + 2)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry still shows the group board when the current session is unbound', async () => {
  const view = baseView({
    viewer: { role: 'unbound', seatId: null, seatLabel: null, held: false, bindingId: null },
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /当前会话未绑定/)
  assert.match(text, /下方仍显示当前工作区团体的任务/)
  assert.match(text, /修复登录重试/)
  assert.equal(mounted.container.querySelectorAll('.stv-card.current').length, 0)
  await clickButton(mounted.window, '打开关系页')
  const marker = JSON.parse(mounted.window.sessionStorage.getItem('session-matrix-navigation'))
  assert.equal(marker.tab, 'graph')
  assert.equal(marker.groupId, 'group_admin')
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry gives the reviewer the pending review queue', async () => {
  const view = baseView({
    viewer: { role: 'reviewer', seatId: 'seat_review', seatLabel: '审查', held: false, bindingId: 'bind_review' },
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /负责复核 1 项待复核任务/)
  assert.match(text, /复核接口文档/)
  assert.match(text, /下一步：等待当前会话复核/)
  const current = [...mounted.container.querySelectorAll('.stv-card.current')]
  assert.equal(current.length, 1)
  assert.match(current[0].textContent, /复核接口文档/)
  assert.match(current[0].textContent, /待验收/)
  assert.ok(mounted.container.querySelector('.stv-stage.review .stv-card.current'), 'the current reviewer task should stay in the review lane')
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry shows the required role, matching claimable work and the member report', async () => {
  const report = {
    id: 'report_1', at: '2026-12-22T03:00:00.000Z', seatId: 'seat_member', seatLabel: '后端',
    actor: 'member', status: 'review', text: '接口重试已修复，补上了回归测试。', taskVersion: 3,
  }
  const view = baseView({
    tasks: [
      makeTask({
        taskId: 'task_report', title: '修复接口重试', status: 'review', requiredRole: '后端',
        assignees: [{ seatId: 'seat_member', label: '后端' }], assigneeSeatIds: ['seat_member'],
        activeAssignments: [{ assignmentId: 'assign_report', seatId: 'seat_member', seatLabel: '后端' }],
        activeAssignment: true, activeWork: false, unassigned: false, pendingAcceptance: true,
        latestReport: report, reportCount: 1,
      }),
      makeTask({
        taskId: 'task_role_open', title: '后端接口优化', status: 'open', requiredRole: '后端',
        unassigned: true,
      }),
      makeTask({
        taskId: 'task_other_role', title: '前端组件优化', status: 'open', requiredRole: '前端',
        unassigned: true,
      }),
    ],
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /负责职务\s*后端/)
  assert.match(text, /最新成员汇报 · 后端/)
  assert.match(text, /接口重试已修复，补上了回归测试。/)
  assert.match(text, /职务匹配、可领取 1 项：后端接口优化/)
  const reportCard = [...mounted.container.querySelectorAll('.stv-card')].find(card => card.textContent.includes('修复接口重试'))
  assert.ok(reportCard)
  assert.match(reportCard.textContent, /最新成员汇报/)
  const openCard = [...mounted.container.querySelectorAll('.stv-card')].find(card => card.textContent.includes('后端接口优化'))
  assert.match(openCard.textContent, /下一步：职务匹配，等待当前会话领取/)
  const otherRoleCard = [...mounted.container.querySelectorAll('.stv-card')].find(card => card.textContent.includes('前端组件优化'))
  assert.doesNotMatch(otherRoleCard.textContent, /职务匹配，等待当前会话领取/)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry explains a missing group and creates it with the workspace path prefilled', async () => {
  const view = baseView({
    state: 'no_group',
    group: null,
    matrix: null,
    seats: [],
    viewer: null,
    board: null,
    tasks: [],
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /当前工作区还没有 Session Matrix 团体/)
  assert.match(text, /其他工作区的团体不会混入/)
  assert.equal(mounted.container.querySelectorAll('.stv-flow').length, 0)
  await clickButton(mounted.window, '创建团体')
  assert.equal(mounted.selectedPanel, 'session-matrix')
  const marker = JSON.parse(mounted.window.sessionStorage.getItem('session-matrix-navigation'))
  assert.equal(marker.openGroupCreate, true)
  assert.equal(marker.projectPath, '/home/llama/admin-os')
  assert.equal(mounted.requests.some(request => request.url.includes('/commands')), false)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry distinguishes a group with no tasks from a missing group', async () => {
  const view = baseView({
    group: { ...baseView().group, taskCount: 0 },
    board: { ...baseView().board, summary: summary({ total: 0, byStatus: { open: 0, in_progress: 0, blocked: 0, review: 0, done: 0, cancelled: 0, superseded: 0 }, unfinished: 0, activeWork: 0, activeAssignment: 0, pendingAcceptance: 0, unassigned: 0 }) },
    tasks: [],
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /当前工作区还没有任务/)
  assert.match(text, /团体「Admin-OS 项目组」已创建，但还没有任务/)
  assert.equal(mounted.container.querySelector('.stv-role'), null)
  assert.equal(
    [...mounted.container.querySelectorAll('.stv-section-title')].some(title => title.textContent.trim() === '当前会话负责'),
    false,
  )
  assert.equal(mounted.container.querySelectorAll('.stv-flow').length, 0)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the task entry explains that a session is not in a workspace', async () => {
  const view = baseView({
    state: 'no_workspace',
    workspace: null,
    group: null,
    matrix: null,
    seats: [],
    viewer: null,
    board: null,
    tasks: [],
  })
  const mounted = await mountTaskView(view)
  const text = visibleText(mounted.container)
  assert.match(text, /当前会话尚未加入工作区/)
  assert.match(text, /DSH 工作区/)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('the completed band starts collapsed and expands into a full task grid', async () => {
  const base = baseView()
  const doneTask = makeTask({
    taskId: 'task_done', title: '已完成任务：入口验收', status: 'done', acceptance: 'accepted',
    terminal: true, unassigned: false,
  })
  const view = baseView({
    tasks: [...base.tasks, doneTask],
    board: {
      ...base.board,
      summary: summary({
        total: 4,
        terminal: 1,
        byStatus: { open: 1, in_progress: 1, blocked: 0, review: 1, done: 1, cancelled: 0, superseded: 0 },
      }),
    },
  })
  const mounted = await mountTaskView(view)
  const toggle = mounted.container.querySelector('.stv-stage.done .stv-stage-toggle')
  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(mounted.container.querySelector('.stv-done-grid'), null)
  await clickElement(mounted.window, toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const grid = mounted.container.querySelector('.stv-stage.done .stv-done-grid')
  assert.ok(grid)
  assert.match(grid.textContent, /已完成任务：入口验收/)
  assert.match(grid.textContent, /已验收/)
  await clickElement(mounted.window, toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(mounted.container.querySelector('.stv-done-grid'), null)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})

test('cancelled and superseded tasks are kept in a separate expandable fold', async () => {
  const base = baseView()
  const cancelled = makeTask({
    taskId: 'task_cancelled', title: '已取消任务：入口验收', status: 'cancelled',
    terminal: true, unassigned: false,
  })
  const superseded = makeTask({
    taskId: 'task_superseded', title: '已被取代任务：入口验收', status: 'superseded',
    terminal: true, unassigned: false,
  })
  const view = baseView({
    tasks: [...base.tasks, cancelled, superseded],
    board: {
      ...base.board,
      summary: summary({
        total: 5,
        terminal: 2,
        byStatus: { open: 1, in_progress: 1, blocked: 0, review: 1, done: 0, cancelled: 1, superseded: 1 },
      }),
    },
  })
  const mounted = await mountTaskView(view)
  const fold = mounted.container.querySelector('.stv-terminal')
  assert.ok(fold)
  const toggle = fold.querySelector('.stv-fold-head')
  assert.equal(toggle.getAttribute('aria-expanded'), 'false')
  assert.match(fold.textContent, /已取消 \/ 已被取代/)
  await clickElement(mounted.window, toggle)
  assert.equal(toggle.getAttribute('aria-expanded'), 'true')
  const grid = mounted.container.querySelector('.stv-terminal-grid')
  assert.ok(grid)
  assert.match(grid.textContent, /已取消任务：入口验收/)
  assert.match(grid.textContent, /已被取代任务：入口验收/)
  assert.match(grid.textContent, /已取消/)
  assert.match(grid.textContent, /已被取代/)
  await act(async () => mounted.root.unmount())
  mounted.window.close()
})
