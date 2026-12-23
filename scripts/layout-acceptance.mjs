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
const BASELINE = process.env.MATRIX_LAYOUT_BASELINE === '1'
const HOME = resolve(ROOT, `.layout-v${VERSION}-home`)
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-layout'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE_DIR = process.env.MATRIX_LAYOUT_EVIDENCE_DIR || resolve(ROOT, `evidence/v${VERSION}`)
const EVIDENCE = resolve(EVIDENCE_DIR, `layout-acceptance-v${VERSION}.json`)
const SCREEN_DIR = EVIDENCE_DIR
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const COLOR_SCHEME = process.env.MATRIX_COLOR_SCHEME || ''
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))

const VIEWPORTS = [
  { width: 1575, height: 894 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3440, height: 1440 },
  { width: 390, height: 844 },
]
const EXPECTED_MAX_WIDTH = 'clamp(1500px, 90vw, 2400px)'
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
let opSeq = 0
const nextOp = () => `op-layout-${Date.now()}-${++opSeq}`
const steps = []
const consoleErrors = []
const pageErrors = []
const failedRequests = []

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function sha256(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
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

async function startServer() {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: HOME, MATRIX_TEST_CWD: WORKSPACE, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let url = null
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => {
    stdout += chunk
    const match = /dsh web: (http:\/\/\S+)/.exec(stdout)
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
  const must = async (name, payload = {}, expected = {}) => {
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

function viewportTag(width) {
  return `${width}px`
}

let server
let browser

try {
  assertInside(ROOT, HOME)
  assert.ok(!HOME.startsWith('/data/.dsh'), 'layout probe must not use the production DSH home')
  assert.ok(!HOME.includes('/profiles/web'), 'layout probe must not use the production web profile')
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await mkdir(SCREEN_DIR, { recursive: true })
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  const tarballSha256 = await sha256(TARBALL)

  await step('install the target tarball into a fresh isolated DSH home with the test-only helper', async () => {
    await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
    await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
    const installed = JSON.parse(await readFile(join(
      HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json',
    ), 'utf8'))
    assert.equal(installed.version, VERSION)
    await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
    return { isolatedHome: HOME, profile: PROFILE, tarball: TARBALL, tarballSha256, installedVersion: installed.version }
  })

  const auth = await (async () => {
    server = await startServer()
    return loginWithCookies(server.url)
  })()
  const c = makeClients(auth.header, server.url)

  await step('prepare four ordinary isolated sessions, a manual matrix and four bound seats', async () => {
    const sessions = []
    for (let index = 0; index < 4; index++) {
      const created = await c.helper('/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      sessions.push(created.sessionId)
    }
    await c.must('matrix.create', { name: '宽屏布局验收' })
    for (const label of ['主控', '研究', '验证', '审核']) await c.must('seat.create', { label })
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
    await c.must('task.create', {
      title: '宽屏布局验收任务',
      description: '检查任务看板在宽屏下的可读性和列宽，并保持窄屏不溢出。',
    })
    await c.must('doc.publishText', {
      title: '宽屏布局验收说明',
      text: '这是用于浏览器宽窄屏验收的共享文本，固定修订查看不受容器宽度影响。',
    })
    snap = await c.snapshot()
    assert.equal(snap.matrix.controlMode, 'manual')
    assert.equal(snap.seats.filter(seat => seat.binding).length, 4)
    return { matrixId: snap.matrix.id, controlMode: snap.matrix.controlMode, sessionIds: sessions, seatCount: snap.seats.length }
  })

  await step('launch a real Chromium browser against the installed isolated DSH page', async () => {
    assert.ok(CHROMIUM, 'No Chromium executable is available. Set MATRIX_CHROMIUM_EXECUTABLE.')
    browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1100 },
      ...(COLOR_SCHEME ? { colorScheme: COLOR_SCHEME } : {}),
    })
    await context.addCookies(auth.cookies)
    const page = await context.newPage()
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? 'unknown' }))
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
    return {
      browser: await browser.version(),
      userAgent: await page.evaluate(() => navigator.userAgent),
      staticMaxWidthContract: EXPECTED_MAX_WIDTH,
    }
  })

  let page
  await step('measure overview, four-pane and narrow layouts across 1575/1920/2560/3440/390 viewports', async () => {
    page = browser.contexts()[0].pages()[0]
    const measurements = []
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport)
      await page.getByRole('tab', { name: '监控', exact: true }).click()
      await page.getByRole('button', { name: '概览', exact: true }).click()
      await page.locator('.sm-network').waitFor({ timeout: 15000 })
      await sleep(250)
      const overview = await page.evaluate(() => {
        const root = document.querySelector('.sm-root')
        const shell = document.querySelector('.sm-shell')
        const network = document.querySelector('.sm-network')
        const nodes = [...document.querySelectorAll('.sm-network .sm-node')]
        const dashboard = document.querySelector('.sm-dashboard-grid')
        const rect = element => {
          const box = element?.getBoundingClientRect()
          return box ? { x: box.x, y: box.y, width: box.width, height: box.height, top: box.top, right: box.right, bottom: box.bottom, left: box.left } : null
        }
        const style = shell ? getComputedStyle(shell) : null
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          documentScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          rootClientWidth: root?.clientWidth ?? null,
          rootScrollWidth: root?.scrollWidth ?? null,
          rootPaddingLeft: root ? getComputedStyle(root).paddingLeft : null,
          rootPaddingRight: root ? getComputedStyle(root).paddingRight : null,
          shellRect: rect(shell),
          shells: [...document.querySelectorAll('.sm-shell')].map(rect),
          shellMaxWidth: style?.maxWidth ?? null,
          shellWidth: shell?.getBoundingClientRect().width ?? null,
          shellMarginLeft: style?.marginLeft ?? null,
          shellMarginRight: style?.marginRight ?? null,
          networkRect: rect(network),
          nodeRects: nodes.map(rect),
          dashboardColumns: dashboard ? getComputedStyle(dashboard).gridTemplateColumns : null,
          panes: [...document.querySelectorAll('.sm-pane')].map(pane => ({
            title: pane.querySelector('.sm-seat-title')?.textContent ?? '',
            ...rect(pane),
          })),
        }
      })
      assert.equal(overview.innerWidth, viewport.width)
      assert.ok(overview.documentScrollWidth <= overview.innerWidth, `${viewport.width}px document overflows: ${overview.documentScrollWidth}`)
      assert.ok(overview.bodyScrollWidth <= overview.innerWidth, `${viewport.width}px body overflows: ${overview.bodyScrollWidth}`)
      assert.ok(overview.rootScrollWidth <= overview.innerWidth, `${viewport.width}px matrix root overflows: ${overview.rootScrollWidth}`)
      if (viewport.width === 390) {
        assert.equal(overview.documentScrollWidth, 390, '390px document scrollWidth must be exactly 390')
        assert.equal(overview.bodyScrollWidth, 390, '390px body scrollWidth must be exactly 390')
        assert.equal(overview.rootScrollWidth, 390, '390px matrix root scrollWidth must be exactly 390')
      }
      if (!BASELINE) {
        assert.ok(overview.shellWidth > 0)
        const expectedMaxWidth = Math.min(2400, Math.max(1500, viewport.width * 0.9))
        assert.ok(Math.abs(Number.parseFloat(overview.shellMaxWidth) - expectedMaxWidth) < 1,
          `${viewport.width}px max-width should be ${expectedMaxWidth}px, got ${overview.shellMaxWidth}`)
        if (viewport.width >= 1920) {
          assert.ok(overview.shells.every(shell => shell.width > 1500),
            `${viewport.width}px nested content shell does not fill the widened container: ${overview.shells.map(shell => shell.width)}`)
        }
        assert.equal(overview.nodeRects.length, 4, `${viewport.width}px overview should render four agent nodes`)
        assert.ok(overview.networkRect && overview.networkRect.width > 0, `${viewport.width}px network panel is not measured`)
        assert.ok(overview.nodeRects.every(node => node && node.width > 0 && node.height > 0), `${viewport.width}px agent node has no size`)
        assert.ok(overview.nodeRects.every(node => node.left >= overview.networkRect.left - 1 && node.right <= overview.networkRect.right + 1),
          `${viewport.width}px agent node is outside the network panel`)
        if (viewport.width >= 1000) {
          assert.equal(overview.dashboardColumns.split(' ').filter(Boolean).length, 2,
            `${viewport.width}px dashboard should keep the network and collaboration panels side by side`)
        } else {
          assert.equal(overview.dashboardColumns.split(' ').filter(Boolean).length, 1,
            `${viewport.width}px dashboard should collapse to one column`)
        }
        if (viewport.width === 3440) assert.ok(overview.shellWidth > 1500, `3440px shell should grow beyond 1500px, got ${overview.shellWidth}`)
        if (viewport.width === 2560) assert.ok(overview.shellWidth > 1500, `2560px shell should grow beyond 1500px, got ${overview.shellWidth}`)
        if (viewport.width === 1920) assert.ok(overview.shellWidth > 1500, `1920px shell should grow beyond 1500px, got ${overview.shellWidth}`)
      }
      await page.screenshot({ path: join(SCREEN_DIR, `layout-${viewportTag(viewport.width)}-overview.png`), fullPage: true })

      await page.getByRole('button', { name: '实时分屏', exact: true }).click()
      await page.locator('.sm-pane').first().waitFor({ timeout: 15000 })
      await sleep(250)
      const split = await page.evaluate(() => {
        const root = document.querySelector('.sm-root')
        const shell = document.querySelector('.sm-shell')
        const paneGrid = document.querySelector('.sm-pane-grid')
        const panes = [...document.querySelectorAll('.sm-pane')]
        const rect = element => {
          const box = element?.getBoundingClientRect()
          return box ? { x: box.x, y: box.y, width: box.width, height: box.height, top: box.top, right: box.right, bottom: box.bottom, left: box.left } : null
        }
        return {
          innerWidth: window.innerWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          rootClientWidth: root?.clientWidth ?? null,
          rootScrollWidth: root?.scrollWidth ?? null,
          shellRect: rect(shell),
          shells: [...document.querySelectorAll('.sm-shell')].map(rect),
          shellWidth: shell?.getBoundingClientRect().width ?? null,
          paneGridColumns: paneGrid ? getComputedStyle(paneGrid).gridTemplateColumns : null,
          paneRects: panes.map(pane => ({
            title: pane.querySelector('.sm-seat-title')?.textContent ?? '',
            ...rect(pane),
          })),
        }
      })
      assert.equal(split.paneRects.length, 4, `${viewport.width}px should show four panes`)
      for (const pane of split.paneRects) {
        assert.ok(pane.left >= -1 && pane.right <= viewport.width + 1, `${viewport.width}px pane is outside viewport: ${JSON.stringify(pane)}`)
        assert.ok(pane.width > 300, `${viewport.width}px pane is too narrow: ${pane.width}`)
        assert.ok(pane.height > 100, `${viewport.width}px pane is too short: ${pane.height}`)
      }
      if (!BASELINE && viewport.width >= 1920) {
        assert.ok(split.shells.every(shell => shell.width > 1500),
          `${viewport.width}px split content shell does not fill the widened container: ${split.shells.map(shell => shell.width)}`)
        assert.ok(split.paneRects.every(pane => pane.width >= 600), `${viewport.width}px four-pane width is too narrow: ${split.paneRects.map(pane => pane.width)}`)
      }
      if (viewport.width === 390) {
        assert.equal(split.documentScrollWidth, 390)
        assert.equal(split.bodyScrollWidth, 390)
        assert.equal(split.rootScrollWidth, 390)
        assert.ok(split.paneRects.every(pane => pane.width > 300 && pane.width < 390))
        await page.locator('.sm-pane').first().getByRole('button', { name: '专注', exact: true }).click()
        await page.locator('.sm-pane').first().waitFor({ timeout: 10000 })
        await sleep(200)
        await page.screenshot({ path: join(SCREEN_DIR, 'layout-390px-focus.png'), fullPage: true })
        await page.getByRole('button', { name: '实时分屏', exact: true }).click()
        await page.locator('.sm-pane').first().waitFor({ timeout: 10000 })
      }
      await page.screenshot({ path: join(SCREEN_DIR, `layout-${viewportTag(viewport.width)}-four-panes.png`), fullPage: true })
      measurements.push({ viewport, ...overview, mode: 'overview' })
      measurements.push({ viewport, ...split, mode: 'four-panes' })
    }
    assert.deepEqual(pageErrors, [])
    const seriousConsole = consoleErrors.filter(text => /uncaught|typeerror|referenceerror|hydration|failed to load/i.test(text))
    assert.deepEqual(seriousConsole, [])
    const relevantFailures = failedRequests.filter(item => !/favicon/i.test(item.url))
    assert.deepEqual(relevantFailures, [])
    return {
      measurements,
      screenshots: [
        ...measurements.map(item => `layout-${viewportTag(item.viewport.width)}-${item.mode === 'overview' ? 'overview' : 'four-panes'}.png`),
        'layout-390px-focus.png',
      ],
    }
  })

  await step('record final browser and package evidence', async () => {
    const evidence = {
      ok: true,
      at: new Date().toISOString(),
      version: VERSION,
      baselineOnly: BASELINE,
      colorScheme: COLOR_SCHEME || 'default',
      tarball: TARBALL,
      tarballSha256,
      isolatedHome: HOME,
      browser: CHROMIUM,
      browserVersion: await browser.version(),
      note: 'Real headless Chromium against an isolated DSH Web server and isolated DSH_HOME. Four ordinary sessions were bound; the Matrix page was reached through the installed DSH sidebar entry. The target tarball was installed into the isolated profile and its package version was asserted before browser launch.',
      expectedMaxWidthContract: EXPECTED_MAX_WIDTH,
      viewports: VIEWPORTS,
      steps,
      consoleErrors,
      pageErrors,
      failedRequests,
    }
    await writeFile(EVIDENCE, JSON.stringify(evidence, null, 2))
    return { evidence: EVIDENCE, screenshots: steps.find(item => item.name.startsWith('measure overview'))?.detail?.screenshots }
  })

  console.log('LAYOUT ACCEPTANCE PASS')
  await browser?.close()
  await stopServer(server)
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await browser?.close() } catch {}
  try { await stopServer(server) } catch {}
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false, at: new Date().toISOString(), version: VERSION, baselineOnly: BASELINE,
    tarball: TARBALL, error: error.stack ?? String(error), steps,
    consoleErrors, pageErrors, failedRequests,
  }, null, 2))
  console.log(`LAYOUT ACCEPTANCE FAIL: ${error.message}`)
  console.log(`Isolated test home retained for diagnosis: ${HOME}`)
  process.exitCode = 1
}
