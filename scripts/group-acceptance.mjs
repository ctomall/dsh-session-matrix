import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.group-acceptance-home')
const WORKSPACE_A = resolve(HOME, 'workspace-a')
const WORKSPACE_B = resolve(HOME, 'workspace-b')
const WORKSPACE_C = resolve(HOME, 'workspace-c')
const PROFILE = 'matrix-group'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/group-acceptance.json`)

const steps = []
let opSeq = 0
const nextOp = () => `op-group-${Date.now()}-${++opSeq}`
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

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
      MATRIX_TEST_CWD: WORKSPACE_A,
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

async function login(webUrl) {
  const response = await fetch(webUrl, { redirect: 'manual' })
  const cookies = response.headers.getSetCookie?.() ?? []
  if (!cookies.length) throw new Error('DSH login did not set a session cookie')
  return cookies.map(cookie => cookie.split(';')[0]).join('; ')
}

function makeClients(cookie, webUrl) {
  const origin = new URL(webUrl).origin
  const api = async (path, options = {}) => {
    const response = await fetch(`${origin}/session-matrix/api/v1${path}`, {
      ...options,
      headers: { cookie, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    return { response, body }
  }
  const helper = async (path, options = {}) => {
    const response = await fetch(`${origin}/matrix-test/api/v1${path}`, {
      ...options,
      headers: { cookie, ...(options.headers ?? {}) },
    })
    let body = null
    try { body = await response.json() } catch {}
    if (!response.ok || !body?.ok) throw new Error(`helper ${path} failed: ${response.status} ${JSON.stringify(body)}`)
    return body
  }
  const bootstrap = async groupId => {
    const suffix = groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''
    const { response, body } = await api(`/bootstrap${suffix}`)
    if (!response.ok || !body?.ok) throw new Error(`bootstrap failed: ${response.status} ${JSON.stringify(body)}`)
    return body.snapshot
  }
  const command = async (groupId, name, payload = {}, expected = {}, operationId = nextOp()) => {
    let matrixId
    if (name !== 'group.create' && name !== 'group.list') {
      const snapshot = await bootstrap(groupId)
      matrixId = snapshot.matrix?.id
    }
    const envelope = {
      protocol: 1,
      operationId,
      groupId: groupId ?? undefined,
      matrixId,
      command: name,
      expected,
      payload,
    }
    const { response, body } = await api('/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(envelope),
    })
    return { status: response.status, body, envelope, operationId }
  }
  const must = async (groupId, name, payload, expected, operationId) => {
    const result = await command(groupId, name, payload, expected, operationId)
    if (!result.body?.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify(result.body?.error)}`)
    return result
  }
  const createSessions = async (cwd, count) => {
    const ids = []
    for (let index = 0; index < count; index++) {
      const result = await helper('/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cwd }),
      })
      ids.push(result.sessionId)
    }
    return ids
  }
  return { origin, api, helper, bootstrap, command, must, createSessions }
}

async function waitFor(label, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await sleep(120)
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

async function setupHome() {
  assertInside(ROOT, HOME)
  await rm(HOME, { recursive: true, force: true })
  await mkdir(WORKSPACE_A, { recursive: true })
  await mkdir(WORKSPACE_B, { recursive: true })
  await mkdir(WORKSPACE_C, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const profilePackage = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'package.json'), 'utf8'))
  assert.ok(profilePackage.dsh.profile.bundles.includes('@local/dsh-session-matrix'))
  assert.ok(profilePackage.dsh.profile.bundles.includes('@local/session-matrix-test-helper'))
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
}

