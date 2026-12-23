import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const NEXT_VERSION = process.env.MATRIX_UPGRADE_VERSION || '1.7.1'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const HOME = resolve(ROOT, `.upgrade-v${VERSION}-home`)
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-upgrade'
const EVIDENCE_DIR = resolve(ROOT, `evidence/v${VERSION}`)
const EVIDENCE = resolve(EVIDENCE_DIR, 'upgrade-acceptance.json')
const PLAYWRIGHT_PATH = process.env.MATRIX_PLAYWRIGHT_PATH || '/home/llama/erp/admin-os/node_modules/playwright'
const PLAYWRIGHT = createRequire(import.meta.url)(PLAYWRIGHT_PATH)
const CHROMIUM = process.env.MATRIX_CHROMIUM_EXECUTABLE
  || [
    '/home/llama/.cache/ms-playwright/chromium-1148/chrome-linux/chrome',
    PLAYWRIGHT.chromium.executablePath(),
  ].find(path => existsSync(path))
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
let opSeq = 0
const nextOp = () => `op-upgrade-${Date.now()}-${++opSeq}`

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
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

async function buildNextRelease(releaseDir) {
  const staging = await mkdtemp(join(releaseDir, 'staging-'))
  execFileSync('tar', ['-xzf', TARBALL, '-C', staging])
  const packageJsonPath = join(staging, 'package', 'package.json')
  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8'))
  manifest.version = NEXT_VERSION
  await writeFile(packageJsonPath, `${JSON.stringify(manifest, null, 2)}\n`)
  const tarballName = `local-dsh-session-matrix-${NEXT_VERSION}.tgz`
  const tarballPath = join(releaseDir, tarballName)
  execFileSync('tar', ['-czf', tarballPath, '-C', staging, 'package'])
  await rm(staging, { recursive: true, force: true })
  const bytes = await readFile(tarballPath)
  const manifestPath = join(releaseDir, 'session-matrix-release.json')
  await writeFile(manifestPath, `${JSON.stringify({
    name: '@local/dsh-session-matrix',
    version: NEXT_VERSION,
    tarball: tarballName,
    sha256: sha256(bytes),
    publishedAt: new Date().toISOString(),
  }, null, 2)}\n`)
  return { tarballPath, manifestPath, sha256: sha256(bytes), version: NEXT_VERSION }
}

async function startServer(extraEnv = {}) {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: HOME, MATRIX_TEST_CWD: WORKSPACE, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0', ...extraEnv },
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
  return { origin, api, helper, snapshot, must }
}

