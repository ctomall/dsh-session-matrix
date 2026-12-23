import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = 'matrix-interrupt'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/dispatch-interruptions.json`)
const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
let opSeq = 0
const nextOp = () => `op-interrupt-${Date.now()}-${++opSeq}`
const scenarios = []
const activeServers = new Set()

function assertInside(parent, child) {
  const normalizedParent = `${resolve(parent)}${resolve(parent).endsWith('/') ? '' : '/'}`
  if (!resolve(child).startsWith(normalizedParent)) throw new Error(`Refusing to clean path outside workspace: ${child}`)
}

async function runCli(home, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('dsh', args, { cwd: ROOT, env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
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

async function prepareHome(home) {
  assertInside(ROOT, home)
  await rm(home, { recursive: true, force: true })
  await mkdir(join(home, 'workspace'), { recursive: true })
  await runCli(home, ['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(home, ['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(home, ['plugin', '--profile', PROFILE, 'add', HELPER])
  const installed = JSON.parse(await readFile(join(home, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
  return join(home, 'workspace')
}

async function startServer(home, workspace, extraEnv = {}) {
  const child = spawn('dsh', ['--profile', PROFILE, '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    cwd: ROOT,
    env: { ...process.env, DSH_HOME: home, MATRIX_TEST_CWD: workspace, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0', ...extraEnv },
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
  const server = { child, url, stderr }
  activeServers.add(server)
  child.once('exit', () => activeServers.delete(server))
  return server
}

async function stopServer(server, hard = false) {
  if (!server?.child || server.child.exitCode != null) return
  await new Promise(resolvePromise => {
    const timer = setTimeout(() => { try { server.child.kill('SIGKILL') } catch {} }, 5000)
    server.child.once('exit', () => { clearTimeout(timer); resolvePromise() })
    server.child.kill(hard ? 'SIGKILL' : 'SIGTERM')
  })
}

async function login(server) {
  const response = await fetch(server.url, { redirect: 'manual' })
  const cookies = response.headers.getSetCookie?.() ?? []
  if (!cookies.length) throw new Error('DSH login did not set a session cookie')
  return cookies.map(value => value.split(';')[0]).join('; ')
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
  const command = async (name, payload = {}, expected = {}) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId: nextOp(), matrixId: snap.matrix?.id, command: name, expected, payload }
    const { response, body } = await api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    return { status: response.status, body }
  }
  const must = async (name, payload, expected) => {
    const result = await command(name, payload, expected)
    if (!result.body?.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify(result.body?.error)}`)
    return result
  }
  const events = async sessionId => (await helper(`/sessions/${encodeURIComponent(sessionId)}/events`)).events
  return { origin, api, helper, snapshot, command, must, events }
}

