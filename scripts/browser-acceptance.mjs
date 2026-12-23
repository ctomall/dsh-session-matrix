import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.browser-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-browser'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE_DIR = resolve(ROOT, `evidence/v${VERSION}`)
const EVIDENCE = resolve(EVIDENCE_DIR, 'browser-acceptance.json')
const SCREEN_DIR = EVIDENCE_DIR
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const COLOR_SCHEME = process.env.MATRIX_COLOR_SCHEME || ''
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-browser-${Date.now()}-${++opSeq}`

async function clickEnabledButton(targetPage, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const clicked = await targetPage.evaluate(text => {
      const button = [...document.querySelectorAll('button')]
        .find(item => item.textContent?.trim() === text && !item.disabled)
      if (!button) return false
      button.click()
      return true
    }, label)
    if (clicked) return
    await sleep(100)
  }
  throw new Error(`enabled button not found: ${label}`)
}

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function runCli(args, env = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, { cwd: ROOT, env: { ...process.env, DSH_HOME: HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => {
      if (code === 0) resolvePromise({ stdout, stderr })
      else reject(new Error(`dsh ${args.join(' ')} exited ${code}\n${stderr}`))
    })
  })
}

async function startServer() {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: HOME, MATRIX_TEST_CWD: WORKSPACE, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' },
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
    if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error(`Timed out waiting for DSH web\n${stderr}`) }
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
    return { name, value: value.join('='), domain: url.hostname, path, httpOnly: attributes.some(attribute => attribute.toLowerCase() === 'httponly') }
  })
  return {
    header: setCookies.map(raw => raw.split(';')[0]).join('; '),
    cookies,
  }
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
  const command = async (name, payload = {}, expected = {}) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId: nextOp(), matrixId: snap.matrix?.id, command: name, expected, payload }
    const { response, body } = await api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    return { status: response.status, body }
  }
  const must = async (name, payload, expected) => {
    const result = await command(name, payload, expected)
    if (!result.body?.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify(result.body?.error)}`)
    return result
  }
  return { origin, api, helper, snapshot, command, must }
}

async function step(name, fn) {
  const started = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, detail, ms: Date.now() - started })
    console.log(`PASS ${name}`)
    return detail
  } catch (error) {
    steps.push({ name, ok: false, error: error.stack ?? String(error), ms: Date.now() - started })
    console.log(`FAIL ${name}: ${error.message}`)
    throw error
  }
}

