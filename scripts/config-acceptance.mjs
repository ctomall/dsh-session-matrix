import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.config-acceptance-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-config'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const EVIDENCE_DIR = resolve(ROOT, `evidence/v${VERSION}`)
const EVIDENCE = resolve(EVIDENCE_DIR, 'config-acceptance.json')
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-config-${Date.now()}-${++opSeq}`

async function clickTab(targetPage, label) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const clicked = await targetPage.evaluate(text => {
      const button = [...document.querySelectorAll('[role="tab"]')].find(item => item.textContent?.trim() === text)
      if (!button) return false
      button.click()
      return true
    }, label)
    if (clicked) return
    await sleep(100)
  }
  throw new Error(`enabled tab not found: ${label}`)
}

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function runCli(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, { cwd: ROOT, env: { ...process.env, DSH_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'] })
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
    cwd: ROOT,
    env: {
      ...process.env,
      DSH_HOME: HOME,
      MATRIX_TEST_CWD: WORKSPACE,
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
const consoleErrors = []
const pageErrors = []
const failedRequests = []
const screenshots = []

try {
  assertInside(ROOT, HOME)
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  server = await startServer()
  const auth = await loginWithCookies(server.url)
  const origin = new URL(server.url).origin
  const api = async (path, init = {}) => {
    const response = await fetch(`${origin}/session-matrix/api/v1${path}`, {
      ...init, headers: { cookie: auth.header, ...(init.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    return { response, body }
  }
  const snapshot = async () => (await api('/bootstrap')).body.snapshot
  const command = async (name, payload = {}, expected = {}) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId: nextOp(), matrixId: snap.matrix?.id, command: name, expected, payload }
    const response = await fetch(`${origin}/session-matrix/api/v1/commands`, {
      method: 'POST', headers: { cookie: auth.header, 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(`${name} failed: ${response.status} ${JSON.stringify(body)}`)
    return body.result
  }

  await step('install the target tarball and create a manual matrix through the owner API', async () => {
    const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
    assert.equal(installed.version, VERSION)
    await command('matrix.create', { name: '配置验收矩阵' })
    const snap = await snapshot()
    assert.equal(snap.matrix.controlMode, 'manual')
    assert.equal(snap.limits.maxAutoConcurrent, 2)
    return {
      installed: installed.version,
      matrixId: snap.matrix.id,
      scanEnvironment: snap.scanEnvironment,
      limits: { maxAutoConcurrent: snap.limits.maxAutoConcurrent, autoClaimEnabled: snap.limits.autoClaimEnabled },
    }
  })

  await step('real Chromium edits, saves and verifies the current group configuration', async () => {
    assert.ok(CHROMIUM, 'No Chromium executable is available.')
    browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, colorScheme: 'dark' })
    await context.addCookies(auth.cookies)
    const page = await context.newPage()
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText ?? 'unknown' }))
    await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' })
    const previewNotice = page.getByRole('button', { name: '继续' })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await previewNotice.first().waitFor({ state: 'visible', timeout: attempt === 0 ? 20000 : 3000 })
        await previewNotice.first().click()
        await page.waitForTimeout(400)
      } catch {
        break
      }
    }
    // A fresh profile can show the DSH "开始使用" onboarding modal in addition
    // to the preview notice. Close it without configuring a real provider.
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    if (await page.getByText('开始使用', { exact: true }).isVisible().catch(() => false)) {
      const close = page.getByRole('button', { name: /关闭|close/i }).last()
      await close.click().catch(() => {})
      await page.waitForTimeout(500)
    }
    await page.screenshot({ path: join(EVIDENCE_DIR, 'config-start-debug.png'), fullPage: true })
    await page.getByText('Session Matrix', { exact: true }).first().waitFor({ timeout: 45000 })
    await page.getByText('Session Matrix', { exact: true }).first().click()
    await page.locator('.sm-root').waitFor({ timeout: 30000 })
    await clickTab(page, '配置')
    await page.getByText('当前团体配置').waitFor({ timeout: 15000 })
    await page.getByText(/环境变量禁用了/).waitFor({ timeout: 15000 })
    assert.equal(await page.getByRole('button', { name: '保存配置', exact: true }).isDisabled(), true)
    const concurrent = page.locator('input[name="maxAutoConcurrent"]')
    const autoClaim = page.locator('input[name="autoClaimEnabled"]')
    assert.equal(await concurrent.inputValue(), '2')
    assert.equal(await autoClaim.isChecked(), true)
    for (const [section, name, expected] of [
      ['自动链预算', 'maxHop', '6'],
      ['内容与附件', 'maxMessageChars', '16000'],
      ['超时告警', 'queuedMs', '300'],
      ['自动调度', 'maxAutoConcurrent', '2'],
    ]) {
      await page.getByRole('button', { name: new RegExp(section) }).click()
      await page.locator(`input[name="${name}"]`).waitFor({ timeout: 10000 })
      assert.equal(await page.locator(`input[name="${name}"]`).inputValue(), expected)
    }
    await concurrent.fill('4')
    await autoClaim.uncheck()
    assert.equal(await page.getByRole('button', { name: '保存配置', exact: true }).isEnabled(), true)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'config-page-edited.png'), fullPage: true })
    screenshots.push('config-page-edited.png')
    await page.getByRole('button', { name: '保存配置', exact: true }).click()
    await page.getByText('配置已保存').waitFor({ timeout: 15000 })
    const saved = await snapshot()
    assert.equal(saved.limits.maxAutoConcurrent, 4)
    assert.equal(saved.limits.autoClaimEnabled, false)
    assert.equal(await page.locator('input[name="maxAutoConcurrent"]').inputValue(), '4')
    assert.equal(await page.locator('input[name="autoClaimEnabled"]').isChecked(), false)
    assert.equal(await page.getByRole('button', { name: '保存配置', exact: true }).isDisabled(), true)
    await page.getByRole('button', { name: '恢复默认', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '恢复当前团体默认配置' })
    await dialog.waitFor({ timeout: 10000 })
    await dialog.getByRole('button', { name: '恢复默认', exact: true }).click()
    await page.getByText('已恢复当前团体的默认配置').waitFor({ timeout: 15000 })
    const restored = await snapshot()
    assert.equal(restored.limits.maxAutoConcurrent, 2)
    assert.equal(restored.limits.autoClaimEnabled, true)
    assert.equal(await page.locator('input[name="maxAutoConcurrent"]').inputValue(), '2')
    assert.equal(await page.locator('input[name="autoClaimEnabled"]').isChecked(), true)
    await page.waitForTimeout(300)
    const switchDebug = await page.evaluate(() => [...document.querySelectorAll('input.sm-switch')].map(el => ({
      name: el.name,
      checked: el.checked,
      disabled: el.disabled,
      focused: document.activeElement === el,
      opacity: getComputedStyle(el).opacity,
      background: getComputedStyle(el).backgroundColor,
      thumb: getComputedStyle(el, '::after').transform,
    })))
    await page.screenshot({ path: join(EVIDENCE_DIR, 'config-page.png'), fullPage: true })
    screenshots.push('config-page.png')
    return {
      saved: { maxAutoConcurrent: saved.limits.maxAutoConcurrent, autoClaimEnabled: saved.limits.autoClaimEnabled },
      restored: { maxAutoConcurrent: restored.limits.maxAutoConcurrent, autoClaimEnabled: restored.limits.autoClaimEnabled },
      envWarningVisible: true,
      sectionNavigationVerified: true,
      switchDebug,
      consoleErrors, pageErrors, failedRequests,
    }
  })

  await step('the configuration page remains usable at a 390px viewport without horizontal overflow', async () => {
    const page = browser.contexts()[0].pages()[0]
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByText('当前团体配置').waitFor({ timeout: 15000 })
    await page.waitForTimeout(300)
    const metrics = await page.evaluate(() => {
      const root = document.querySelector('.sm-root')
      return {
        innerWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClientWidth: root?.clientWidth ?? null,
        rootScrollWidth: root?.scrollWidth ?? null,
        sections: [...document.querySelectorAll('.sm-config-side-panel, .sm-config-main-card')].map(section => {
          const rect = section.getBoundingClientRect()
          return { left: rect.left, right: rect.right, width: rect.width }
        }),
      }
    })
    assert.equal(metrics.innerWidth, 390)
    assert.ok(metrics.documentScrollWidth <= metrics.innerWidth, `document overflows: ${metrics.documentScrollWidth}`)
    assert.ok(metrics.bodyScrollWidth <= metrics.innerWidth, `body overflows: ${metrics.bodyScrollWidth}`)
    assert.ok(metrics.rootScrollWidth <= metrics.rootClientWidth + 1, 'Matrix panel scrolls horizontally')
    assert.ok(metrics.sections.length >= 2)
    for (const section of metrics.sections) {
      assert.ok(section.left >= -1 && section.right <= metrics.innerWidth + 1, `config section outside viewport: ${JSON.stringify(section)}`)
    }
    await page.screenshot({ path: join(EVIDENCE_DIR, 'config-page-mobile.png'), fullPage: true })
    screenshots.push('config-page-mobile.png')
    return { metrics, screenshot: 'config-page-mobile.png' }
  })

  assert.deepEqual(consoleErrors, [])
  assert.deepEqual(pageErrors, [])
  assert.deepEqual(failedRequests, [])
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    isolatedHomeUsed: HOME.includes('.config-acceptance-home'),
    note: 'Real isolated DSH Host+Web and Chromium. The owner page opened the 配置 tab, edited maxAutoConcurrent and autoClaimEnabled, saved through limits.update, then restored defaults through limits.reset. The page also passed a 390px viewport overflow check. Host environment variables disabled scans in this isolated run, and the page surfaced that warning.',
    steps,
    screenshots,
  }, null, 2)}\n`)
  console.log('\nCONFIG ACCEPTANCE PASS')
} catch (error) {
  console.error('\nCONFIG ACCEPTANCE FAIL:', error?.stack ?? error)
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({ ok: false, at: new Date().toISOString(), version: VERSION, steps, error: error?.stack ?? String(error), screenshots }, null, 2)}\n`).catch(() => {})
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  await stopServer(server).catch(() => {})
  await rm(HOME, { recursive: true, force: true }).catch(() => {})
}