async function waitFor(label, predicate, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function countDeliveryEvents(records, deliveryId) {
  let inboxInsertions = 0
  let userMessages = 0
  for (const record of records) {
    if (record?.type !== 'event') continue
    const event = record.event
    if (event.type === 'user/message' && (event.data?.source?.rpcId === deliveryId || event.data?.source?.deliveryId === deliveryId)) {
      userMessages += 1
    }
    if (event.type === 'agent/inbox/spliced') {
      for (const inserted of event.data?.inserted ?? []) {
        if (inserted?.source?.deliveryId === deliveryId || inserted?.source?.rpcId === deliveryId) inboxInsertions += 1
      }
    }
  }
  return { inboxInsertions, userMessages }
}

async function createFrozenQueue(home, workspace) {
  let server = await startServer(home, workspace)
  let cookie = await login(server)
  let c = makeClients(cookie, server.url)
  const sessions = []
  for (let i = 0; i < 2; i++) {
    const created = await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    sessions.push(created.sessionId)
  }
  await c.must('matrix.create', { name: 'Interrupt Fixture' })
  const seatP = (await c.must('seat.create', { label: '主控' })).body.result.seatId
  const seatM = (await c.must('seat.create', { label: '研究' })).body.result.seatId
  let snap = await c.snapshot()
  for (const [seatId, sessionId] of [[seatP, sessions[0]], [seatM, sessions[1]]]) {
    const seat = snap.seats.find(item => item.id === seatId)
    await c.must('binding.bind', { seatId, sessionId }, { matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch })
    snap = await c.snapshot()
  }
  await c.must('primary.set', { seatId: seatP }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
  snap = await c.snapshot()
  await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
  snap = await c.snapshot()
  const root = await c.must('message.send', {
    seatId: seatP,
    text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"SLOW_TEST INTERRUPT_HOLD"}]]`,
  }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
  const firstAuto = await waitFor('first automatic message claimed', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.chainId === root.body.result.chainId && message.origin === 'agent'
      && message.targetSeatId === seatM && ['claimed', 'committed'].includes(message.status))
  })
  snap = await c.snapshot()
  const second = await c.must('message.send', {
    seatId: seatP,
    text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"QUEUED_INTERRUPT"}]]`,
  }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
  const queued = await waitFor('second automatic message queued', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.chainId === second.body.result.chainId && message.origin === 'agent' && message.status === 'queued')
  })
  snap = await c.snapshot()
  await c.must('control.set', { mode: 'manual' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
  await waitFor('first automatic turn ends while queue is frozen', async () => {
    const current = await c.snapshot()
    return current.messages.find(message => message.id === firstAuto.id)?.status === 'ended'
  })
  const after = await c.snapshot()
  assert.equal(after.messages.find(message => message.id === queued.id)?.status, 'queued')
  assert.equal(after.messages.find(message => message.id === queued.id)?.requiresManualRelease, true)
  await stopServer(server)
  return { sessions, seatP, seatM, queuedId: queued.id, queuedDeliveryId: queued.deliveryId, targetSessionId: sessions[1] }
}

async function recordScenario(name, fn) {
  const started = Date.now()
  try {
    const detail = await fn()
    scenarios.push({ name, ok: true, detail, ms: Date.now() - started })
    console.log(`PASS ${name}`)
  } catch (error) {
    scenarios.push({ name, ok: false, error: error.stack ?? String(error), ms: Date.now() - started })
    console.log(`FAIL ${name}: ${error.message}`)
    throw error
  }
}

let retainHomes = []
try {
  await recordScenario('real SIGKILL after durable dispatching but before the external followup call', async () => {
    const home = resolve(ROOT, '.interrupt-home-pre-followup')
    retainHomes.push(home)
    const workspace = await prepareHome(home)
    const fixture = await createFrozenQueue(home, workspace)
    let server = await startServer(home, workspace, {
      MATRIX_TEST_RESOLVE_DELAY_MS: '8000',
      MATRIX_TEST_RESOLVE_SESSION: fixture.targetSessionId,
    })
    let cookie = await login(server)
    let c = makeClients(cookie, server.url)
    let snap = await c.snapshot()
    assert.equal(snap.matrix.controlMode, 'manual')
    assert.equal(snap.messages.find(message => message.id === fixture.queuedId)?.status, 'queued')
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    snap = await c.snapshot()
    assert.equal(snap.messages.find(message => message.id === fixture.queuedId)?.status, 'queued', 'auto re-enable must not release')
    const releasePromise = c.command('queue.release', { messageId: fixture.queuedId }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    }).catch(error => ({ error: error.message }))
    const dispatching = await waitFor('persisted dispatching state before external call', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === fixture.queuedId)?.status === 'dispatching'
    })
    assert.equal(dispatching, true)
    const beforeKillEvents = await c.events(fixture.targetSessionId)
    const beforeKill = countDeliveryEvents(beforeKillEvents, fixture.queuedDeliveryId)
    assert.equal(beforeKill.inboxInsertions, 0, 'external followup must not have been called yet')
    assert.equal(beforeKill.userMessages, 0)
    await stopServer(server, true)
    await releasePromise
    server = await startServer(home, workspace)
    cookie = await login(server)
    c = makeClients(cookie, server.url)
    const after = await c.snapshot()
    const recovered = after.messages.find(message => message.id === fixture.queuedId)
    assert.equal(after.matrix.controlMode, 'manual')
    assert.equal(recovered.status, 'uncertain')
    assert.ok(recovered.evidence.some(item => item.kind === 'restart_uncertain'))
    const afterEvents = await c.events(fixture.targetSessionId)
    const afterKill = countDeliveryEvents(afterEvents, fixture.queuedDeliveryId)
    assert.equal(afterKill.inboxInsertions, 0)
    assert.equal(afterKill.userMessages, 0)
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await sleep(500)
    const stillUncertain = (await c.snapshot()).messages.find(message => message.id === fixture.queuedId)
    assert.equal(stillUncertain.status, 'uncertain')
    const releaseSnap = await c.snapshot()
    const releaseAfter = await c.command('queue.release', { messageId: fixture.queuedId }, {
      matrixRevision: releaseSnap.matrix.revision, controlEpoch: releaseSnap.matrix.controlEpoch,
    })
    assert.equal(releaseAfter.status, 409)
    assert.equal(releaseAfter.body.error.code, 'queue_not_queued')
    const afterAutoEvents = await c.events(fixture.targetSessionId)
    assert.equal(countDeliveryEvents(afterAutoEvents, fixture.queuedDeliveryId).inboxInsertions, 0)
    await stopServer(server)
    return {
      queuedMessageId: fixture.queuedId, targetSessionId: fixture.targetSessionId,
      beforeKill, afterRecovery: afterKill, recoveredStatus: recovered.status,
      autoEnableReleased: false, externalCalls: 0,
    }
  })

  await recordScenario('real SIGKILL after the external followup insertion but before Matrix acceptance was persisted', async () => {
    const home = resolve(ROOT, '.interrupt-home-post-followup')
    retainHomes.push(home)
    const workspace = await prepareHome(home)
    const fixture = await createFrozenQueue(home, workspace)
    const marker = join(home, 'followup-called.marker')
    let server = await startServer(home, workspace, {
      MATRIX_TEST_FOLLOWUP_BLOCK_MS: '8000',
      MATRIX_TEST_FOLLOWUP_SESSION: fixture.targetSessionId,
      MATRIX_TEST_FAULT_MARKER: marker,
    })
    let cookie = await login(server)
    let c = makeClients(cookie, server.url)
    let snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    snap = await c.snapshot()
    const releasePromise = c.command('queue.release', { messageId: fixture.queuedId }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    }).catch(error => ({ error: error.message }))
    await waitFor('external followup call marker', async () => existsSync(marker), 15000)
    const markerBeforeKill = await readFile(marker, 'utf8')
    await stopServer(server, true)
    await releasePromise
    const markerBody = JSON.parse(await readFile(marker, 'utf8'))
    server = await startServer(home, workspace)
    cookie = await login(server)
    c = makeClients(cookie, server.url)
    const after = await c.snapshot()
    const recovered = after.messages.find(message => message.id === fixture.queuedId)
    assert.equal(after.matrix.controlMode, 'manual')
    assert.equal(recovered.status, 'uncertain', 'a dispatching message must not be replayed as queued')
    const eventsOnce = await c.events(fixture.targetSessionId)
    const once = countDeliveryEvents(eventsOnce, fixture.queuedDeliveryId)
    // The call marker proves the external followup call happened. Depending on
    // when DSH flushes its own log, recovery may see 0 or 1 durable inbox
    // insertion; it must never see a second insertion or a replay.
    assert.ok(once.inboxInsertions <= 1)
    assert.equal(once.userMessages, 0)
    await sleep(800)
    const eventsAfterWait = await c.events(fixture.targetSessionId)
    const twice = countDeliveryEvents(eventsAfterWait, fixture.queuedDeliveryId)
    assert.equal(twice.inboxInsertions, once.inboxInsertions, 'recovery must not cause a second external insertion')
    assert.equal(twice.userMessages, 0)
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await sleep(500)
    assert.equal((await c.snapshot()).messages.find(message => message.id === fixture.queuedId)?.status, 'uncertain')
    const releaseSnap = await c.snapshot()
    const releaseAfter = await c.command('queue.release', { messageId: fixture.queuedId }, {
      matrixRevision: releaseSnap.matrix.revision, controlEpoch: releaseSnap.matrix.controlEpoch,
    })
    assert.equal(releaseAfter.status, 409)
    assert.equal(releaseAfter.body.error.code, 'queue_not_queued')
    assert.equal(await readFile(marker, 'utf8'), markerBeforeKill, 'recovery and auto re-enable must not call followup again')
    await c.must('message.resolve', { messageId: fixture.queuedId, decision: 'mark_failed', reason: 'unresolved after real post-followup kill' }, {})
    await stopServer(server)
    return {
      queuedMessageId: fixture.queuedId, targetSessionId: fixture.targetSessionId,
      followupMarker: markerBody, beforeRecovery: once, afterRecovery: twice,
      recoveredStatus: recovered.status, externalCallMarkerProven: true, replayCalls: 0,
    }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true,
    at: new Date().toISOString(),
    dshVersion: '0.3.0-rc.2',
    tarball: TARBALL,
    note: `Real isolated DSH processes with @local/dsh-session-matrix ${VERSION} installed from the candidate tarball were killed with SIGKILL at two dispatch critical points. Test-support only fault hooks widen the critical section; production plugin code is unchanged by test hooks.`,
    scenarios,
  }, null, 2))
  console.log('DISPATCH INTERRUPTIONS PASS')
  for (const home of retainHomes) await rm(home, { recursive: true, force: true })
} catch (error) {
  for (const server of [...activeServers]) {
    try { await stopServer(server, true) } catch {}
  }
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false, at: new Date().toISOString(), dshVersion: '0.3.0-rc.2', error: error.stack ?? String(error), scenarios,
  }, null, 2))
  console.log('DISPATCH INTERRUPTIONS FAIL', error.message)
  console.log(`Isolated homes retained for diagnosis: ${retainHomes.join(', ')}`)
  process.exitCode = 1
}
