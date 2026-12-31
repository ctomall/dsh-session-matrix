import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.package-smoke-home')
const VERSION = process.env.MATRIX_VERSION || JSON.parse(await readFile(resolve(ROOT, 'plugin/package.json'), 'utf8')).version
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/package-smoke.json`)
const DSH_VERSION = process.env.DSH_VERSION || (spawnSync('dsh', ['--version'], { encoding: 'utf8' }).stdout || '').trim() || 'unknown'
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

function assertInside(parent, child) {
  if (!resolve(child).startsWith(`${resolve(parent)}/`)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

function runCli(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, { cwd: ROOT, env: { ...process.env, DSH_HOME: HOME }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolvePromise() : reject(new Error(`dsh ${args.join(' ')} failed: ${stderr}`)))
  })
}

async function startServer() {
  const child = spawn('dsh', ['--profile', 'pkg-smoke', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT, env: { ...process.env, DSH_HOME: HOME, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let url = null, text = '', stderr = ''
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

let server = null
try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(HOME, { recursive: true })
  await runCli(['--profile', 'pkg-smoke', '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', 'pkg-smoke', 'add', TARBALL])
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', 'pkg-smoke', 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
  server = await startServer()
  const login = await fetch(server.url, { redirect: 'manual' })
  const cookies = login.headers.getSetCookie?.() ?? []
  assert.ok(cookies.length > 0, 'login cookie missing')
  const cookie = cookies.map(item => item.split(';')[0]).join('; ')
  const origin = new URL(server.url).origin
  const response = await fetch(`${origin}/session-matrix/api/v1/bootstrap`, { headers: { cookie } })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.snapshot.matrix, null)
  const page = await (await fetch(origin, { headers: { cookie } })).text()
  assert.match(page, /@local\/dsh-session-matrix\/client\.js/)
  const modulePath = /plugins\/\?\?[^"'<>]*@local\/dsh-session-matrix\/client\.js[^"'<>]*/.exec(page)?.[0]?.replaceAll('&amp;', '&')
  assert.ok(modulePath, 'client module URL missing from page')
  const bundle = await fetch(`${origin}/${modulePath}`, { headers: { cookie } })
  assert.equal(bundle.status, 200)
  const bundleText = await bundle.text()
  assert.match(bundleText, /Session Matrix/)
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true, at: new Date().toISOString(), dshVersion: DSH_VERSION,
    tarball: TARBALL,
    verified: ['fresh isolated DSH_HOME', `v${VERSION} tarball installed package version ${VERSION}`, 'ws and zod resolved', 'Host entry activated without warnings', 'owner bootstrap returned 200', 'client module is present in the page and served'],
    notVerified: ['production profile installation'],
  }, null, 2))
  console.log('PACKAGE SMOKE PASS')
  await stopServer(server)
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await stopServer(server) } catch {}
  await writeFile(EVIDENCE, JSON.stringify({ ok: false, error: error.stack ?? String(error), at: new Date().toISOString() }, null, 2))
  console.log('PACKAGE SMOKE FAIL', error.message)
  process.exitCode = 1
}
