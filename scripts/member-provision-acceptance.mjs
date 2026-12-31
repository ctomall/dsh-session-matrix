import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.member-provision-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-member-provision'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/member-provision-acceptance.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const steps = []
let opSeq = 0
const nextOp = () => `op-member-provision-${Date.now()}-${++opSeq}`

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
      SESSION_MATRIX_AUTO_CLAIM: '0',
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

async function waitFor(label, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await sleep(150)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function eventRecords(body) {
  return (body?.events ?? []).map(record => record?.event ?? record)
}

function eventJson(event) {
  return JSON.stringify(event?.data ?? {})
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
  const bootstrap = async groupId => {
    const suffix = groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''
    const { response, body } = await api(`/bootstrap${suffix}`)
    if (!response.ok || !body?.ok) throw new Error(`bootstrap failed: ${response.status} ${JSON.stringify(body)}`)
    return body.snapshot
  }
  const command = async (groupId, name, payload = {}, expected = {}) => {
    let matrixId
    if (name !== 'group.create' && name !== 'group.list') {
      const snapshot = await bootstrap(groupId)
      matrixId = snapshot.matrix?.id
    }
    const envelope = {
      protocol: 1,
      operationId: nextOp(),
      groupId: groupId ?? undefined,
      matrixId,
      command: name,
      expected,
      payload,
    }
    const { response, body } = await api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    if (!response.ok || !body?.ok) {
      throw new Error(`${name} failed: ${response.status} ${JSON.stringify(body?.error ?? body)}`)
    }
    return { body, envelope }
  }
  const helperEvents = async sessionId => (await helper(`/sessions/${encodeURIComponent(sessionId)}/events`))
  const helperTools = async sessionId => (await helper(`/sessions/${encodeURIComponent(sessionId)}/tools`)).tools
  const promptSession = async (sessionId, text) => helper(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  })

  let groupId
  let primarySeatId
  let observerSeatId
  let primarySessionId
  let observerSessionId
  let newSeatId
  let newSessionId

  await step('prepare project workspace, isolated primary and observer sessions, and automatic Matrix', async () => {
    const workspace = (await helper('/workspaces', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: WORKSPACE, title: 'Member Provisioning Project' }),
    })).workspace
    assert.equal(resolve(workspace.path), WORKSPACE)
    const defaultModel = await helper('/default-model', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'matrix-test', model: 'scripted' }),
    })
    assert.equal(defaultModel.selection.provider, 'matrix-test')
    assert.equal(defaultModel.selection.model, 'scripted')

    const created = (await command(null, 'group.create', {
      name: '主控创建成员验收', projectPath: WORKSPACE, seatLabels: ['主控', '观察'],
    })).body.result
    groupId = created.groupId
    let snap = await bootstrap(groupId)
    primarySeatId = snap.seats.find(seat => seat.label === '主控').id
    observerSeatId = snap.seats.find(seat => seat.label === '观察').id
    primarySessionId = (await helper('/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: WORKSPACE }),
    })).sessionId
    observerSessionId = (await helper('/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: WORKSPACE }),
    })).sessionId
    for (const [seatId, sessionId] of [[primarySeatId, primarySessionId], [observerSeatId, observerSessionId]]) {
      const seat = snap.seats.find(item => item.id === seatId)
      await command(groupId, 'binding.bind', { seatId, sessionId }, {
        matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch,
      })
      snap = await bootstrap(groupId)
    }
    await command(groupId, 'primary.set', { seatId: primarySeatId }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    snap = await bootstrap(groupId)
    await command(groupId, 'control.set', { mode: 'auto' }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    return {
      groupId,
      workspaceId: workspace.id,
      primarySeatId,
      observerSeatId,
      primarySessionId,
      observerSessionId,
      controlMode: (await bootstrap(groupId)).matrix.controlMode,
    }
  })

  await step('primary creates a new independent project session, binds it and keeps the preset persona in seat metadata', async () => {
    const persona = '你是资深前端工程师，负责界面实现、交互验证与可访问性检查。'
    await promptSession(primarySessionId, `请按任务需要创建成员：[[member_create ${JSON.stringify({
      label: '前端', persona, agentPreset: 'standard',
    })}]]`)
    const seat = await waitFor('primary-created seat and binding', async () => {
      const snap = await bootstrap(groupId)
      return snap.seats.find(item => item.label === '前端' && item.binding) ?? null
    })
    newSeatId = seat.id
    newSessionId = seat.binding.sessionId
    assert.equal(seat.createdBy, 'agent')
    assert.equal(seat.createdBySeatId, primarySeatId)
    assert.equal(seat.persona, persona)
    assert.equal(seat.agentPreset, 'standard')
    assert.equal(seat.binding.bindingEpoch, 1)

    const session = await waitFor('new DSH session listing', async () => {
      const current = (await helper('/sessions')).sessions
      return current.find(item => item.sessionId === newSessionId) ?? null
    })
    assert.equal(resolve(session.cwd), WORKSPACE)
    assert.equal(session.parentSessionId ?? null, null)
    assert.equal(session.origin ?? null, null)
    assert.equal(session.agentAvailable, true)

    const workspace = await waitFor('new session attached to the project workspace', async () => {
      const current = (await helper('/workspaces')).workspaces
        .find(item => resolve(item.path) === WORKSPACE)
      return current?.sessionIds?.includes(newSessionId) ? current : null
    })
    assert.ok(workspace.sessionIds.includes(newSessionId))

    const events = await waitFor('title event on the new session', async () => {
      const body = await helperEvents(newSessionId)
      const current = eventRecords(body)
      const titleEvent = current.find(event => event?.type === 'session/title')
      return titleEvent ? { titleEvent, header: body.header } : null
    })
    assert.equal(events.titleEvent.data.title, '前端')
    assert.equal(events.header?.agentPreset, 'standard')
    const currentEvents = eventRecords(await helperEvents(newSessionId))
    assert.equal(currentEvents.some(event => event?.type === 'developer/message'
      && event.data?.message?.source?.kind === 'matrix-persona'), false)
    const primaryEvents = eventRecords(await helperEvents(primarySessionId))
    const memberCall = primaryEvents.find(event => event?.type === 'tool/call'
      && event.data?.name === 'matrix_member')
    assert.ok(memberCall)
    const memberArgs = JSON.parse(memberCall.data.arguments)
    assert.equal(memberArgs.label, '前端')
    assert.equal(memberArgs.persona, persona)

    const tools = await waitFor('Matrix tools installed on the new session', async () => {
      const names = await helperTools(newSessionId)
      return ['matrix_state', 'matrix_send', 'matrix_doc', 'matrix_task', 'matrix_member'].every(name => names.includes(name))
        ? names
        : null
    })
    assert.ok(tools.includes('matrix_member'))
    return {
      seatId: newSeatId,
      sessionId: newSessionId,
      persona,
      agentPreset: seat.agentPreset,
      workspaceId: workspace.id,
      title: events.titleEvent.data.title,
      personaSource: 'seat-metadata+message-envelope',
      tools,
      sessionCount: (await helper('/sessions')).sessions.length,
    }
  })

  await step('a non-primary bound member cannot provision a session', async () => {
    const before = await bootstrap(groupId)
    const beforeSeats = before.seats.length
    await promptSession(observerSessionId, `[[member_create ${JSON.stringify({
      label: '越权成员', persona: '这个调用应该被拒绝。',
    })}]]`)
    const denial = await waitFor('non-primary provisioning denial', async () => {
      const records = eventRecords(await helperEvents(observerSessionId))
      const toolResult = records.find(event => event?.type === 'tool/result'
        && (eventJson(event).includes('Only the primary') || eventJson(event).includes('permission_denied')))
      const assistant = records.find(event => event?.type === 'assistant/message'
        && eventJson(event).includes('Only the primary'))
      return toolResult || assistant || null
    })
    const after = await bootstrap(groupId)
    assert.equal(after.seats.length, beforeSeats)
    assert.equal(after.seats.some(item => item.label === '越权成员'), false)
    return { denied: true, errorArea: denial.type, seatsUnchanged: after.seats.length }
  })

  await step('the new member receives a real Matrix task and reports through its installed tools', async () => {
    let snap = await bootstrap(groupId)
    const task = (await command(groupId, 'task.create', {
      title: '新成员任务', description: '验证主控创建的会话可接收任务并报告。',
    }, { matrixRevision: snap.matrix.revision })).body.result
    snap = await bootstrap(groupId)
    const seat = snap.seats.find(item => item.id === newSeatId)
    await command(groupId, 'task.dispatch', {
      taskId: task.taskId, seatId: newSeatId,
      text: `请处理并在完成后报告。[[task_report ${JSON.stringify({ taskId: task.taskId, status: 'review', report: '新成员任务已完成，提交评审。' })}]]`,
    }, { matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch })
    const reviewed = await waitFor('new member task report changes the task to review', async () => {
      const current = await bootstrap(groupId)
      const currentTask = current.tasks.find(item => item.id === task.taskId)
      return currentTask?.status === 'review' ? currentTask : null
    })
    const assignment = reviewed.assignments.find(item => !item.supersededAt)
    assert.equal(assignment?.seatId, newSeatId)
    const events = eventRecords(await helperEvents(newSessionId))
    const taskCall = events.find(event => event?.type === 'tool/call' && event.data?.name === 'matrix_task')
    assert.ok(taskCall)
    const taskArgs = JSON.parse(taskCall.data.arguments)
    assert.equal(taskArgs.action, 'report')
    assert.equal(taskArgs.status, 'review')
    return {
      taskId: task.taskId,
      status: reviewed.status,
      assignmentSeatId: assignment.seatId,
      toolCall: taskCall.data.name,
    }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  const result = {
    ok: true,
    version: VERSION,
    at: new Date().toISOString(),
    steps,
    primarySeatId,
    observerSeatId,
    primarySessionId,
    observerSessionId,
    newSeatId,
    newSessionId,
    workspace: WORKSPACE,
  }
  await writeFile(EVIDENCE, `${JSON.stringify(result, null, 2)}\n`)
  console.log('\nMEMBER PROVISION ACCEPTANCE PASS')
  console.log(JSON.stringify(result, null, 2))
} finally {
  await stopServer(server).catch(() => {})
}