async function waitFor(label, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

let server
let browser
let page
let queuedBrowserMessageId
const consoleErrors = []
const pageErrors = []
const failedRequests = []

try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  await mkdir(SCREEN_DIR, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
  server = await startServer()
  const auth = await loginWithCookies(server.url)
  const c = makeClients(auth.header, server.url)

  const sessions = []
  await step('prepare four isolated ordinary sessions, seats and bindings', async () => {
    for (let index = 0; index < 4; index++) {
      const created = await c.helper('/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      sessions.push(created.sessionId)
    }
    await c.must('matrix.create', { name: '浏览器四窗验收' })
    for (const label of ['主控', '研究', '验证', '审核']) await c.must('seat.create', { label })
    let snap = await c.snapshot()
    for (let index = 0; index < 4; index++) {
      const seat = snap.seats[index]
      const result = await c.must('binding.bind', { seatId: seat.id, sessionId: sessions[index] }, {
        matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch,
      })
      assert.ok(result.body.result.bindingId)
      snap = await c.snapshot()
    }
    await c.must('primary.set', { seatId: snap.seats[0].id }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    const task = await c.must('task.create', { title: '四窗初始任务', description: '用于任务看板截图' })
    await c.must('doc.publishText', { title: '四窗验收说明', text: '真实 Chromium 操作验证四窗页面。' })
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    snap = await c.snapshot()
    const primaryRoot = await c.must('message.send', {
      seatId: snap.seats[0].id,
      text: `请派发：[[primary_send {"targetSeatId":"${snap.seats[1].id}","text":"SLOW_TEST BROWSER_QUEUE_HOLD"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats[0].bindingEpoch })
    await waitFor('browser queue holder claimed', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === primaryRoot.body.result.chainId && message.origin === 'agent'
        && message.targetSeatId === snap.seats[1].id && ['claimed', 'committed'].includes(message.status))
    })
    snap = await c.snapshot()
    const queuedRoot = await c.must('message.send', {
      seatId: snap.seats[0].id,
      text: `请派发：[[primary_send {"targetSeatId":"${snap.seats[1].id}","text":"BROWSER_QUEUE_RELEASE"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats[0].bindingEpoch })
    const queued = await waitFor('browser queue item created', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === queuedRoot.body.result.chainId && message.origin === 'agent' && message.status === 'queued')
    })
    queuedBrowserMessageId = queued.id
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'manual' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await waitFor('browser queue holder ends while manual', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === primaryRoot.body.result.chainId && message.origin === 'agent' && message.status === 'ended')
    })
    let control = await c.snapshot()
    for (const seat of control.seats) {
      const sent = await c.must('message.send', { seatId: seat.id, text: `BROWSER_PANE ${seat.label}` }, {
        controlEpoch: control.matrix.controlEpoch, bindingEpoch: seat.bindingEpoch,
      })
      await waitFor(`pane message for ${seat.label}`, async () => {
        const current = await c.snapshot()
        return current.messages.find(message => message.id === sent.body.result.messageId)?.status === 'ended'
      })
    }
    return { sessions, taskId: task.body.result.taskId }
  })

  await step('launch a real Chromium browser and open the Session Matrix panel', async () => {
    assert.ok(CHROMIUM, 'No Chromium executable is available. Set MATRIX_CHROMIUM_EXECUTABLE.')
    // Keep the browser first page as a real authenticated DSH page; the Matrix
    // panel is reached through the installed sidebar entry, not a test page.
    browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1100 },
      ...(COLOR_SCHEME ? { colorScheme: COLOR_SCHEME } : {}),
    })
    await context.addCookies(auth.cookies)
    page = await context.newPage()
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? 'unknown' }))
    await page.goto(`${c.origin}/`, { waitUntil: 'domcontentloaded' })
    // The fresh profile shows a preview notice after its first paint. Let the
    // first shell frame mount, then dismiss it if present.
    const previewNotice = page.getByRole('button', { name: '继续' })
    try {
      await previewNotice.first().waitFor({ state: 'visible', timeout: 6000 })
      await previewNotice.first().click()
    } catch {
      // A profile that has already acknowledged the notice opens directly.
    }
    await page.getByText('Session Matrix', { exact: true }).first().waitFor({ timeout: 45000 })
    await page.getByText('Session Matrix', { exact: true }).first().click()
    await page.locator('.sm-root').waitFor({ timeout: 30000 })
    await page.getByRole('button', { name: '刷新' }).waitFor({ timeout: 30000 })
    assert.match(await page.locator('.sm-title').first().textContent(), /Session Matrix/)
    return { browser: await browser.version(), userAgent: await page.evaluate(() => navigator.userAgent), consoleErrors, pageErrors, failedRequests }
  })

  await step('restoring automatic mode in the real page keeps the frozen queue; the per-item release button delivers it', async () => {
    const before = await c.snapshot()
    assert.equal(before.matrix.controlMode, 'manual')
    assert.equal(before.messages.find(message => message.id === queuedBrowserMessageId)?.status, 'queued')
    await clickEnabledButton(page, '恢复自动')
    await waitFor('page restored automatic mode', async () => (await c.snapshot()).matrix.controlMode === 'auto')
    await sleep(350)
    const afterAuto = await c.snapshot()
    assert.equal(afterAuto.messages.find(message => message.id === queuedBrowserMessageId)?.status, 'queued')
    const releaseButton = page.getByRole('button', { name: '人工放行' }).first()
    try {
      await releaseButton.waitFor({ timeout: 5000 })
    } catch {
      await page.reload({ waitUntil: 'domcontentloaded' })
      const notice = page.getByRole('button', { name: '继续' })
      try {
        await notice.first().waitFor({ state: 'visible', timeout: 3000 })
        await notice.first().click()
      } catch {}
      await page.getByText('Session Matrix', { exact: true }).first().waitFor({ timeout: 45000 })
      await page.getByText('Session Matrix', { exact: true }).first().click()
      await page.locator('.sm-root').waitFor({ timeout: 30000 })
      await page.getByRole('button', { name: '刷新' }).waitFor({ timeout: 30000 })
      await releaseButton.waitFor({ timeout: 15000 })
    }
    const queuePanel = page.locator('.sm-queue-panel')
    await queuePanel.waitFor({ timeout: 15000 })
    const queueText = await queuePanel.innerText()
    assert.match(queueText, /自动等待队列/)
    assert.match(queueText, /共 \d+ 条/)
    assert.match(queueText, /已冻结/)
    const queueGroups = await queuePanel.locator('.sm-queue-group').count()
    const queueItems = await queuePanel.locator('.sm-queue-item').count()
    const queueReleaseButtons = await queuePanel.locator('.sm-queue-release').count()
    assert.ok(queueGroups >= 1)
    assert.ok(queueItems >= 1)
    assert.equal(queueReleaseButtons, 1)
    await queuePanel.screenshot({ path: join(SCREEN_DIR, 'browser-queue-panel.png') })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-frozen-queue.png'), fullPage: true })
    await clickEnabledButton(page, '人工放行')
    await waitFor('per-item release delivered from the real page', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === queuedBrowserMessageId)?.status === 'ended'
    }, 30000)
    return {
      queuedMessageId: queuedBrowserMessageId,
      autoEnableReleased: false,
      perItemReleaseDelivered: true,
      queuePanel: {
        groups: queueGroups,
        items: queueItems,
        releaseButtons: queueReleaseButtons,
        screenshot: 'browser-queue-panel.png',
      },
      screenshot: 'browser-frozen-queue.png',
    }
  })

  await step('open the four-pane monitor, exercise split selection and keep screenshots', async () => {
    await page.locator('.sm-monitor-toolbar').waitFor({ timeout: 15000 })
    assert.equal(await page.locator('.sm-monitor-mode-toggle').count(), 1)
    assert.equal(await page.getByRole('button', { name: '概览', exact: true }).count(), 1)
    assert.equal(await page.getByRole('button', { name: '实时分屏', exact: true }).count(), 1)
    assert.ok(await page.getByRole('button', { name: '专注', exact: true }).count() >= 1)
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-overview.png'), fullPage: true })
    await page.getByRole('tab', { name: '任务' }).click()
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-task-create.png'), fullPage: true })
    await page.getByRole('textbox', { name: '标题' }).fill('浏览器验收任务')
    await page.getByRole('textbox', { name: '说明' }).fill('由真实 Chromium 操作创建')
    await page.getByRole('button', { name: '仅创建' }).click()
    await page.locator('.sm-task-title').filter({ hasText: '浏览器验收任务' }).waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-tasks.png'), fullPage: true })
    await page.getByRole('button', { name: '看板', exact: true }).click()
    await page.locator('.sm-column').first().waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-tasks-board.png'), fullPage: true })
    await page.getByRole('tab', { name: '监控' }).click()
    await page.getByRole('button', { name: '实时分屏' }).click()
    await page.locator('.sm-pane').first().waitFor({ timeout: 15000 })
    await waitFor('four rendered panes', async () => await page.locator('.sm-pane').count() === 4 ? true : null, 15000)
    const labelsBefore = await page.locator('.sm-pane .sm-seat-title').allTextContents()
    const splitCard = page.locator('.sm-card.flat').filter({ hasText: '分屏席位' })
    const research = splitCard.locator('label.sm-check-label').filter({ hasText: '研究' }).locator('input')
    await research.uncheck()
    await waitFor('three panes after unchecking', async () => await page.locator('.sm-pane').count() === 3 ? true : null, 10000)
    await research.check()
    await waitFor('four panes after restoring split', async () => await page.locator('.sm-pane').count() === 4 ? true : null, 10000)
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-four-panes.png'), fullPage: true })
    await page.getByRole('button', { name: '专注' }).first().click()
    await page.locator('.sm-pane').first().waitFor()
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-focus.png'), fullPage: true })
    await page.getByRole('button', { name: '清队并停止' }).click()
    const clearDialog = page.getByRole('dialog', { name: /清队并停止/ })
    await clearDialog.waitFor({ timeout: 15000 })
    const clearDialogText = await clearDialog.innerText()
    assert.match(clearDialogText, /服务器签发/)
    assert.match(clearDialogText, /绑定当前轮次/)
    await clearDialog.getByRole('button', { name: '取消' }).click()
    await page.getByRole('button', { name: '实时分屏' }).click()
    await waitFor('four panes restored for final evidence', async () => await page.locator('.sm-pane').count() === 4 ? true : null, 10000)
    const labelsAfter = await page.locator('.sm-pane .sm-seat-title').allTextContents()
    assert.equal(labelsAfter.length, 4)
    return {
      paneCount: labelsAfter.length,
      labelsBefore,
      labelsAfter,
      toggleEvidence: '研究 seat unchecked to 3 panes, checked back to 4 panes',
      clearConfirmationDialog: 'opened from the real page after a server-issued token and cancelled without consuming it',
      screenshots: ['browser-overview.png', 'browser-task-create.png', 'browser-tasks.png', 'browser-tasks-board.png', 'browser-four-panes.png', 'browser-focus.png'],
      consoleErrors,
      pageErrors,
      failedRequests,
    }
  })

  await step('real narrow 390px task center keeps filters, views and cards usable', async () => {
    await page.getByRole('tab', { name: '任务' }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '列表', exact: true }).click()
    await sleep(250)
    const metrics = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      const cards = [...document.querySelectorAll('.sm-task')]
      return {
        innerWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        cardRects: cards.map(card => {
          const rect = card.getBoundingClientRect()
          return { title: card.querySelector('.sm-task-title')?.textContent ?? '', left: rect.left, right: rect.right, width: rect.width }
        }),
      }
    })
    assert.equal(metrics.innerWidth, 390)
    assert.ok(metrics.documentScrollWidth <= metrics.innerWidth, `task document overflows: ${metrics.documentScrollWidth}`)
    assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `task body overflows: ${metrics.bodyScrollWidth}`)
    assert.ok(metrics.rootScrollWidth <= metrics.rootClientWidth + 1, 'task panel scrolls horizontally')
    assert.ok(metrics.cardRects.length >= 2)
    for (const card of metrics.cardRects) {
      assert.ok(card.left >= -1 && card.right <= metrics.innerWidth + 1, `task card outside viewport: ${JSON.stringify(card)}`)
    }
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-tasks-mobile.png'), fullPage: true })
    await page.setViewportSize({ width: 1600, height: 1100 })
    await page.getByRole('tab', { name: '监控' }).click()
    return { ...metrics, screenshots: ['browser-tasks-mobile.png'] }
  })

  await step('open the docs center, publish a text revision and browse revisions', async () => {
    await page.getByRole('tab', { name: '资料' }).click()
    await page.locator('.sm-doc-toolbar').waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-docs.png'), fullPage: true })
    await page.getByRole('button', { name: '发布资料', exact: true }).click()
    await page.locator('form.sm-form').waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: '上传文件', exact: true }).click()
    assert.equal(await page.locator('input[name="file"]').count(), 1, 'upload tab should expose the file input')
    await page.getByRole('button', { name: '发布共享文本', exact: true }).click()
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-docs-publish.png'), fullPage: true })
    await page.getByRole('textbox', { name: '标题' }).fill('浏览器验收资料')
    await page.getByRole('textbox', { name: '正文' }).fill('由真实 Chromium 发布，用于资料中心验收。')
    await page.getByRole('button', { name: '发布文本修订', exact: true }).click()
    await page.locator('.sm-doc-item-title').filter({ hasText: '浏览器验收资料' }).waitFor({ timeout: 15000 })
    await page.locator('.sm-doc-item').filter({ hasText: '浏览器验收资料' }).click()
    await page.locator('.sm-doc-detail-title').filter({ hasText: '浏览器验收资料' }).waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-docs-detail.png'), fullPage: true })

    const search = page.getByRole('textbox', { name: '搜索资料' })
    await search.fill('浏览器验收资料')
    await sleep(150)
    const filteredCount = await page.locator('.sm-doc-item').count()
    assert.ok(filteredCount >= 1)
    assert.equal(await page.locator('.sm-doc-item').filter({ hasText: '四窗验收说明' }).count(), 0, 'search should hide non-matching docs')
    await search.fill('')
    await sleep(150)
    const activeFilter = page.locator('.sm-doc-filter').filter({ hasText: '可用' })
    await activeFilter.click()
    assert.equal(await activeFilter.getAttribute('aria-pressed'), 'true')
    await page.locator('.sm-doc-filter').filter({ hasText: '全部' }).click()

    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(250)
    const mobile = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      const layout = document.querySelector('.sm-doc-layout')
      const items = [...document.querySelectorAll('.sm-doc-item')]
      const detail = document.querySelector('.sm-doc-detail')
      return {
        innerWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        layoutColumns: layout ? getComputedStyle(layout).gridTemplateColumns : null,
        itemRects: items.map(item => {
          const rect = item.getBoundingClientRect()
          return { title: item.querySelector('.sm-doc-item-title')?.textContent ?? '', left: rect.left, right: rect.right, width: rect.width }
        }),
        detailRight: detail?.getBoundingClientRect().right ?? null,
      }
    })
    assert.equal(mobile.innerWidth, 390)
    assert.ok(mobile.documentScrollWidth <= mobile.innerWidth, `docs document overflows: ${mobile.documentScrollWidth}`)
    assert.ok(mobile.bodyScrollWidth <= mobile.innerWidth, `docs body overflows: ${mobile.bodyScrollWidth}`)
    assert.ok(mobile.rootScrollWidth <= mobile.rootClientWidth + 1, 'docs panel scrolls horizontally')
    assert.ok(mobile.itemRects.length >= 1)
    for (const item of mobile.itemRects) {
      assert.ok(item.left >= -1 && item.right <= mobile.innerWidth + 1, `doc item outside viewport: ${JSON.stringify(item)}`)
    }
    assert.ok(mobile.detailRight !== null && mobile.detailRight <= mobile.innerWidth + 1, `doc detail outside viewport: ${mobile.detailRight}`)
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-docs-mobile.png'), fullPage: true })
    await page.setViewportSize({ width: 1600, height: 1100 })
    await page.getByRole('tab', { name: '监控' }).click()
    return { filteredCount, mobile, screenshots: ['browser-docs.png', 'browser-docs-publish.png', 'browser-docs-detail.png', 'browser-docs-mobile.png'] }
  })

  await step('open the relationship center, select a seat and browse the graph', async () => {
    await page.getByRole('tab', { name: '关系' }).click()
    await page.locator('.sm-relation-toolbar').waitFor({ timeout: 15000 })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-relations.png'), fullPage: true })
    const seatTiles = page.locator('.sm-relation-seat')
    assert.ok(await seatTiles.count() >= 4, 'relationship center should list every seat')
    await seatTiles.filter({ hasText: '研究' }).click()
    await page.locator('.sm-relation-inspector').filter({ hasText: '研究' }).waitFor({ timeout: 15000 })
    const graphNodes = await page.locator('.sm-graph .node').count()
    assert.ok(graphNodes >= 4, 'relationship graph should render every visible seat')

    const search = page.getByRole('textbox', { name: '搜索席位' })
    await search.fill('研究')
    await sleep(150)
    assert.equal(await page.locator('.sm-relation-seat').count(), 1, 'search should narrow the seat directory')
    await search.fill('')
    await sleep(150)
    const boundFilter = page.locator('.sm-relation-filter').filter({ hasText: '已绑定' })
    await boundFilter.click()
    assert.equal(await boundFilter.getAttribute('aria-pressed'), 'true')
    await page.locator('.sm-relation-filter').filter({ hasText: '全部' }).click()
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-relations-detail.png'), fullPage: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(250)
    const mobile = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      const directory = document.querySelector('.sm-relation-directory')
      const layout = document.querySelector('.sm-relation-layout')
      const fact = document.querySelector('.sm-relation-fact')
      return {
        innerWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        directoryRight: directory?.getBoundingClientRect().right ?? null,
        layoutRight: layout?.getBoundingClientRect().right ?? null,
        factRight: fact?.getBoundingClientRect().right ?? null,
      }
    })
    assert.equal(mobile.innerWidth, 390)
    assert.ok(mobile.documentScrollWidth <= mobile.innerWidth, `relations document overflows: ${mobile.documentScrollWidth}`)
    assert.ok(mobile.bodyScrollWidth <= mobile.innerWidth, `relations body overflows: ${mobile.bodyScrollWidth}`)
    assert.ok(mobile.rootScrollWidth <= mobile.rootClientWidth + 1, 'relations panel scrolls horizontally')
    assert.ok(mobile.directoryRight !== null && mobile.directoryRight <= mobile.innerWidth + 1, `seat directory outside viewport: ${mobile.directoryRight}`)
    assert.ok(mobile.layoutRight !== null && mobile.layoutRight <= mobile.innerWidth + 1, `relation layout outside viewport: ${mobile.layoutRight}`)
    assert.ok(mobile.factRight !== null && mobile.factRight <= mobile.innerWidth + 1, `relation fact outside viewport: ${mobile.factRight}`)
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-relations-mobile.png'), fullPage: true })
    await page.setViewportSize({ width: 1600, height: 1100 })
    await page.getByRole('tab', { name: '监控' }).click()
    return { graphNodes, mobile, screenshots: ['browser-relations.png', 'browser-relations-detail.png', 'browser-relations-mobile.png'] }
  })

  await step('real narrow 390px viewport keeps four panes usable without horizontal overflow', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: '实时分屏' }).click()
    await waitFor('four panes in the narrow layout', async () => await page.locator('.sm-pane').count() === 4 ? true : null, 15000)
    await sleep(300)
    const metrics = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      const panes = [...document.querySelectorAll('.sm-pane')]
      const toolbar = document.querySelector('.sm-monitor-toolbar')?.getBoundingClientRect() ?? null
      return {
        innerWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        toolbarRect: toolbar ? { left: toolbar.left, right: toolbar.right, width: toolbar.width } : null,
        paneRects: panes.map(pane => {
          const rect = pane.getBoundingClientRect()
          const title = pane.querySelector('.sm-seat-title')?.textContent ?? ''
          return { title, left: rect.left, right: rect.right, width: rect.width, height: rect.height }
        }),
      }
    })
    assert.equal(metrics.innerWidth, 390)
    assert.ok(metrics.documentScrollWidth <= metrics.innerWidth, `document overflows horizontally: ${metrics.documentScrollWidth}`)
    assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `body overflows horizontally: ${metrics.bodyScrollWidth}`)
    assert.ok(metrics.rootScrollWidth <= metrics.rootClientWidth + 1, 'Matrix panel scrolls horizontally')
    assert.ok(metrics.toolbarRect && metrics.toolbarRect.left >= -1 && metrics.toolbarRect.right <= metrics.innerWidth + 1, `monitor toolbar outside viewport: ${JSON.stringify(metrics.toolbarRect)}`)
    assert.equal(metrics.paneRects.length, 4)
    for (const pane of metrics.paneRects) {
      assert.ok(pane.left >= -1 && pane.right <= metrics.innerWidth + 1, `pane outside viewport: ${JSON.stringify(pane)}`)
      assert.ok(pane.width > 200 && pane.height > 100, `pane is not usable: ${JSON.stringify(pane)}`)
    }
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-mobile-four-panes.png'), fullPage: true })
    const lastPane = page.locator('.sm-pane').nth(3)
    await lastPane.scrollIntoViewIfNeeded()
    await lastPane.getByRole('button', { name: '专注' }).click()
    await page.locator('.sm-pane').first().waitFor()
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-mobile-focus.png'), fullPage: true })
    await page.getByRole('button', { name: '实时分屏' }).click()
    await waitFor('four panes restored after mobile focus', async () => await page.locator('.sm-pane').count() === 4 ? true : null, 15000)
    await page.locator('.sm-root').evaluate(element => { element.scrollTop = element.scrollHeight })
    await page.screenshot({ path: join(SCREEN_DIR, 'browser-mobile-four-panes-bottom.png'), fullPage: true })
    return {
      viewport: { width: 390, height: 844 },
      metrics,
      interactions: ['switched to four-pane monitor', 'clicked 专注 in the fourth pane', 'restored four panes'],
      screenshots: ['browser-mobile-four-panes.png', 'browser-mobile-four-panes-bottom.png', 'browser-mobile-focus.png'],
    }
  })

  await step('assert the four-pane page has no uncaught or console errors', async () => {
    assert.deepEqual(pageErrors, [])
    const seriousConsole = consoleErrors.filter(text => /uncaught|typeerror|referenceerror|hydration|failed to load/i.test(text))
    assert.deepEqual(seriousConsole, [])
    const relevantFailures = failedRequests.filter(item => !/favicon/i.test(item.url))
    assert.deepEqual(relevantFailures, [])
    return { pageErrors, consoleErrors, failedRequests }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    dshVersion: '0.3.0-rc.2',
    browser: CHROMIUM,
    tarball: TARBALL,
    colorScheme: COLOR_SCHEME || 'default',
    note: `Real headless Chromium against an isolated DSH Web server and isolated DSH_HOME. @local/dsh-session-matrix ${VERSION} was installed from the candidate tarball. Four ordinary sessions were bound; the page was reached through the installed DSH sidebar entry. Task center, docs center publish/search/revision browsing, relationship center seat selection/search/graph, desktop four-pane, per-item queue release, 390px task/docs/relations pages and narrow-viewport screenshots are retained alongside this JSON.`,
    isolatedHome: HOME,
    steps,
  }, null, 2))
  console.log('BROWSER ACCEPTANCE PASS')
  await browser?.close()
  await stopServer(server)
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await browser?.close() } catch {}
  try { await stopServer(server) } catch {}
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false, at: new Date().toISOString(), dshVersion: '0.3.0-rc.2', error: error.stack ?? String(error), steps,
  }, null, 2))
  console.log('BROWSER ACCEPTANCE FAIL', error.message)
  console.log(`Isolated test home retained for diagnosis: ${HOME}`)
  process.exitCode = 1
}
