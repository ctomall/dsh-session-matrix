import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const HOME = resolve(ROOT, `.preview-v${VERSION}-home`)
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-preview'
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))
const COLOR_SCHEME = process.env.MATRIX_COLOR_SCHEME || 'dark'
const EVIDENCE_DIR = resolve(ROOT, 'evidence', `v${VERSION}`, 'preview')
const EVIDENCE = resolve(EVIDENCE_DIR, 'preview.json')
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
let opSeq = 0
const nextOp = () => `op-preview-${Date.now()}-${++opSeq}`

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function runCli(args, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, {
      cwd: ROOT, env: { ...process.env, DSH_HOME: HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0
      ? resolvePromise({ stdout, stderr })
      : reject(new Error(`dsh ${args.join(' ')} exited ${code}\n${stderr}`)))
  })
}

async function startServer() {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT, env: { ...process.env, DSH_HOME: HOME, MATRIX_TEST_CWD: WORKSPACE, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let url = null
  let stderr = ''
  let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk
    const match = /dsh web: (http:\/\/\S+)/.exec(buffer)
    if (match && !url) url = match[1]
  })
  child.stderr.on('data', chunk => { stderr += chunk })
  const deadline = Date.now() + 30000
  while (!url) {
    if (child.exitCode != null) throw new Error(`DSH exited before serving: ${stderr}`)
    if (Date.now() > deadline) {
      child.kill('SIGKILL')
      throw new Error(`Timed out waiting for DSH web\n${stderr}`)
    }
    await sleep(100)
  }
  if (/did not activate/.test(stderr)) throw new Error(`Plugin activation warning:\n${stderr}`)
  return { child, url, stderr }
}

async function stopServer(server) {
  if (!server?.child || server.child.exitCode != null) return
  await new Promise(resolvePromise => {
    const timer = setTimeout(() => { try { server.child.kill('SIGKILL') } catch {} }, 5000)
    server.child.once('exit', () => { clearTimeout(timer); resolvePromise() })
    server.child.kill('SIGTERM')
  })
}

async function loginWithCookies(webUrl) {
  const response = await fetch(webUrl, { redirect: 'manual' })
  const setCookies = response.headers.getSetCookie?.() ?? []
  if (!setCookies.length) throw new Error('DSH login did not set a session cookie')
  const url = new URL(webUrl)
  const cookies = setCookies.map(raw => {
    const [pair, ...attributes] = raw.split(';').map(part => part.trim())
    const [name, ...value] = pair.split('=')
    const path = attributes.find(attribute => attribute.toLowerCase().startsWith('path='))?.slice(5) || '/'
    return {
      name, value: value.join('='), domain: url.hostname, path,
      httpOnly: attributes.some(attribute => attribute.toLowerCase() === 'httponly'),
    }
  })
  return { header: setCookies.map(raw => raw.split(';')[0]).join('; '), cookies }
}