let server
let c
try {
  await setupHome()
  server = await startServer()
  c = makeClients(await login(server.url), server.url)
  const workspaceSessions = { a: [], b: [] }
  const seatLabels = ['主控', '成员', '审查']
  let groupA
  let groupB
  let groupC

  await step('create two project groups with independent projects, matrices and initial seats', async () => {
    const createdA = await c.must(null, 'group.create', {
      name: 'Project A', projectPath: WORKSPACE_A, seatLabels,
      primaryLabel: '主控', reviewerLabel: '审查',
    }, {})
    const createdB = await c.must(null, 'group.create', {
      name: 'Project B', projectPath: WORKSPACE_B, seatLabels,
      primaryLabel: '主控', reviewerLabel: '审查',
    }, {})
    groupA = createdA.body.result
    groupB = createdB.body.result
    assert.ok(groupA.groupId && groupB.groupId && groupA.groupId !== groupB.groupId)
    assert.equal(groupA.seats.length, 3)
    assert.equal(groupB.seats.length, 3)
    const listed = await c.bootstrap(groupA.groupId)
    assert.equal(listed.groups.filter(group => group.projectPath !== null).length, 2)
    assert.equal(listed.group.projectPath, WORKSPACE_A)
    assert.equal((await c.bootstrap(groupB.groupId)).group.projectPath, WORKSPACE_B)
    return { groupA: groupA.groupId, groupB: groupB.groupId }
  })

  await step('bind only sessions from each group project directory', async () => {
    workspaceSessions.a = await c.createSessions(WORKSPACE_A, 3)
    workspaceSessions.b = await c.createSessions(WORKSPACE_B, 3)
    for (const [key, group, sessions] of [['a', groupA, workspaceSessions.a], ['b', groupB, workspaceSessions.b]]) {
      const initial = await c.bootstrap(group.groupId)
      assert.equal(initial.sessions.length, 3)
      for (let index = 0; index < 3; index++) {
        const snapshot = await c.bootstrap(group.groupId)
        const seat = snapshot.seats[index]
        await c.must(group.groupId, 'binding.bind', { seatId: seat.id, sessionId: sessions[index] }, {
          matrixRevision: snapshot.matrix.revision,
          bindingEpoch: seat.bindingEpoch,
        })
      }
    }
    const afterA = await c.bootstrap(groupA.groupId)
    const afterB = await c.bootstrap(groupB.groupId)
    assert.deepEqual(afterA.sessions.map(session => session.sessionId).sort(), workspaceSessions.a.slice().sort())
    assert.deepEqual(afterB.sessions.map(session => session.sessionId).sort(), workspaceSessions.b.slice().sort())
    assert.ok(afterA.seats.every(seat => seat.binding))
    assert.ok(afterB.seats.every(seat => seat.binding))
    const extra = (await c.must(groupA.groupId, 'seat.create', { label: '额外' }, {})).body.result.seatId
    const wrong = await c.command(groupA.groupId, 'binding.bind', { seatId: extra, sessionId: workspaceSessions.b[0] }, {
      matrixRevision: (await c.bootstrap(groupA.groupId)).matrix.revision,
      bindingEpoch: 0,
    })
    assert.equal(wrong.status, 409)
    assert.equal(wrong.body.error.code, 'session_already_bound')
    const unboundFromB = (await c.createSessions(WORKSPACE_B, 1))[0]
    const latest = await c.bootstrap(groupA.groupId)
    const mismatch = await c.command(groupA.groupId, 'binding.bind', { seatId: extra, sessionId: unboundFromB }, {
      matrixRevision: latest.matrix.revision,
      bindingEpoch: 0,
    })
    assert.equal(mismatch.status, 409)
    assert.equal(mismatch.body.error.code, 'session_project_mismatch')
    return { groupA: afterA.seats.length, groupB: afterB.seats.length, crossGroupRejected: true }
  })

  await step('tasks, documents and bootstrap data remain isolated by group', async () => {
    const docA = await c.must(groupA.groupId, 'doc.publishText', { title: 'A 项目资料', text: '只属于 Project A' }, {})
    const taskA = await c.must(groupA.groupId, 'task.create', { title: 'A 项目任务' }, {})
    const taskB = await c.must(groupB.groupId, 'task.create', { title: 'B 项目任务' }, {})
    const snapA = await c.bootstrap(groupA.groupId)
    const snapB = await c.bootstrap(groupB.groupId)
    assert.equal(snapA.docs.length, 1)
    assert.equal(snapA.docs[0].title, 'A 项目资料')
    assert.equal(snapB.docs.length, 0)
    assert.deepEqual(snapA.tasks.map(task => task.title), ['A 项目任务'])
    assert.deepEqual(snapB.tasks.map(task => task.title), ['B 项目任务'])
    assert.notEqual(taskA.body.result.taskId, taskB.body.result.taskId)
    return {
      groupA: { docs: snapA.docs.length, tasks: snapA.tasks.length },
      groupB: { docs: snapB.docs.length, tasks: snapB.tasks.length },
      docA: docA.body.result.docId,
    }
  })

  await step('automatic claim runs in each group with its own seats and budgets', async () => {
    for (const group of [groupA, groupB]) {
      const snapshot = await c.bootstrap(group.groupId)
      await c.must(group.groupId, 'control.set', { mode: 'auto' }, {
        matrixRevision: snapshot.matrix.revision,
        controlEpoch: snapshot.matrix.controlEpoch,
      })
    }
    await waitFor('both groups to have an auto-claimed task', async () => {
      const snapA = await c.bootstrap(groupA.groupId)
      const snapB = await c.bootstrap(groupB.groupId)
      const claimedA = snapA.tasks.find(task => task.title === 'A 项目任务')
      const claimedB = snapB.tasks.find(task => task.title === 'B 项目任务')
      return claimedA?.assignments?.some(assignment => !assignment.supersededAt && assignment.claimedBy === 'auto')
        && claimedB?.assignments?.some(assignment => !assignment.supersededAt && assignment.claimedBy === 'auto')
    }, 20000)
    const snapA = await c.bootstrap(groupA.groupId)
    const snapB = await c.bootstrap(groupB.groupId)
    assert.ok(snapA.messages.some(message => message.origin === 'agent' && message.text.includes('[自动领取]')))
    assert.ok(snapB.messages.some(message => message.origin === 'agent' && message.text.includes('[自动领取]')))
    return {
      groupA: snapA.tasks.find(task => task.title === 'A 项目任务').assignments[0],
      groupB: snapB.tasks.find(task => task.title === 'B 项目任务').assignments[0],
    }
  })

  await step('an empty third project group archives and restores without touching other groups', async () => {
    const created = await c.must(null, 'group.create', {
      name: 'Project C', projectPath: WORKSPACE_C, seatLabels: [],
    }, {})
    groupC = created.body.result
    const archived = await c.must(groupC.groupId, 'group.archive', { groupId: groupC.groupId }, {})
    assert.ok(archived.body.result.archivedAt)
    const blocked = await c.command(groupC.groupId, 'task.create', { title: '归档后不可创建' }, {})
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.code, 'group_archived')
    assert.equal((await c.bootstrap(groupA.groupId)).group.archivedAt, null)
    const restored = await c.must(groupC.groupId, 'group.restore', { groupId: groupC.groupId }, {})
    assert.equal(restored.body.result.archivedAt, null)
    const createdTask = await c.must(groupC.groupId, 'task.create', { title: '恢复后可创建' }, {})
    return { groupC: groupC.groupId, archived: true, restored: true, taskId: createdTask.body.result.taskId }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    dshVersion: '0.3.0-rc.2',
    tarball: TARBALL,
    note: 'Real DSH Host + Web multi-group acceptance in an isolated DSH_HOME with two project directories and an empty third project group. Production was not touched.',
    steps,
  }, null, 2)}\n`)
  console.log('GROUP ACCEPTANCE PASS')
  await stopServer(server)
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await stopServer(server) } catch {}
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, `${JSON.stringify({
    ok: false, at: new Date().toISOString(), error: error.stack ?? String(error), steps,
  }, null, 2)}\n`)
  console.log('GROUP ACCEPTANCE FAIL', error.message)
  console.log(`Isolated test home retained for diagnosis: ${HOME}`)
  process.exitCode = 1
}
