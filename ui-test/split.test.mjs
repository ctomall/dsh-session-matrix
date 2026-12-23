import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

function tick(ms = 20) { return new Promise(resolve => setTimeout(resolve, ms)) }

const fixture = {
  protocolVersion: 1,
  matrix: { id: 'matrix_split', name: 'Split Matrix', revision: 4, controlEpoch: 1, controlMode: 'manual', primarySeatId: 'seat_primary', reviewerSeatId: null, effectiveReviewerSeatId: null, createdAt: '2026-12-18T00:00:00.000Z' },
  limits: { maxHop: 6, maxAutoMessages: 24, maxAutoTurns: 12, autoWindowMs: 600000, maxAutoWakesPerWindow: 12, maxAutoConcurrent: 2, maxAutoPendingPerTarget: 1, repeatedEdgeLimit: 3 },
  seats: [
    { id: 'seat_primary', label: '主控', held: false, bindingEpoch: 1, activeBindingId: 'bind_primary', binding: { id: 'bind_primary', seatId: 'seat_primary', sessionId: 'session-primary', bindingEpoch: 1, createdAt: '2026-12-18T00:00:00.000Z', endedAt: null } },
    { id: 'seat_member', label: '前端', held: false, bindingEpoch: 1, activeBindingId: 'bind_member', binding: { id: 'bind_member', seatId: 'seat_member', sessionId: 'session-member', bindingEpoch: 1, createdAt: '2026-12-18T00:00:00.000Z', endedAt: null } },
  ],
  bindings: [],
  messages: [],
  chains: [],
  tasks: [
    { id: 'task_parent', title: '父任务：发布准备', description: '拆成两个子任务。', status: 'in_progress', acceptance: 'pending', version: 3, dependencies: [], assignments: [], artifactRefs: [], notes: [], alerts: [], acceptanceHistory: [], stage: null, splitAt: '2026-12-18T01:00:00.000Z', splitBy: 'owner', createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T01:00:00.000Z' },
    { id: 'task_child1', title: '子任务一：接口检查', description: '', status: 'review', acceptance: 'pending', version: 2, dependencies: [], parentTaskId: 'task_parent', subtaskOrder: 1, assignments: [{ id: 'assign_child1', seatId: 'seat_member', messageId: 'msg_child1', createdAt: '2026-12-18T01:00:00.000Z' }], artifactRefs: [], notes: [], alerts: [], acceptanceHistory: [], stage: null, createdAt: '2026-12-18T01:00:01.000Z', updatedAt: '2026-12-18T01:01:00.000Z' },
    { id: 'task_child2', title: '子任务二：回归验证', description: '', status: 'done', acceptance: 'accepted', acceptedBy: 'reviewer', version: 4, dependencies: [], parentTaskId: 'task_parent', subtaskOrder: 2, assignments: [], artifactRefs: [], notes: [], alerts: [], acceptanceHistory: [], stage: null, createdAt: '2026-12-18T01:00:02.000Z', updatedAt: '2026-12-18T01:02:00.000Z' },
    { id: 'task_leaf', title: '待拆分任务', description: '', status: 'open', acceptance: 'pending', version: 1, dependencies: [], assignments: [], artifactRefs: [], notes: [], alerts: [], acceptanceHistory: [], stage: null, createdAt: '2026-12-18T01:00:03.000Z', updatedAt: '2026-12-18T01:00:03.000Z' },
    { id: 'task_alert_accepted', title: '已验收但带旧告警', description: '', status: 'done', acceptance: 'accepted', acceptedBy: 'reviewer', version: 2, dependencies: [], assignments: [], artifactRefs: [], notes: [], alerts: [{ key: 'old:executing', kind: 'executing', at: '2026-12-18T12:09:17.963Z', assignmentId: 'old' }], acceptanceHistory: [], stage: null, createdAt: '2026-12-18T01:00:04.000Z', updatedAt: '2026-12-18T01:05:00.000Z' },
    { id: 'task_alert_active', title: '进行中带告警', description: '', status: 'in_progress', acceptance: 'pending', version: 2, dependencies: [], assignments: [{ id: 'assign_active', seatId: 'seat_member', messageId: 'msg_active', createdAt: '2026-12-18T01:00:05.000Z' }], artifactRefs: [], notes: [], alerts: [{ key: 'assign_active:queued', kind: 'queued', at: '2026-12-18T12:00:00.000Z', assignmentId: 'assign_active' }], acceptanceHistory: [], stage: null, createdAt: '2026-12-18T01:00:05.000Z', updatedAt: '2026-12-18T01:05:00.000Z' },
  ],
  docs: [],
  sessions: [],
  panes: [],
  plugin: { currentVersion: '1.6.1', latest: null, available: false, checkRequired: false, checkedAt: null, error: null, upgrade: { inFlight: null, lastUpgrade: null } },
  revision: 4,
}

test('parent task card shows split progress and children, while a leaf exposes the split entry', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://matrix.test/', runScripts: 'dangerously', pretendToBeVisual: true })
  const { window } = dom
  Object.assign(globalThis, { window, document: window.document })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.fetch = async url => {
    if (String(url).includes('/bootstrap')) return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: structuredClone(fixture) }) }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  class MockWebSocket {
    constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 0) }
    send() {}
    close() { this.onclose?.() }
  }
  window.WebSocket = MockWebSocket
  window.confirm = () => true

  let loaded
  window.__ModuleLoader__ = { load(entry) { loaded = entry } }
  window.eval(await readFile(new URL('../plugin/client.js', import.meta.url), 'utf8'))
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
    layout: {}, uiWorkspace: {},
  }
  plugin.apply(ctx)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => { root.render(React.createElement(mainComponent)); await tick(50) })
  const taskTab = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '任务')
  assert.ok(taskTab)
  await act(async () => { taskTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await tick(30) })

  const cards = [...document.querySelectorAll('.sm-task')]
  const parentCard = cards.find(card => card.textContent.includes('父任务：发布准备'))
  assert.ok(parentCard)
  assert.match(parentCard.textContent, /已拆分/)
  assert.match(parentCard.textContent, /子任务进度：1 \/ 2/)
  assert.match(parentCard.textContent, /子任务一：接口检查/)
  assert.match(parentCard.textContent, /子任务二：回归验证/)
  const parentButtons = [...parentCard.querySelectorAll('button')].map(button => button.textContent.trim())
  assert.ok(!parentButtons.includes('拆分为子任务'))
  assert.ok(!parentButtons.includes('人工验收'))
  assert.ok(!parentButtons.includes('分派'))
  assert.match(parentCard.textContent, /子任务/)
  const leafCard = cards.find(card => card.textContent.includes('待拆分任务'))
  assert.ok(leafCard)
  const leafButtons = [...leafCard.querySelectorAll('button')].map(button => button.textContent.trim())
  assert.ok(leafButtons.includes('拆分为子任务'))
  const childCard = cards.find(card => card.querySelector('.sm-task-title')?.textContent === '子任务一：接口检查')
  assert.ok(childCard)
  assert.match(childCard.textContent, /父任务：父任务：发布准备/)
  const staleAlertCard = cards.find(card => card.querySelector('.sm-task-title')?.textContent === '已验收但带旧告警')
  assert.ok(staleAlertCard)
  assert.equal(staleAlertCard.querySelector('.sm-alert'), null)
  assert.equal(staleAlertCard.querySelector('select')?.disabled, true)
  const activeAlertCard = cards.find(card => card.querySelector('.sm-task-title')?.textContent === '进行中带告警')
  assert.ok(activeAlertCard)
  assert.match(activeAlertCard.querySelector('.sm-alert')?.textContent ?? '', /超时告警（仅告警，不自动重派）：入队/)
  await act(async () => root.unmount())
  window.close()
})