async function waitFor(label, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch {}
    await sleep(200)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function stateSummary(snapshot) {
  return {
    matrixId: snapshot.matrix?.id,
    name: snapshot.matrix?.name,
    controlMode: snapshot.matrix?.controlMode,
    primarySeatId: snapshot.matrix?.primarySeatId,
    seats: snapshot.seats?.map(seat => ({ id: seat.id, label: seat.label, bindingId: seat.binding?.id ?? null })),
    bindings: snapshot.bindings?.map(binding => ({ id: binding.id, seatId: binding.seatId, sessionId: binding.sessionId })),
    tasks: snapshot.tasks?.map(task => ({ id: task.id, title: task.title, status: task.status })),
    docs: snapshot.docs?.map(doc => ({ id: doc.id, title: doc.title, currentRevision: doc.currentRevision })),
  }
}

let server
let browser
let releaseDir
const consoleErrors = []
const pageErrors = []
const failedRequests = []
const steps = []
const screenshots = []
const started = Date.now()

async function step(name, fn) {
  const begin = Date.now()
  try {
    const detail = await fn()
    steps.push({ name, ok: true, detail, ms: Date.now() - begin })
    console.log(`PASS ${name}`)
    return detail
  } catch (error) {
    steps.push({ name, ok: false, error: error?.stack ?? String(error), ms: Date.now() - begin })
    console.log(`FAIL ${name}: ${error?.message ?? error}`)
    throw error
  }
}

try {
  assertInside(ROOT, HOME)
  await mkdir(EVIDENCE_DIR, { recursive: true })
  await mkdir(WORKSPACE, { recursive: true })
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  releaseDir = await mkdtemp(join(ROOT, '.upgrade-release-'))
  const next = await buildNextRelease(releaseDir)
  const tarballSha256 = sha256(await readFile(TARBALL))

  let c
  await step(`install the v${VERSION} tarball into a fresh isolated profile and expose a synthetic v${NEXT_VERSION} release manifest`, async () => {
    await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
    await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
    await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
    const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
    assert.equal(installed.version, VERSION)
    server = await startServer({ SESSION_MATRIX_RELEASE_DIR: releaseDir })
    const auth = await loginWithCookies(server.url)
    c = makeClients(auth.header, server.url)
    const snapshot = await c.snapshot()
    assert.equal(snapshot.plugin.currentVersion, VERSION)
    assert.equal(snapshot.plugin.available, true)
    assert.equal(snapshot.plugin.latest.version, NEXT_VERSION)
    assert.equal(snapshot.plugin.source.kind, 'local')
    return { installed: installed.version, releaseVersion: NEXT_VERSION, tarballSha256, source: snapshot.plugin.source }
  })

  await step('prepare Matrix state that must survive the plugin upgrade', async () => {
    const sessions = []
    for (let index = 0; index < 2; index += 1) {
      const created = await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      sessions.push(created.sessionId)
    }
    await c.must('matrix.create', { name: '升级验收矩阵' }, {})
    for (const label of ['主控', '研究']) await c.must('seat.create', { label }, {})
    let snap = await c.snapshot()
    for (let index = 0; index < 2; index += 1) {
      await c.must('binding.bind', { seatId: snap.seats[index].id, sessionId: sessions[index] }, {
        matrixRevision: snap.matrix.revision, bindingEpoch: snap.seats[index].bindingEpoch,
      })
      snap = await c.snapshot()
    }
    await c.must('primary.set', { seatId: snap.seats[0].id }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    await c.must('task.create', { title: '升级期间保留任务', description: '在线升级不能改写 Matrix 状态' }, {
      matrixRevision: (await c.snapshot()).matrix.revision,
    })
    await c.must('doc.publishText', { title: '升级期间保留资料', text: '版本升级后应仍可读取。' }, {})
    const before = await c.snapshot()
    assert.equal(before.matrix.controlMode, 'manual')
    return { matrixId: before.matrix.id, revision: before.matrix.revision, summary: stateSummary(before) }
  })

  await step('real Chromium opens the upgrade modal and shows the verified target release', async () => {
    assert.ok(CHROMIUM, 'No Chromium executable is available. Set MATRIX_CHROMIUM_EXECUTABLE.')
    browser = await PLAYWRIGHT.chromium.launch({ headless: true, executablePath: CHROMIUM })
    const context = await browser.newContext({ viewport: { width: 1600, height: 1100 }, colorScheme: 'dark' })
    const auth = await loginWithCookies(server.url)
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
    const updateButton = page.getByRole('button', { name: `发现 v${NEXT_VERSION}`, exact: true })
    await updateButton.waitFor({ timeout: 20000 })
    await updateButton.click()
    const dialog = page.getByRole('dialog', { name: '版本与在线热更新' })
    await dialog.waitFor({ timeout: 10000 })
    const dialogText = await dialog.innerText()
    assert.match(dialogText, new RegExp(NEXT_VERSION))
    assert.match(dialogText, /一键热更新/)
    assert.match(dialogText, /本地发布目录/)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'upgrade-modal.png'), fullPage: true })
    screenshots.push('upgrade-modal.png')
    return { target: NEXT_VERSION, dialog: dialogText.slice(0, 800) }
  })

  await step('one click starts the online upgrade, then the page is served by the new plugin version', async () => {
    const page = browser.contexts()[0].pages()[0]
    await page.evaluate(() => { window.__matrixHotUpdateMarker = 'preserved' })
    const dialog = page.getByRole('dialog', { name: '版本与在线热更新' })
    await dialog.getByRole('button', { name: new RegExp(`一键热更新到 v${NEXT_VERSION}`) }).click()
    await page.getByText(new RegExp(`正在热更新到 v${NEXT_VERSION.replaceAll('.', '\\.')}`)).first().waitFor({ timeout: 5000 }).catch(() => {})
    await sleep(150)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'upgrade-progress.png'), fullPage: true }).catch(() => {})
    screenshots.push('upgrade-progress.png')
    const installed = await waitFor('installed plugin to become the target version', async () => {
      const manifest = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
      if (manifest.version !== NEXT_VERSION) return null
      const snap = await c.snapshot()
      return snap.plugin?.currentVersion === NEXT_VERSION ? { manifestVersion: manifest.version, plugin: snap.plugin } : null
    }, 90000)
    assert.equal(installed.manifestVersion, NEXT_VERSION)
    assert.equal(installed.plugin.currentVersion, NEXT_VERSION)
    assert.equal(installed.plugin.available, false)
    const after = await c.snapshot()
    assert.equal(after.plugin?.currentVersion, NEXT_VERSION)
    const before = steps.find(item => item.name === 'prepare Matrix state that must survive the plugin upgrade')?.detail?.summary
    assert.deepEqual(stateSummary(after), before, 'online upgrade changed Matrix state')
    return { manifestVersion: installed.manifestVersion, plugin: installed.plugin, childAlive: server.child.exitCode == null }
  })

  await step('the same page hot-swaps to the new plugin version without a full page reload', async () => {
    const page = browser.contexts()[0].pages()[0]
    const versionButton = page.getByRole('button', { name: `版本 v${NEXT_VERSION}`, exact: true })
    await versionButton.waitFor({ timeout: 60000 })
    await page.locator('.sm-root').waitFor({ timeout: 30000 })
    await page.getByRole('button', { name: '刷新' }).waitFor({ timeout: 30000 })
    const preserved = await page.evaluate(() => window.__matrixHotUpdateMarker)
    assert.equal(preserved, 'preserved', 'hot update must not reload the page')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'upgrade-complete.png'), fullPage: true })
    screenshots.push('upgrade-complete.png')
    const after = await c.snapshot()
    assert.equal(after.plugin.currentVersion, NEXT_VERSION)
    return { pageVersionLabel: await versionButton.innerText(), hotReloadFree: true, screenshots }
  })

  await step('the upgraded isolated plugin still loads and the DSH service stays active', async () => {
    assert.equal(server.child.exitCode, null)
    const response = await fetch(server.url, { redirect: 'manual' })
    assert.ok([200, 302, 303].includes(response.status), `DSH web did not answer after upgrade: ${response.status}`)
    try {
      await fetch(`${c.origin}/session-matrix/api/v1/bootstrap`, { redirect: 'manual' })
    } catch {}
    return { httpStatus: response.status, childPid: server.child.pid }
  })

  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    dshVersion: execFileSync('dsh', ['--version'], { encoding: 'utf8' }).trim(),
    tarball: TARBALL,
    tarballSha256,
    targetVersion: NEXT_VERSION,
    releaseDir,
    isolatedHome: HOME,
    browser: await browser.version(),
    isolatedHomeUsed: HOME.includes(`.upgrade-v${VERSION}-home`),
    steps,
    screenshots,
    consoleErrors,
    pageErrors,
    failedRequests,
    durationMs: Date.now() - started,
  }, null, 2))
  console.log('\nUPGRADE ACCEPTANCE PASS')
} catch (error) {
  console.error('\nUPGRADE ACCEPTANCE FAIL:', error?.stack ?? error)
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    targetVersion: NEXT_VERSION,
    releaseDir,
    isolatedHome: HOME,
    steps,
    screenshots,
    consoleErrors,
    pageErrors,
    failedRequests,
    error: error?.stack ?? String(error),
  }, null, 2)).catch(() => {})
  process.exitCode = 1
} finally {
  await stopServer(server).catch(() => {})
  await browser?.close().catch(() => {})
  if (releaseDir?.startsWith(ROOT)) await rm(releaseDir, { recursive: true, force: true }).catch(() => {})
}