function makeClients(cookie, webUrl) {
  const origin = new URL(webUrl).origin
  const api = async (path, options = {}) => {
    const response = await fetch(`${origin}/session-matrix/api/v1${path}`, {
      ...options, headers: { cookie, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    return { response, body }
  }
  const helper = async (path, options = {}) => {
    const response = await fetch(`${origin}/matrix-test/api/v1${path}`, {
      ...options, headers: { cookie, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    if (!response.ok || !body?.ok) throw new Error(`helper ${path} failed: ${response.status} ${JSON.stringify(body)}`)
    return body
  }
  const snapshot = async () => (await api('/bootstrap')).body.snapshot
  const must = async (name, payload, expected) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId: nextOp(), matrixId: snap.matrix?.id, command: name, expected, payload }
    const { response, body } = await api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    if (!body?.ok) throw new Error(`${name} failed: ${response.status} ${JSON.stringify(body?.error)}`)
    return body
  }
  return { origin, helper, snapshot, must }
}

async function waitFor(label, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function stateSummary(snapshot) {
  return {
    matrix: snapshot.matrix,
    seats: snapshot.seats.map(seat => ({
      id: seat.id, label: seat.label, held: seat.held, bindingEpoch: seat.bindingEpoch,
      activeBindingId: seat.activeBindingId, binding: seat.binding,
    })),
    bindings: snapshot.bindings,
    messages: snapshot.messages.map(message => ({
      id: message.id, status: message.status, origin: message.origin,
      originSeatId: message.originSeatId, targetSeatId: message.targetSeatId,
      text: message.text, createdAt: message.createdAt,
    })),
    tasks: snapshot.tasks.map(task => ({ id: task.id, title: task.title, status: task.status, version: task.version })),
    docs: snapshot.docs.map(doc => ({ id: doc.id, title: doc.title, currentRevision: doc.currentRevision })),
  }
}

let server
let browser
const consoleErrors = []
const pageErrors = []
const failedRequests = []
const shots = []
const measurements = []

try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const installed = JSON.parse(await readFile(join(
    HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json',
  ), 'utf8'))
  assert.equal(installed.version, VERSION)
  const tarballSha256 = await sha256(TARBALL)
  server = await startServer()
  const auth = await loginWithCookies(server.url)
  const c = makeClients(auth.header, server.url)

  const sessions = []
  for (let index = 0; index < 4; index++) {
    const created = await c.helper('/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    sessions.push(created.sessionId)
  }
  await c.must('matrix.create', { name: '协作控制台' }, {})
  for (const label of ['主控', '研究', '验证', '审核']) await c.must('seat.create', { label }, {})
  let snap = await c.snapshot()
  for (let index = 0; index < 4; index++) {
    const seat = snap.seats[index]
    await c.must('binding.bind', { seatId: seat.id, sessionId: sessions[index] }, {
      matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch,
    })
    snap = await c.snapshot()
  }
  await c.must('primary.set', { seatId: snap.seats[0].id }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  const primary = snap.seats[0]
  const research = snap.seats[3] // labels are assigned in order; research is index 1 below
  const researchSeat = snap.seats[1]
  const verifySeat = snap.seats[2]
  const auditSeat = snap.seats[3]
  void primary
  void research

  const createTask = async (title, description) => {
    const current = await c.snapshot()
    const created = await c.must('task.create', { title, description }, { matrixRevision: current.matrix.revision })
    return created.result
  }
  const task1 = await createTask('梳理协调协议', '明确人工消息、自动消息与回执链的边界。')
  const task2 = await createTask('核对接口回执链', '核对每个投递的 accepted → inbox_inserted → claimed → committed → turn_ended。')
  const task3 = await createTask('补齐回滚验证', '验证 v1.2.8 回滚到 v1.2.7 后同一 Matrix 状态可读。')
  const task4 = await createTask('整理发布说明', '补充控制台布局、事件检查和操作入口说明。')
  const task5 = await createTask('完成初始席位绑定', '四个普通顶层会话均已绑定到人工控制矩阵。')
  await c.must('task.update', { taskId: task2.taskId, status: 'in_progress', version: task2.version }, {})
  await c.must('task.update', { taskId: task3.taskId, status: 'blocked', version: task3.version }, {})
  await c.must('task.update', { taskId: task4.taskId, status: 'review', version: task4.version }, {})
  await c.must('task.update', { taskId: task5.taskId, status: 'done', version: task5.version }, {})

  await c.must('doc.publishText', {
    title: '协调协议',
    text: '主控负责协调，成员只通过显式消息协作。人工接管会强制回到人工控制；自动链的旧队列不会在恢复自动后自动释放。',
  }, {})
  await c.must('doc.publishText', {
    title: '回执链检查清单',
    text: '核对 accepted、inbox_inserted、claimed、committed 与 turn_ended；待核对投递不会自动重发。',
  }, {})

  snap = await c.snapshot()
  await c.must('control.set', { mode: 'auto' }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  snap = await c.snapshot()
  const primaryRoot = await c.must('message.send', {
    seatId: snap.seats[0].id,
    text: `请派发：[[primary_send {"targetSeatId":"${researchSeat.id}","text":"请核对接口回执链，并给出风险摘要。"}]]`,
  }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats[0].bindingEpoch })
  await waitFor('preview agent collaboration message', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.chainId === primaryRoot.result.chainId
      && message.origin === 'agent' && message.targetSeatId === researchSeat.id
      && ['ended', 'ended_before_admission', 'failed', 'cancelled'].includes(message.status))
  })
  await waitFor('preview primary root end', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.id === primaryRoot.result.messageId
      && ['ended', 'ended_before_admission', 'failed', 'cancelled'].includes(message.status))
  })
  await waitFor('preview member report end', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.origin === 'agent'
      && message.originSeatId === researchSeat.id
      && message.targetSeatId === snap.seats[0].id
      && message.text.includes('回执链核对完成')
      && ['ended', 'ended_before_admission', 'failed', 'cancelled'].includes(message.status))
  })

  const sendHumanAndWait = async (seat, text) => {
    const current = await c.snapshot()
    const sent = await c.must('message.send', { seatId: seat.id, text }, {
      controlEpoch: current.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch,
    })
    await waitFor(`preview human message to ${seat.label}`, async () => {
      const state = await c.snapshot()
      return state.messages.find(message => message.id === sent.result.messageId
        && ['ended', 'ended_before_admission', 'failed', 'cancelled'].includes(message.status))
    })
  }
  await sendHumanAndWait(verifySeat, '请确认 390px 布局与空状态。')
  await sendHumanAndWait(auditSeat, '请复核发布说明与回滚路径。')

  await sleep(500)
  snap = await c.snapshot()
  await c.must('control.set', { mode: 'manual' }, {
    matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
  })
  await sleep(400)
  const beforeBrowser = await c.snapshot()
  assert.equal(beforeBrowser.matrix.controlMode, 'manual')
  assert.equal(beforeBrowser.seats.length, 4)
  assert.equal(beforeBrowser.bindings.length, 4)
  assert.ok(beforeBrowser.messages.length >= 4)
  assert.equal(beforeBrowser.messages.filter(message => message.status === 'queued').length, 0)
  assert.equal(beforeBrowser.plugin?.currentVersion, VERSION)
  assert.equal(beforeBrowser.plugin?.source?.kind, 'local')
  assert.equal(beforeBrowser.plugin?.latest?.version, VERSION)
  assert.equal(beforeBrowser.plugin?.available, false)
  const beforeSummary = stateSummary(beforeBrowser)

  assert.ok(CHROMIUM, 'No Chromium executable is available. Set MATRIX_CHROMIUM_EXECUTABLE.')
  browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
  const context = await browser.newContext({
    viewport: { width: 1575, height: 894 },
    colorScheme: COLOR_SCHEME,
  })
  await context.addCookies(auth.cookies)
  const page = await context.newPage()
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('requestfailed', request => failedRequests.push({
    url: request.url(), error: request.failure()?.errorText ?? 'unknown',
  }))
  await page.goto(`${c.origin}/`, { waitUntil: 'domcontentloaded' })
  const previewNotice = page.getByRole('button', { name: '继续' })
  try {
    await previewNotice.first().waitFor({ state: 'visible', timeout: 6000 })
    await previewNotice.first().click()
  } catch {}
  await page.getByText('Session Matrix', { exact: true }).first().waitFor({ timeout: 45000 })
  await page.getByText('Session Matrix', { exact: true }).first().click()
  await page.locator('.sm-root').waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: '刷新' }).waitFor({ timeout: 30000 })
  assert.match(await page.locator('.sm-title').first().textContent(), /Session Matrix/)

  const shot = async name => {
    await page.screenshot({ path: resolve(EVIDENCE_DIR, name), fullPage: true })
    shots.push(name)
  }
  const rootTop = async () => page.locator('.sm-root').evaluate(element => { element.scrollTop = 0 })
  const rootBottom = async () => page.locator('.sm-root').evaluate(element => { element.scrollTop = element.scrollHeight })
  const measure = async (label, viewport) => {
    const metrics = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      const dashboard = document.querySelector('.sm-dashboard-grid')
      const events = document.querySelector('.sm-event-layout')
      const detail = document.querySelector('.sm-event-detail')
      const shells = [...document.querySelectorAll('.sm-shell')]
      const rect = element => {
        if (!element) return null
        const box = element.getBoundingClientRect()
        return { x: box.x, y: box.y, width: box.width, height: box.height }
      }
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        rootScrollHeight: root?.scrollHeight ?? null,
        shellWidths: shells.map(shell => shell.getBoundingClientRect().width),
        dashboardColumns: dashboard ? getComputedStyle(dashboard).gridTemplateColumns : null,
        eventColumns: events ? getComputedStyle(events).gridTemplateColumns : null,
        eventDetailHeight: detail ? rect(detail).height : null,
        eventDetailText: detail?.textContent?.slice(0, 160) ?? '',
      }
    })
    if (viewport.width === 390) {
      assert.equal(metrics.documentScrollWidth, 390)
      assert.equal(metrics.bodyScrollWidth, 390)
      assert.equal(metrics.rootScrollWidth, 390)
    } else {
      assert.ok(metrics.documentScrollWidth <= metrics.innerWidth, `${label}: document overflows`)
      assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `${label}: body overflows`)
      assert.ok(metrics.rootScrollWidth <= metrics.innerWidth, `${label}: matrix root overflows`)
    }
    metrics.label = label
    measurements.push(metrics)
    return metrics
  }

  await page.setViewportSize({ width: 1575, height: 894 })
  await page.getByRole('tab', { name: '监控', exact: true }).click()
  await page.getByRole('button', { name: '概览', exact: true }).click()
  await page.locator('.sm-dashboard-grid').waitFor({ timeout: 15000 })
  await sleep(400)
  await rootTop()
  assert.equal(await page.locator('.sm-network .sm-node').count(), 4, 'preview should render primary and three member agents')
  assert.ok(await page.locator('.sm-lane-label').count() >= 2, 'preview should render collaboration lanes')
  assert.ok(await page.locator('.sm-timeline-marker').count() >= 4, 'preview should render timeline markers')
  assert.match(await page.locator('.sm-network-summary').innerText(), /会话用量/)
  assert.match(await page.locator('.sm-event-panel').innerText(), /回报 1/)
  await shot('overview-1575-top.png')
  await measure('overview-1575-top', { width: 1575, height: 894 })
  await rootTop()
  await page.locator('.sm-panel').filter({ hasText: 'Agent 网络' }).screenshot({ path: resolve(EVIDENCE_DIR, 'network-1575.png') })
  await page.locator('.sm-panel').filter({ hasText: '跨 Agent 协作' }).screenshot({ path: resolve(EVIDENCE_DIR, 'collab-1575.png') })
  shots.push('network-1575.png', 'collab-1575.png')

  await page.locator('.sm-event-panel .sm-filter-tab').filter({ hasText: /^回报/ }).click()
  await sleep(200)
  assert.match(await page.locator('.sm-event-list').innerText(), /回执链核对完成/)
  assert.doesNotMatch(await page.locator('.sm-event-list').innerText(), /请核对接口回执链/)
  await page.locator('.sm-event-panel .sm-filter-tab').filter({ hasText: /^全部/ }).click()
  await sleep(150)
  await page.locator('.sm-event-item').filter({ hasText: '研究' }).filter({ hasText: '请核对接口回执链' }).first().click()
  await sleep(250)
  const selectedDetail = await page.locator('.sm-event-detail').innerText()
  assert.match(selectedDetail, /回执链/)
  assert.match(selectedDetail, /请核对接口回执链/)
  assert.match(selectedDetail, /已写入会话/)
  await shot('overview-1575-event-selected.png')
  await page.locator('.sm-panel').filter({ hasText: '事件检查' }).screenshot({ path: resolve(EVIDENCE_DIR, 'events-1575.png') })
  shots.push('events-1575.png')

  await page.setViewportSize({ width: 1920, height: 1080 })
  await rootTop()
  await sleep(350)
  await shot('overview-1920-top.png')
  await measure('overview-1920-top', { width: 1920, height: 1080 })

  await page.setViewportSize({ width: 2560, height: 1440 })
  await rootTop()
  await sleep(350)
  await shot('overview-2560-top.png')
  await measure('overview-2560-top', { width: 2560, height: 1440 })

  await page.setViewportSize({ width: 3440, height: 1440 })
  await rootTop()
  await sleep(350)
  await shot('overview-3440-top.png')
  await measure('overview-3440-top', { width: 3440, height: 1440 })

  await page.setViewportSize({ width: 1575, height: 1000 })
  await page.getByRole('tab', { name: '任务', exact: true }).click()
  await rootTop()
  await sleep(350)
  await shot('tasks-1575.png')

  await page.getByRole('tab', { name: '资料', exact: true }).click()
  await rootTop()
  await sleep(350)
  await shot('docs-1575.png')

  await page.getByRole('tab', { name: '关系', exact: true }).click()
  await rootTop()
  await sleep(350)
  await shot('relations-1575.png')

  await page.getByRole('tab', { name: '监控', exact: true }).click()
  await page.getByRole('button', { name: '实时分屏', exact: true }).click()
  await page.locator('.sm-pane').first().waitFor({ timeout: 15000 })
  await rootTop()
  await sleep(350)
  await shot('split-1575.png')

  await page.getByRole('button', { name: '概览', exact: true }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await rootTop()
  await sleep(350)
  await shot('overview-390-top.png')
  await measure('overview-390-top', { width: 390, height: 844 })

  await page.locator('.sm-event-item').filter({ hasText: '研究' }).filter({ hasText: '请核对接口回执链' }).first().click()
  await sleep(200)
  await page.locator('.sm-panel').filter({ hasText: '事件检查' }).screenshot({ path: resolve(EVIDENCE_DIR, 'events-390.png') })
  shots.push('events-390.png')

  const afterBrowser = await c.snapshot()
  assert.equal(afterBrowser.matrix.controlMode, 'manual')
  assert.deepEqual(stateSummary(afterBrowser), beforeSummary, 'preview page changed Matrix state')
  for (const item of measurements.filter(entry => !entry.label.includes('390'))) {
    assert.equal(item.dashboardColumns.split(' ').filter(Boolean).length, 2, `${item.label}: dashboard should use two columns`)
    assert.equal(item.eventColumns.split(' ').filter(Boolean).length, 2, `${item.label}: event inspector should use two columns`)
  }
  const mobileOverview = measurements.find(entry => entry.label === 'overview-390-top')
  assert.equal(mobileOverview.dashboardColumns.split(' ').filter(Boolean).length, 1)
  assert.equal(mobileOverview.eventColumns.split(' ').filter(Boolean).length, 1)
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(failedRequests.filter(item => !/favicon/i.test(item.url)), [])
  const seriousConsole = consoleErrors.filter(text => /uncaught|typeerror|referenceerror|hydration|failed to load/i.test(text))
  assert.deepEqual(seriousConsole, [])

  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    tarballSha256,
    isolatedHome: HOME,
    colorScheme: COLOR_SCHEME,
    browserVersion: await browser.version(),
    setup: {
      matrixName: beforeBrowser.matrix.name,
      seats: beforeBrowser.seats.map(seat => seat.label),
      boundSeats: beforeBrowser.bindings.length,
      messages: beforeBrowser.messages.length,
      messageStatuses: beforeBrowser.messages.reduce((counts, message) => {
        counts[message.status] = (counts[message.status] ?? 0) + 1
        return counts
      }, {}),
      tasks: beforeBrowser.tasks.map(task => ({ title: task.title, status: task.status })),
      docs: beforeBrowser.docs.map(doc => doc.title),
      controlMode: beforeBrowser.matrix.controlMode,
    },
    screenshots: shots,
    measurements,
    consoleErrors,
    pageErrors,
    failedRequests,
    matrixStateUnchanged: true,
    note: 'Real headless Chromium in an isolated DSH_HOME, using the production plugin built from the v1.2.8 tarball and the test-only deterministic model. The page was reached through the installed sidebar entry. Screenshots use the dark color scheme to match the reference style.',
  }, null, 2))
  console.log(`DASHBOARD PREVIEW PASS (${VERSION})`)
  console.log(JSON.stringify({ screenshots: shots, messages: beforeBrowser.messages.length, tasks: beforeBrowser.tasks.length, docs: beforeBrowser.docs.length }, null, 2))
} catch (error) {
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false,
    at: new Date().toISOString(),
    version: VERSION,
    error: error.stack ?? String(error),
    consoleErrors,
    pageErrors,
    failedRequests,
    screenshots: shots,
  }, null, 2))
  console.error(`DASHBOARD PREVIEW FAIL: ${error.message}`)
  process.exitCode = 1
} finally {
  try { await browser?.close() } catch {}
  try { await stopServer(server) } catch {}
  if (process.exitCode !== 1) await rm(HOME, { recursive: true, force: true }).catch(() => {})
}
