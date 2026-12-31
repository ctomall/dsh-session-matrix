import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.auto-review-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-auto-review'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/auto-review-acceptance.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-auto-review-${Date.now()}-${++opSeq}`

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
    child.on('exit', code => {
      if (code === 0) resolvePromise()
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
      SESSION_MATRIX_AUTO_REVIEW: '1',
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

async function waitFor(label, predicate, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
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
    return body.result
  }

  let seatP, seatF, seatR
  let workerSession, reviewerSession
  await step('create primary, worker and review seats with real isolated sessions', async () => {
    const created = []
    for (let index = 0; index < 3; index += 1) {
      const session = await helper('/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      created.push(session.sessionId)
    }
    ;[workerSession, reviewerSession] = [created[1], created[2]]
    await command('matrix.create', { name: '自动评审验收' })
    seatP = (await command('seat.create', { label: '主控' })).seatId
    seatF = (await command('seat.create', { label: '前端' })).seatId
    seatR = (await command('seat.create', { label: '审查' })).seatId
    let snap = await snapshot()
    for (const [seatId, sessionId] of [[seatP, created[0]], [seatF, created[1]], [seatR, created[2]]]) {
      const seat = snap.seats.find(item => item.id === seatId)
      await command('binding.bind', { seatId, sessionId }, {
        matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch,
      })
      snap = await snapshot()
    }
    await command('primary.set', { seatId: seatP }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    snap = await snapshot()
    await command('reviewer.set', { seatId: seatR }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    snap = await snapshot()
    await command('control.set', { mode: 'auto' }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    return { sessions: created, primary: seatP, worker: seatF, reviewer: seatR, reviewerConfigured: true }
  })

  let prerequisiteId
  let dependentId
  await step('a worker submits review, the Host wakes the review seat, and the review seat confirms acceptance and completion', async () => {
    const seat = (await snapshot()).seats.find(item => item.id === seatF)
    const task = await command('task.create', {
      title: '前端 P0：自动评审流转', description: 'Real isolated task that enters review.',
      seatId: seatF,
    }, { matrixRevision: (await snapshot()).matrix.revision, bindingEpoch: seat.bindingEpoch })
    prerequisiteId = task.taskId
    const dispatchMessageId = task.messageId
    await waitFor('worker task dispatch message end', async () => {
      const snap = await snapshot()
      return snap.messages.find(message => message.id === dispatchMessageId)?.status === 'ended'
    })
    const prompt = await helper(`/sessions/${encodeURIComponent(workerSession)}/prompt`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `[[task_report {"taskId":"${task.taskId}","status":"review","report":"前端任务已完成，提交评审。"}]]` }),
    })
    assert.ok(prompt)
    const review = await waitFor('worker report sets review', async () => {
      const snap = await snapshot()
      const current = snap.tasks.find(item => item.id === task.taskId)
      return current?.status === 'review' ? current : null
    })
    assert.equal(review.status, 'review')
    const dependent = await command('task.create', {
      title: '审查 P0：复核自动评审结果', description: 'Targeted to the review seat and gated by acceptance.',
      dependencies: [prerequisiteId],
    })
    dependentId = dependent.taskId
    const accepted = await waitFor('review seat confirmation', async () => {
      const snap = await snapshot()
      const current = snap.tasks.find(item => item.id === prerequisiteId)
      return current?.acceptance === 'accepted' && current.acceptedBy === 'reviewer' && current.status === 'done'
        ? { snap, current }
        : null
    }, 30000)
    const reviewNotice = accepted.snap.messages.find(message =>
      message.origin === 'agent' && message.targetSeatId === seatR && message.text?.startsWith('[自动评审]'))
    assert.ok(reviewNotice, 'expected an automatic review message to the review seat')
    assert.equal(reviewNotice.originSeatId, seatP)
    assert.equal(reviewNotice.taskId, null)
    assert.equal(accepted.current.acceptedBySeatId, seatR)
    assert.equal(accepted.current.status, 'done')
    return {
      prerequisiteId, reservedReviewVersion: review.version,
      dependentId, acceptedBy: accepted.current.acceptedBy, completedStatus: accepted.current.status,
      reviewNoticeId: reviewNotice.id,
    }
  })

  await step('review-seat acceptance unlocks the dependent task through automatic claiming', async () => {
    const claimed = await waitFor('dependent automatic claim after acceptance', async () => {
      const snap = await snapshot()
      const current = snap.tasks.find(item => item.id === dependentId)
      return current?.assignments.length === 1 && current.assignments[0].claimedBy === 'auto'
        ? current
        : null
    })
    assert.equal(claimed.status, 'in_progress')
    assert.equal(claimed.assignments[0].seatId, seatR)
    return { dependentId, status: claimed.status, seatId: seatR, claimedBy: 'auto' }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    isolatedHomeUsed: HOME.includes('.auto-review-home'),
    note: 'Real isolated DSH Host+Web. The Host woke the review seat via its automatic review handoff; the deterministic test reviewer confirmed with matrix_task accept, and the Host then auto-claimed the dependent task. No human accepted the task.',
    steps,
  }, null, 2)}\n`)
  console.log('\nAUTO-REVIEW ACCEPTANCE PASS')
} catch (error) {
  console.error('\nAUTO-REVIEW ACCEPTANCE FAIL:', error?.stack ?? error)
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({ ok: false, at: new Date().toISOString(), version: VERSION, steps, error: error?.stack ?? String(error) }, null, 2)}\n`).catch(() => {})
  process.exitCode = 1
} finally {
  await stopServer(server).catch(() => {})
  await rm(HOME, { recursive: true, force: true }).catch(() => {})
}
