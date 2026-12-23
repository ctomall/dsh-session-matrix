import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.rollback-smoke-home')
const PROFILE = 'matrix-rollback'
const VERSION = process.env.MATRIX_VERSION || '1.2.7'
const PREVIOUS_VERSION = process.env.MATRIX_PREVIOUS_VERSION || '1.2.6'
const NEW_TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const OLD_TARBALL = process.env.MATRIX_PREVIOUS_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${PREVIOUS_VERSION}.tgz`)
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/rollback-smoke.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

function runCli(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, {
      cwd: ROOT, env: { ...process.env, DSH_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolvePromise() : reject(new Error(`dsh ${args.join(' ')} failed: ${stderr}`)))
  })
}

async function installedVersion() {
  const manifest = JSON.parse(await readFile(join(
    HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json',
  ), 'utf8'))
  return manifest.version
}

async function startServer() {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT, env: { ...process.env, DSH_HOME: HOME, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let url = null
  let text = ''
  let stderr = ''
  child.stdout.on('data', chunk => {
    text += chunk
    const match = /dsh web: (http:\/\/\S+)/.exec(text)
    if (match && !url) url = match[1]
  })
  child.stderr.on('data', chunk => { stderr += chunk })
  const deadline = Date.now() + 30000
  while (!url) {
    if (child.exitCode != null) throw new Error(`DSH exited before serving: ${stderr}`)
    if (Date.now() > deadline) throw new Error('Timed out waiting for DSH web')
    await sleep(100)
  }
  if (/did not activate/.test(stderr)) throw new Error(`plugin activation warning: ${stderr}`)
  return { child, url }
}

async function stopServer(server) {
  if (!server?.child || server.child.exitCode != null) return
  await new Promise(resolvePromise => {
    const timer = setTimeout(() => { try { server.child.kill('SIGKILL') } catch {} }, 5000)
    server.child.once('exit', () => { clearTimeout(timer); resolvePromise() })
    server.child.kill('SIGTERM')
  })
}

async function login(server) {
  const response = await fetch(server.url, { redirect: 'manual' })
  const cookies = response.headers.getSetCookie?.() ?? []
  if (!cookies.length) throw new Error('DSH login did not set a session cookie')
  return cookies.map(value => value.split(';')[0]).join('; ')
}

let server = null
try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(HOME, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', NEW_TARBALL])
  const installedNew = await installedVersion()
  assert.equal(installedNew, VERSION)
  server = await startServer()
  let cookie = await login(server)
  let origin = new URL(server.url).origin
  const matrixName = `Rollback smoke ${Date.now()}`
  const created = await fetch(`${origin}/session-matrix/api/v1/commands`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      protocol: 1,
      operationId: `op-rollback-create-${Date.now()}`,
      matrixId: null,
      command: 'matrix.create',
      expected: {},
      payload: { name: matrixName },
    }),
  })
  assert.equal(created.status, 200)
  assert.equal((await created.json()).ok, true)
  await stopServer(server)
  server = null

  await runCli(['plugin', '--profile', PROFILE, 'remove', '@local/dsh-session-matrix'])
  await runCli(['plugin', '--profile', PROFILE, 'add', OLD_TARBALL])
  const installedRollback = await installedVersion()
  assert.equal(installedRollback, PREVIOUS_VERSION)
  server = await startServer()
  cookie = await login(server)
  origin = new URL(server.url).origin
  const bootstrap = await fetch(`${origin}/session-matrix/api/v1/bootstrap`, { headers: { cookie } })
  assert.equal(bootstrap.status, 200)
  const body = await bootstrap.json()
  assert.equal(body.ok, true)
  assert.equal(body.snapshot.matrix.name, matrixName)
  await stopServer(server)
  server = null
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    dshVersion: '0.3.0-rc.2',
    installedNew,
    installedAfterRollback: installedRollback,
    retainedMatrixName: body.snapshot.matrix.name,
    note: `Isolated profile rollback: install ${VERSION}, create Matrix state, remove plugin, install preserved ${PREVIOUS_VERSION} tarball, restart, and read the same Matrix state. This verifies the code rollback path, not the safety semantics of the older rate-limit algorithm.`,
  }, null, 2))
  console.log('ROLLBACK SMOKE PASS')
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await stopServer(server) } catch {}
  await mkdir(dirname(EVIDENCE), { recursive: true }).catch(() => {})
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false, at: new Date().toISOString(), error: error.stack ?? String(error),
  }, null, 2)).catch(() => {})
  console.log('ROLLBACK SMOKE FAIL', error.message)
  process.exitCode = 1
}
