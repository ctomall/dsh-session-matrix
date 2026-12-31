import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.split-acceptance-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-split'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/split-acceptance.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-split-${Date.now()}-${++opSeq}`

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

async function waitFor(label, predicate, timeoutMs = 30000) {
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

  let seatP, seatF, seatB, seatR
  let primarySession, workerFront, workerBack, reviewerSession
  await step('create primary, two workers and a review seat with real isolated sessions', async () => {
    const created = []
    for (let index = 0; index < 4; index += 1) {
      const session = await helper('/sessions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      created.push(session.sessionId)
    }
    ;[primarySession, workerFront, workerBack, reviewerSession] = created
    await command('matrix.create', { name: '任务拆分验收' })
    seatP = (await command('seat.create', { label: '主控' })).seatId
    seatF = (await command('seat.create', { label: '前端' })).seatId
    seatB = (await command('seat.create', { label: '后端' })).seatId
    seatR = (await command('seat.create', { label: '审查' })).seatId
    let snap = await snapshot()
    for (const [seatId, sessionId] of [[seatP, primarySession], [seatF, workerFront], [seatB, workerBack], [seatR, reviewerSession]]) {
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
    return { sessions: created, primary: seatP, front: seatF, back: seatB, reviewer: seatR }
  })

  let parentId
  let dependentId
  let childIds = []
  await step('owner splits an assigned parent into two dispatched subtasks and the parent becomes a container', async () => {
    const seats = (await snapshot()).seats
    const frontSeat = seats.find(item => item.id === seatF)
    const parent = await command('task.create', {
      title: '父任务：真实拆分验收', description: 'Split into two independently reviewed subtasks.',
      seatId: seatF,
    }, { matrixRevision: (await snapshot()).matrix.revision, bindingEpoch: frontSeat.bindingEpoch })
    parentId = parent.taskId
    const split = await command('task.split', {
      taskId: parentId,
      subtasks: [
        { title: '前端：拆分验收一', description: 'First real split subtask.', seatId: seatF },
        { title: '后端：拆分验收二', description: 'Second real split subtask.', seatId: seatB },
      ],
    })
    assert.equal(split.taskId, parentId)
    assert.equal(split.subtasks.length, 2)
    assert.ok(split.subtasks.every(item => item.dispatch?.ok), JSON.stringify(split.subtasks))
    assert.equal(split.supersededAssignments.length, 1)
    childIds = split.subtasks.map(item => item.taskId)
    const snap = await snapshot()
    const parentTask = snap.tasks.find(item => item.id === parentId)
    const children = snap.tasks.filter(item => item.parentTaskId === parentId)
    assert.ok(parentTask.splitAt)
    assert.equal(parentTask.splitBy, 'owner')
    assert.equal(parentTask.assignments.filter(item => !item.supersededAt).length, 0)
    assert.equal(children.length, 2)
    assert.deepEqual(children.map(item => item.subtaskOrder), [1, 2])
    assert.ok(children.every(item => item.assignments.some(assignment => !assignment.supersededAt)))
    const dependent = await command('task.create', {
      title: '依赖验收：父任务完成后自动领取', description: 'Waits for the split parent to complete.',
      dependencies: [parentId],
    })
    dependentId = dependent.taskId
    const afterDependent = (await snapshot()).tasks.find(item => item.id === dependentId)
    assert.equal(afterDependent.assignments.length, 0)
    return { parentId, childIds, split: split.subtasks.map(item => ({ taskId: item.taskId, seatId: item.seatId, messageId: item.dispatch.messageId })), dependentId }
  })

  await step('both workers report review, the Host wakes the review seat, and reviewer acceptance completes the parent', async () => {
    const splitSnap = await snapshot()
    const childMessages = []
    for (const subtask of splitSnap.tasks.filter(item => item.parentTaskId === parentId)) {
      const assignment = subtask.assignments.find(item => !item.supersededAt)
      assert.ok(assignment, 'each subtask should have an active assignment')
      childMessages.push({ taskId: subtask.id, messageId: assignment.messageId })
    }
    await waitFor('subtask dispatch messages end', async () => {
      const snap = await snapshot()
      return childMessages.every(item => {
        const message = snap.messages.find(entry => entry.id === item.messageId)
        return message && ['ended', 'replied', 'cancelled', 'failed'].includes(message.status)
      })
    })
    const workerSessions = new Map([[seatF, workerFront], [seatB, workerBack]])
    for (const item of childMessages) {
      const snap = await snapshot()
      const task = snap.tasks.find(entry => entry.id === item.taskId)
      const assignment = task.assignments.find(entry => !entry.supersededAt)
      const sessionId = workerSessions.get(assignment.seatId) ?? (seatF === assignment.seatId ? workerFront : workerBack)
      await helper(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[[task_report {"taskId":"${task.id}","status":"review","report":"子任务已完成，提交评审。"}]]` }),
      })
    }
    const completed = await waitFor('both subtasks accepted and parent completed', async () => {
      const snap = await snapshot()
      const parentTask = snap.tasks.find(item => item.id === parentId)
      const children = snap.tasks.filter(item => item.parentTaskId === parentId)
      return parentTask?.acceptance === 'accepted'
        && parentTask.acceptedBy === 'subtasks'
        && children.every(item => item.acceptance === 'accepted' && item.acceptedBy === 'reviewer')
        ? { snap, parentTask, children }
        : null
    }, 45000)
    const notices = completed.snap.messages.filter(message =>
      message.origin === 'agent' && message.targetSeatId === seatR && message.text?.startsWith('[自动评审]'))
    assert.ok(notices.length >= 2, 'expected an automatic review notice for each subtask')
    return {
      subtasks: completed.children.map(item => ({ taskId: item.id, acceptance: item.acceptance, acceptedBy: item.acceptedBy, version: item.version })),
      parentStatus: completed.parentTask.status,
      parentAcceptance: completed.parentTask.acceptance,
      parentAcceptedBy: completed.parentTask.acceptedBy,
      reviewNotices: notices.map(item => item.id),
    }
  })

  await step('parent completion unlocks the dependent task and the Host auto-claims it', async () => {
    const claimed = await waitFor('dependent task auto-claim after parent completion', async () => {
      const snap = await snapshot()
      const task = snap.tasks.find(item => item.id === dependentId)
      return task?.assignments.some(assignment => !assignment.supersededAt && assignment.claimedBy === 'auto') ? task : null
    }, 30000)
    assert.equal(claimed.status, 'in_progress')
    const active = claimed.assignments.find(assignment => !assignment.supersededAt)
    return { dependentId, status: claimed.status, seatId: active.seatId, claimedBy: active.claimedBy }
  })

  await step('the primary splits a top-level task through matrix_task and replaces its active assignment', async () => {
    const seats = (await snapshot()).seats
    const frontSeat = seats.find(item => item.id === seatF)
    const parent = await command('task.create', {
      title: '主控拆分：父任务', description: 'Agent-tool split acceptance.',
      seatId: seatF,
    }, { bindingEpoch: frontSeat.bindingEpoch })
    await helper(`/sessions/${encodeURIComponent(primarySession)}/prompt`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: `[[task_split {"taskId":"${parent.taskId}","subtasks":[{"title":"主控拆出的后端子任务","seatId":"${seatB}"},{"title":"主控拆出的未分派子任务"}]}]]`,
      }),
    })
    const split = await waitFor('primary matrix_task split', async () => {
      const snap = await snapshot()
      const current = snap.tasks.find(item => item.id === parent.taskId)
      const children = snap.tasks.filter(item => item.parentTaskId === parent.taskId)
      return current?.splitBy === 'agent' && children.length === 2 ? { current, children } : null
    }, 30000)
    assert.equal(split.current.assignments.filter(item => !item.supersededAt).length, 0)
    const dispatchedChild = split.children.find(item => item.title === '主控拆出的后端子任务')
    assert.ok(dispatchedChild, 'expected the dispatched child task')
    assert.ok(dispatchedChild.assignments.some(item => !item.supersededAt && item.seatId === seatB))
    return {
      parentId: parent.taskId,
      splitBy: split.current.splitBy,
      children: split.children.map(item => ({
        taskId: item.id, title: item.title, parentTaskId: item.parentTaskId,
        subtaskOrder: item.subtaskOrder,
        activeSeatId: item.assignments.find(assignment => !assignment.supersededAt)?.seatId ?? null,
      })),
    }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    version: VERSION,
    tarball: TARBALL,
    isolatedHomeUsed: HOME.includes('.split-acceptance-home'),
    note: 'Real isolated DSH Host+Web with automatic claiming and review enabled. Owner split a task into two dispatched subtasks; the Host auto-notified the review seat for each review, the deterministic test reviewer accepted, the parent completed by subtask rollup, and a dependent task was auto-claimed. The primary then split another task through matrix_task action=split.',
    steps,
  }, null, 2)}\n`)
  console.log('\nSPLIT ACCEPTANCE PASS')
} catch (error) {
  console.error('\nSPLIT ACCEPTANCE FAIL:', error?.stack ?? error)
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({ ok: false, at: new Date().toISOString(), version: VERSION, steps, error: error?.stack ?? String(error) }, null, 2)}\n`).catch(() => {})
  process.exitCode = 1
} finally {
  await stopServer(server)
  // Keep the isolated home for diagnosis; it contains only test sessions.
}
