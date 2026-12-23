import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.auto-claim-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-auto-claim'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/auto-claim-acceptance.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-auto-claim-${Date.now()}-${++opSeq}`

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
    env: {
      ...process.env,
      DSH_HOME: HOME,
      MATRIX_TEST_CWD: WORKSPACE,
      SESSION_MATRIX_AUTO_CLAIM: '1',
      SESSION_MATRIX_AUTO_REVIEW: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let url = null
  let buffer = ''
  let stderr = ''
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

async function waitFor(label, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${label}`)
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

let server
try {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
  server = await startServer()
  const login = await fetch(server.url, { redirect: 'manual' })
  const cookie = (login.headers.getSetCookie?.() ?? []).map(raw => raw.split(';')[0]).join('; ')
  assert.ok(cookie, 'DSH login did not set a session cookie')
  const origin = new URL(server.url).origin
  const api = async (path, init = {}) => {
    const response = await fetch(`${origin}/session-matrix/api/v1${path}`, {
      ...init, headers: { cookie, ...(init.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    return { response, body }
  }
  const helper = async (path, init = {}) => {
    const response = await fetch(`${origin}/matrix-test/api/v1${path}`, {
      ...init, headers: { cookie, ...(init.headers ?? {}) },
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(`helper ${path} failed: ${response.status} ${JSON.stringify(body)}`)
    return body
  }
  const snapshot = async () => (await api('/bootstrap')).body.snapshot
  const command = async (name, payload = {}, expected = {}) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId: nextOp(), matrixId: snap.matrix?.id, command: name, expected, payload }
    const response = await fetch(`${origin}/session-matrix/api/v1/commands`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.ok) throw new Error(`${name} failed: ${response.status} ${JSON.stringify(body)}`)
    return { body, envelope, operationId: envelope.operationId }
  }
  const must = (name, payload, expected) => command(name, payload, expected)

  let seatP, seatF, seatB, seatR
  await step('create isolated sessions, matrix, seats and bindings', async () => {
    const sessions = []
    for (let index = 0; index < 4; index += 1) {
      const created = await helper('/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      sessions.push(created.sessionId)
    }
    await must('matrix.create', { name: '自动领取验收' })
    seatP = (await must('seat.create', { label: '主控' })).body.result.seatId
    seatF = (await must('seat.create', { label: '前端' })).body.result.seatId
    seatB = (await must('seat.create', { label: '后端' })).body.result.seatId
    seatR = (await must('seat.create', { label: '审查' })).body.result.seatId
    await must('seat.create', { label: '占位' })
    let snap = await snapshot()
    for (const [seatId, sessionId] of [[seatP, sessions[0]], [seatF, sessions[1]], [seatB, sessions[2]], [seatR, sessions[3]]]) {
      const seat = snap.seats.find(seat => seat.id === seatId)
      await must('binding.bind', { seatId, sessionId }, {
        matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch,
      })
      snap = await snapshot()
    }
    await must('primary.set', { seatId: seatP }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    snap = await snapshot()
    await must('control.set', { mode: 'auto' }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    return { sessions, primary: seatP, front: seatF, backend: seatB, review: seatR }
  })

  let targetedTaskId
  let genericTaskId
  await step('idle members automatically claim targeted and generic unassigned tasks', async () => {
    const before = await snapshot()
    assert.equal(before.matrix.controlMode, 'auto')
    targetedTaskId = (await must('task.create', { title: '后端 P0：自动领取定向任务', description: 'targeted auto claim' })).body.result.taskId
    genericTaskId = (await must('task.create', { title: '通用自动领取任务', description: 'generic auto claim' })).body.result.taskId
    const claimed = await waitFor('automatic claims recorded', async () => {
      const snap = await snapshot()
      const targeted = snap.tasks.find(task => task.id === targetedTaskId)
      const generic = snap.tasks.find(task => task.id === genericTaskId)
      return targeted?.assignments.length === 1 && generic?.assignments.length === 1
        && targeted.status === 'in_progress' && generic.status === 'in_progress'
        && targeted.assignments[0].claimedBy === 'auto' && generic.assignments[0].claimedBy === 'auto'
        ? { snap, targeted, generic }
        : null
    }, 25000)
    assert.equal(claimed.targeted.assignments[0].seatId, seatB)
    assert.equal(claimed.generic.assignments[0].seatId, seatF)
    for (const task of [claimed.targeted, claimed.generic]) {
      assert.equal(task.status, 'in_progress')
      assert.equal(task.assignments[0].claimedBy, 'auto')
      const message = claimed.snap.messages.find(item => item.id === task.assignments[0].messageId)
      assert.ok(message)
      assert.equal(message.origin, 'agent')
      assert.equal(message.originSeatId, seatP)
      assert.equal(message.taskId, task.id)
      assert.match(message.text, /^\[自动领取\]/)
      const chain = claimed.snap.chains.find(item => item.id === message.chainId)
      assert.equal(chain.rootKind, 'agent')
    }
    await waitFor('automatic claim messages end', async () => {
      const snap = await snapshot()
      const ids = [claimed.targeted, claimed.generic].map(task => task.assignments[0].messageId)
      return ids.every(id => snap.messages.find(message => message.id === id)?.status === 'ended')
    }, 25000)
    return {
      targeted: { taskId: targetedTaskId, seatId: seatB },
      generic: { taskId: genericTaskId, seatId: seatF },
    }
  })

  await step('a dependent task waits for dependency acceptance before the idle review seat claims it', async () => {
    const base = await must('task.create', { title: '占位 前置任务', description: 'targeted to the unbound placeholder seat' })
    const dependent = await must('task.create', {
      title: '审查 P0：等待前置',
      description: 'should wait until the prerequisite is accepted',
      dependencies: [base.body.result.taskId],
    })
    const dependentId = dependent.body.result.taskId
    await sleep(6500)
    let snap = await snapshot()
    let dependentTask = snap.tasks.find(task => task.id === dependentId)
    assert.equal(dependentTask.assignments.length, 0)
    assert.equal(dependentTask.status, 'open')
    await must('task.accept', { taskId: base.body.result.taskId, version: base.body.result.version })
    const claimed = await waitFor('dependent task automatic claim', async () => {
      const current = await snapshot()
      const task = current.tasks.find(item => item.id === dependentId)
      return task?.assignments.length === 1 && task.status === 'in_progress' && task.assignments[0].claimedBy === 'auto'
        ? { snap: current, task }
        : null
    }, 25000)
    assert.equal(claimed.task.assignments[0].seatId, seatR)
    assert.equal(claimed.task.assignments[0].claimedBy, 'auto')
    assert.equal(claimed.task.status, 'in_progress')
    const baseTask = claimed.snap.tasks.find(task => task.id === base.body.result.taskId)
    assert.equal(baseTask.assignments.length, 0)
    return { baseTaskId: base.body.result.taskId, dependentTaskId: dependentId, seatId: seatR }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    isolatedHomeUsed: HOME.includes('.auto-claim-home'),
    note: 'Real isolated DSH Host+Web with test sessions. Automatic claiming was enabled via SESSION_MATRIX_AUTO_CLAIM=1; no member or primary agent was prompted directly. The Host scheduler created the task messages from the primary seat.',
    steps,
  }, null, 2)}\n`)
  console.log('\nAUTO-CLAIM ACCEPTANCE PASS')
} catch (error) {
  console.error('\nAUTO-CLAIM ACCEPTANCE FAIL:', error?.stack ?? error)
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({ ok: false, at: new Date().toISOString(), version: VERSION, steps, error: error?.stack ?? String(error) }, null, 2)}\n`).catch(() => {})
  process.exitCode = 1
} finally {
  await stopServer(server).catch(() => {})
  await rm(HOME, { recursive: true, force: true }).catch(() => {})
}
