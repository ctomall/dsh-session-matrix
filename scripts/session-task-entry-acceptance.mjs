import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.session-task-entry-home')
const PROFILE = 'matrix-task-entry'
const VERSION = process.env.MATRIX_VERSION || JSON.parse(await readFile(resolve(ROOT, 'plugin/package.json'), 'utf8')).version
const TARBALL = resolve(process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`))
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE_DIR = resolve(ROOT, `evidence/v${VERSION}`)
const EVIDENCE = resolve(EVIDENCE_DIR, 'session-task-entry-browser.json')
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
let sequence = 0
const nextOp = () => `op-task-entry-${Date.now()}-${++sequence}`
const steps = []

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function runCli(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, { cwd: ROOT, env: { ...process.env, DSH_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolvePromise() : reject(new Error(`dsh ${args.join(' ')} exited ${code}\n${stderr}`)))
  })
}

async function startServer(cwd) {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DSH_HOME: HOME,
      MATRIX_TEST_CWD: cwd,
      SESSION_MATRIX_AUTO_CLAIM: '0',
      SESSION_MATRIX_AUTO_REVIEW: '0',
    },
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
      name,
      value: value.join('='),
      domain: url.hostname,
      path,
      httpOnly: attributes.some(attribute => attribute.toLowerCase() === 'httponly'),
    }
  })
  return { header: setCookies.map(raw => raw.split(';')[0]).join('; '), cookies }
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

async function openSessionByTitle(title, workspaceTitle) {
  const session = page.getByText(title, { exact: true }).first()
  try {
    await session.waitFor({ state: 'visible', timeout: 3000 })
  } catch {
    await page.getByText(workspaceTitle, { exact: true }).first().click().catch(() => {})
    await session.waitFor({ state: 'visible', timeout: 15000 })
  }
  await session.click()
  await page.getByRole('tab', { name: '任务', exact: true }).first().waitFor({ timeout: 30000 })
}

let server
let browser
let page
const consoleErrors = []
const pageErrors = []
const failedRequests = []

try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  const projectA = resolve(HOME, 'projects/task-entry-a')
  const projectB = resolve(HOME, 'projects/task-entry-b')
  const projectC = resolve(HOME, 'projects/task-entry-c')
  for (const project of [projectA, projectB, projectC]) await mkdir(project, { recursive: true })
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
  server = await startServer(projectA)
  const auth = await loginWithCookies(server.url)
  const origin = new URL(server.url).origin
  const headers = { cookie: auth.header }
  const helper = async (path, options = {}) => {
    const response = await fetch(`${origin}/matrix-test/api/v1${path}`, {
      ...options,
      headers: { ...headers, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    if (!response.ok || !body?.ok) throw new Error(`helper ${path} failed: ${response.status} ${JSON.stringify(body)}`)
    return body
  }
  const matrix = async (path, options = {}) => {
    const response = await fetch(`${origin}/session-matrix/api/v1${path}`, {
      ...options,
      headers: { ...headers, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    return { response, body }
  }
  const snapshot = async groupId => {
    const params = new URLSearchParams()
    if (groupId) params.set('groupId', groupId)
    params.set('compact', '1')
    params.set('panes', '0')
    const result = await matrix(`/bootstrap?${params}`)
    if (!result.body?.ok) throw new Error(`bootstrap failed: ${JSON.stringify(result.body)}`)
    return result.body.snapshot
  }
  const command = async (groupId, name, payload = {}, expected = {}) => {
    const body = { protocol: 1, operationId: nextOp(), command: name, payload, expected }
    if (groupId) body.groupId = groupId
    const response = await fetch(`${origin}/session-matrix/api/v1/commands`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let parsed = null
    try { parsed = await response.json() } catch {}
    if (!response.ok || !parsed?.ok) throw new Error(`${name} failed: ${response.status} ${JSON.stringify(parsed?.error ?? parsed)}`)
    return parsed.result
  }
  await helper('/default-model', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'matrix-test', model: 'scripted' }),
  })
  const workspaceA = (await helper('/workspaces', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: projectA, title: '任务入口项目 A' }),
  })).workspace
  const workspaceB = (await helper('/workspaces', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: projectB, title: '任务入口项目 B' }),
  })).workspace
  const workspaceC = (await helper('/workspaces', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: projectC, title: '任务入口项目 C' }),
  })).workspace
  const createSession = async (workspaceId, title) => (await helper('/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId, title }),
  })).sessionId
  const sessionA = await createSession(workspaceA.id, '会话 A 主控')
  const sessionB = await createSession(workspaceB.id, '会话 B 空任务')
  const sessionC = await createSession(workspaceC.id, '会话 C 无团体')
  for (const sessionId of [sessionA, sessionB, sessionC]) {
    await helper(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '任务入口浏览器验收准备。' }),
    })
  }
  await waitFor('three prep sessions settled', async () => {
    const listed = await helper('/sessions')
    return [sessionA, sessionB, sessionC].every(sessionId => {
      const item = listed.sessions.find(session => session.sessionId === sessionId)
      return item && item.running === false && item.blank === false
    })
  }, 30000)

  const groupA = await command(null, 'group.create', {
    name: '任务入口 A 团体', projectPath: workspaceA.path,
    seatLabels: ['主控'], primaryLabel: '主控',
  })
  let snapA = await snapshot(groupA.groupId)
  const primaryA = snapA.seats.find(seat => seat.label === '主控')
  await command(groupA.groupId, 'binding.bind', { seatId: primaryA.id, sessionId: sessionA }, {
    matrixRevision: snapA.matrix.revision,
    bindingEpoch: primaryA.bindingEpoch,
  })
  const groupB = await command(null, 'group.create', {
    name: '任务入口 B 团体', projectPath: workspaceB.path,
    seatLabels: ['主控'], primaryLabel: '主控',
  })
  let snapB = await snapshot(groupB.groupId)
  const primaryB = snapB.seats.find(seat => seat.label === '主控')
  await command(groupB.groupId, 'binding.bind', { seatId: primaryB.id, sessionId: sessionB }, {
    matrixRevision: snapB.matrix.revision,
    bindingEpoch: primaryB.bindingEpoch,
  })

  const taskOpen = await command(groupA.groupId, 'task.create', { title: '待处理任务：入口验收' })
  const taskProgress = await command(groupA.groupId, 'task.create', { title: '进行中任务：入口验收' })
  await command(groupA.groupId, 'task.update', {
    taskId: taskProgress.taskId, version: taskProgress.version, status: 'in_progress',
  })
  const taskReview = await command(groupA.groupId, 'task.create', { title: '待复核任务：入口验收' })
  await command(groupA.groupId, 'task.update', {
    taskId: taskReview.taskId, version: taskReview.version, status: 'review',
  })
  const taskDone = await command(groupA.groupId, 'task.create', { title: '已完成任务：入口验收' })
  await command(groupA.groupId, 'task.accept', { taskId: taskDone.taskId, version: taskDone.version })
  const tasks = { taskOpen, taskProgress, taskReview, taskDone }

  await step('open the primary session and find the Session Matrix task view', async () => {
    assert.ok(CHROMIUM, 'No Chromium executable is available.')
    browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1100 } })
    await context.addCookies(auth.cookies)
    page = await context.newPage()
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? 'unknown' }))
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
    const previewNotice = page.getByRole('button', { name: '继续' })
    try {
      await previewNotice.first().waitFor({ state: 'visible', timeout: 6000 })
      await previewNotice.first().click()
    } catch {}
    await openSessionByTitle('会话 A 主控', '任务入口项目 A')
    await page.getByRole('tab', { name: '任务', exact: true }).first().click()
    await page.locator('.stv-root').waitFor({ timeout: 30000 })
    const text = await page.locator('.stv-root').innerText()
    assert.match(text, /任务入口 A 团体/)
    assert.match(text, /任务入口项目 A/)
    assert.match(text, /当前会话负责/)
    assert.match(text, /主控/)
    assert.match(text, /本组进度/)
    assert.match(text, /1\/ 4 已完成/)
    assert.match(text, /任务流程/)
    for (const stage of ['待处理', '进行中', '待复核', '完成']) assert.match(text, new RegExp(stage))
    for (const title of ['待处理任务：入口验收', '进行中任务：入口验收', '待复核任务：入口验收']) assert.match(text, new RegExp(title))
    assert.equal(await page.locator('.stv-stage').count(), 4)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-ready.png'), fullPage: true })
    return {
      sessionId: sessionA,
      groupId: groupA.groupId,
      tasks: Object.fromEntries(Object.entries(tasks).map(([key, value]) => [key, value.taskId])),
      tabs: await page.getByRole('tab').allTextContents(),
      title: await page.locator('.stv-title').innerText(),
      screenshot: 'session-task-entry-ready.png',
    }
  })

  await step('the redesigned task view supports dark mode and compact widths', async () => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await sleep(350)
    const theme = await page.evaluate(() => ({
      prefersDark: matchMedia('(prefers-color-scheme: dark)').matches,
      bodyDark: document.body.hasAttribute('data-ds-dark-theme'),
    }))
    assert.equal(theme.prefersDark, true, 'dark mode emulation should be active')
    assert.equal(theme.bodyDark, true, 'the DSH theme should switch to dark under dark mode')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-ready-dark.png'), fullPage: true })
    await page.emulateMedia({ colorScheme: 'light' })
    await sleep(300)

    await page.setViewportSize({ width: 1375, height: 950 })
    await sleep(400)
    const compact = await page.locator('.stv-root').evaluate(element => ({
      viewWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      overviewColumns: getComputedStyle(element.querySelector('.stv-overview')).gridTemplateColumns.split(' ').filter(Boolean).length,
      flowColumns: getComputedStyle(element.querySelector('.stv-flow')).gridTemplateColumns.split(' ').filter(Boolean).length,
    }))
    assert.ok(compact.scrollWidth <= compact.viewWidth, 'the compact view must not overflow horizontally')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-ready-1375.png'), fullPage: true })
    await page.locator('.stv-root').screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-ready-pane-1375.png') })

    await page.setViewportSize({ width: 390, height: 844 })
    await sleep(400)
    const mobile = await page.locator('.stv-root').evaluate(element => ({
      viewWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      overviewColumns: getComputedStyle(element.querySelector('.stv-overview')).gridTemplateColumns.split(' ').filter(Boolean).length,
      flowColumns: getComputedStyle(element.querySelector('.stv-flow')).gridTemplateColumns.split(' ').filter(Boolean).length,
    }))
    assert.ok(mobile.scrollWidth <= mobile.viewWidth, 'the mobile view must not overflow horizontally')
    assert.equal(mobile.overviewColumns, 1, 'the overview should stack on a phone')
    assert.equal(mobile.flowColumns, 1, 'the active task lanes should stack on a phone')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-ready-390.png'), fullPage: true })

    await page.setViewportSize({ width: 1600, height: 1100 })
    await sleep(300)
    return {
      theme,
      compact,
      mobile,
      screenshots: [
        'session-task-entry-ready-dark.png',
        'session-task-entry-ready-1375.png',
        'session-task-entry-ready-pane-1375.png',
        'session-task-entry-ready-390.png',
      ],
    }
  })

  await step('the layout stays readable with a production-sized task set', async () => {
    const title = (index, prefix) => `${prefix} · 后端 P2 C${String(index).padStart(2, '0')}｜S5 兼容、负载与交付验收`
    for (let index = 1; index <= 6; index += 1) {
      await command(groupA.groupId, 'task.create', { title: title(index + 20, '待处理') })
    }
    const blocked = await command(groupA.groupId, 'task.create', { title: title(31, '阻塞') })
    await command(groupA.groupId, 'task.update', {
      taskId: blocked.taskId, version: blocked.version, status: 'blocked',
    })
    for (let index = 1; index <= 3; index += 1) {
      const review = await command(groupA.groupId, 'task.create', { title: title(index + 30, '待复核') })
      await command(groupA.groupId, 'task.update', {
        taskId: review.taskId, version: review.version, status: 'review',
      })
    }
    for (let index = 1; index <= 21; index += 1) {
      const done = await command(groupA.groupId, 'task.create', { title: title(index + 40, '已完成') })
      await command(groupA.groupId, 'task.accept', { taskId: done.taskId, version: done.version })
    }
    await page.getByRole('button', { name: '刷新', exact: true }).click()
    await page.waitForFunction(() => {
      const counts = [...document.querySelectorAll('.stv-stage .stv-stage-count')].map(element => Number(element.textContent))
      return counts.length === 4 && counts[0] >= 7 && counts[1] >= 2 && counts[2] >= 4 && counts[3] >= 22
    }, null, { timeout: 20000 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await sleep(350)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-dense-dark.png'), fullPage: true })
    await page.locator('.stv-root').screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-dense-dark-pane.png') })
    const counts = await page.locator('.stv-stage .stv-stage-count').allTextContents()
    const text = await page.locator('.stv-root').innerText()
    assert.match(text, /待处理 · 后端 P2 C/)
    assert.match(text, /待复核 · 后端 P2 C/)
    await page.emulateMedia({ colorScheme: 'light' })
    await sleep(250)
    return {
      denseStageCounts: counts,
      screenshots: ['session-task-entry-dense-dark.png', 'session-task-entry-dense-dark-pane.png'],
    }
  })

  await step('the empty-task workspace shows the no-task prompt instead of a blank board', async () => {
    await openSessionByTitle('会话 B 空任务', '任务入口项目 B')
    await page.getByRole('tab', { name: '任务', exact: true }).first().click()
    await page.locator('.stv-root').waitFor({ timeout: 30000 })
    const text = await page.locator('.stv-root').innerText()
    assert.match(text, /当前工作区还没有任务/)
    assert.match(text, /任务入口 B 团体/)
    assert.match(text, /但还没有任务/)
    assert.equal(await page.locator('.stv-flow').count(), 0)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-no-tasks.png'), fullPage: true })
    return { sessionId: sessionB, groupId: groupB.groupId, screenshot: 'session-task-entry-no-tasks.png' }
  })

  await step('the no-group workspace shows the creation prompt with the workspace path', async () => {
    await openSessionByTitle('会话 C 无团体', '任务入口项目 C')
    await page.getByRole('tab', { name: '任务', exact: true }).first().click()
    await page.locator('.stv-root').waitFor({ timeout: 30000 })
    const text = await page.locator('.stv-root').innerText()
    assert.match(text, /当前工作区还没有 Session Matrix 团体/)
    assert.match(text, /其他工作区的团体不会混入/)
    await page.getByRole('button', { name: '创建团体', exact: true }).click()
    await page.locator('.sm-root').waitFor({ timeout: 30000 })
    await page.getByText('新建项目团体', { exact: true }).waitFor({ timeout: 15000 })
    const prefilled = await page.locator('input[name="projectPath"]').inputValue()
    assert.equal(prefilled, workspaceC.path)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-no-group.png'), fullPage: true })
    return {
      sessionId: sessionC,
      workspaceId: workspaceC.id,
      prefilledProjectPath: prefilled,
      screenshot: 'session-task-entry-no-group.png',
    }
  })

  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    dshVersion: '0.3.0-rc.2',
    version: VERSION,
    tarball: TARBALL,
    note: '真实隔离 DSH Web + Chromium。通过隔离测试辅助插件创建三个工作区及普通会话；A 有团体和四阶段任务，B 有团体但无任务，C 无团体。会话内任务标签通过 DSH conversation.view 渲染，三个状态均已验证。',
    steps,
    consoleErrors,
    pageErrors,
    failedRequests,
  }, null, 2))
  console.log('SESSION TASK ENTRY BROWSER ACCEPTANCE PASS')
} catch (error) {
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false,
    at: new Date().toISOString(),
    error: error.stack ?? String(error),
    steps,
    consoleErrors,
    pageErrors,
    failedRequests,
  }, null, 2))
  console.log('SESSION TASK ENTRY BROWSER ACCEPTANCE FAIL', error.message)
  process.exitCode = 1
} finally {
  if (page) await page.screenshot({ path: join(EVIDENCE_DIR, 'session-task-entry-last.png'), fullPage: true }).catch(() => {})
  if (browser) await browser.close().catch(() => {})
  await stopServer(server).catch(() => {})
}
