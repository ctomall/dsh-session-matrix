import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOME = resolve(ROOT, '.e2e-home')
const WORKSPACE = resolve(HOME, 'workspace')
const PROFILE = 'matrix-e2e'
const VERSION = process.env.MATRIX_VERSION || '1.7.0'
const TARBALL = process.env.MATRIX_TARBALL || resolve(ROOT, `dist/local-dsh-session-matrix-${VERSION}.tgz`)
const HELPER = resolve(ROOT, 'tests-support/plugin')
const EVIDENCE = resolve(ROOT, `evidence/v${VERSION}/e2e-results.json`)
const { WebSocket } = createRequire(new URL('../plugin/package.json', import.meta.url))('ws')

const steps = []
let opSeq = 0
const nextOp = () => `op-e2e-${Date.now()}-${++opSeq}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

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
    env: { ...process.env, DSH_HOME: HOME, MATRIX_TEST_CWD: WORKSPACE, SESSION_MATRIX_AUTO_CLAIM: '0', SESSION_MATRIX_AUTO_REVIEW: '0' },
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

async function hardKillServer(server) {
  if (!server?.child || server.child.exitCode != null) return
  await new Promise(resolvePromise => {
    server.child.once('exit', resolvePromise)
    server.child.kill('SIGKILL')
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
  const snapshot = async () => (await api('/bootstrap')).body.snapshot
  const command = async (name, payload = {}, expected = {}, operationId = nextOp()) => {
    const snap = await snapshot()
    const envelope = { protocol: 1, operationId, matrixId: snap.matrix?.id, command: name, expected, payload }
    const { response, body } = await api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(envelope),
    })
    return { status: response.status, body, envelope, operationId }
  }
  const must = async (name, payload, expected, operationId) => {
    const result = await command(name, payload, expected, operationId)
    if (!result.body?.ok) throw new Error(`${name} failed: ${result.status} ${JSON.stringify(result.body?.error)}`)
    return result
  }
  const helperEvents = async sessionId => (await helper(`/sessions/${encodeURIComponent(sessionId)}/events`))
  return { origin, api, helper, snapshot, command, must, helperEvents }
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
  await mkdir(WORKSPACE, { recursive: true })
  await runCli(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'])
  await runCli(['plugin', '--profile', PROFILE, 'add', TARBALL])
  await runCli(['plugin', '--profile', PROFILE, 'add', HELPER])
  const profilePackage = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'package.json'), 'utf8'))
  assert.ok(profilePackage.dsh.profile.bundles.some(name => name === '@local/dsh-session-matrix'))
  assert.ok(profilePackage.dsh.profile.bundles.some(name => name === '@local/session-matrix-test-helper'))
  const installed = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'node_modules', '@local', 'dsh-session-matrix', 'package.json'), 'utf8'))
  assert.equal(installed.version, VERSION)
}

let server
let cookie
let c
const createdSessionIds = []

try {
  await setupHome()
  server = await startServer()
  cookie = await login(server.url)
  c = makeClients(cookie, server.url)

  await step('anonymous owner-only gate', async () => {
    const response = await fetch(`${c.origin}/session-matrix/api/v1/bootstrap`, { redirect: 'manual' })
    assert.equal(response.status, 401)
    return { status: response.status }
  })

  await step('real distinct non-owner principal is refused on owner-only HTTP and WebSocket', async () => {
    const created = await fetch(`${c.origin}/matrix-test/api/v1/principals`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ subjectId: 'e2e-viewer' }),
    })
    const principalBody = await created.json()
    assert.equal(created.status, 200)
    assert.equal(principalBody.principal.kind, 'share-viewer')
    const setCookie = (created.headers.getSetCookie?.() ?? []).find(value => value.startsWith('matrix-test-principal='))
    assert.ok(setCookie, 'viewer principal cookie missing')
    const viewerCookie = setCookie.split(';')[0]
    const denied = await fetch(`${c.origin}/session-matrix/api/v1/bootstrap`, {
      headers: { cookie: viewerCookie }, redirect: 'manual',
    })
    assert.equal(denied.status, 403)
    assert.equal((await denied.json()).error.code, 'owner_required')
    const wsUrl = new URL(server.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    wsUrl.pathname = '/session-matrix/api/v1/stream'
    wsUrl.search = ''
    const wsRejected = await new Promise(resolvePromise => {
      const socket = new WebSocket(wsUrl.href, { headers: { cookie: viewerCookie } })
      let settled = false
      const finish = outcome => { if (settled) return; settled = true; try { socket.terminate() } catch {}; resolvePromise(outcome) }
      socket.once('open', () => finish('unexpected-open'))
      socket.once('error', () => finish('refused'))
      socket.once('unexpected-response', () => finish('refused'))
      setTimeout(() => finish('timeout'), 2500)
    })
    assert.notEqual(wsRejected, 'unexpected-open')
    return { principalKind: principalBody.principal.kind, httpStatus: denied.status, ws: wsRejected }
  })

  await step('create isolated ordinary sessions and verify they are not children or forks', async () => {
    for (let i = 0; i < 3; i++) {
      const result = await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      createdSessionIds.push(result.sessionId)
    }
    const sessions = (await c.helper('/sessions')).sessions
    assert.equal(sessions.length, 3)
    assert.ok(sessions.every(item => !item.parentSessionId && !item.origin))
    return { sessionIds: [...createdSessionIds] }
  })

  let matrixId
  let seatP
  let seatM
  let seatM2
  const beforeBindEvents = {}
  const initialEventCounts = {}

  await step('create matrix, seats, bind by ID without waking sessions, appoint primary', async () => {
    const created = await c.must('matrix.create', { name: 'E2E Matrix' })
    matrixId = created.body.result.matrixId
    seatP = (await c.must('seat.create', { label: '主控' })).body.result.seatId
    seatM = (await c.must('seat.create', { label: '研究' })).body.result.seatId
    seatM2 = (await c.must('seat.create', { label: '验证' })).body.result.seatId
    for (const sessionId of createdSessionIds.slice(0, 3)) {
      initialEventCounts[sessionId] = (await c.helperEvents(sessionId)).events.length
      beforeBindEvents[sessionId] = initialEventCounts[sessionId]
    }
    for (const [seatId, sessionId] of [[seatP, createdSessionIds[0]], [seatM, createdSessionIds[1]], [seatM2, createdSessionIds[2]]]) {
      const snap = await c.snapshot()
      const seat = snap.seats.find(item => item.id === seatId)
      await c.must('binding.bind', { seatId, sessionId }, { matrixRevision: snap.matrix.revision, bindingEpoch: seat.bindingEpoch })
    }
    for (const sessionId of createdSessionIds.slice(0, 3)) {
      const after = (await c.helperEvents(sessionId)).events.length
      assert.equal(after, beforeBindEvents[sessionId], 'binding must not wake or add session events')
    }
    const snap = await c.snapshot()
    assert.equal(snap.matrix.controlMode, 'manual')
    assert.equal(snap.seats.find(item => item.id === seatP).binding.sessionId, createdSessionIds[0])
    assert.equal(snap.seats.find(item => item.id === seatM).binding.sessionId, createdSessionIds[1])
    await c.must('primary.set', { seatId: seatP }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    const afterPrimary = await c.snapshot()
    assert.equal(afterPrimary.matrix.controlMode, 'manual')
    assert.equal(afterPrimary.matrix.primarySeatId, seatP)
    assert.equal((await c.helper('/sessions')).sessions.length, 3)
    return { seatP, seatM, seatM2, nonWakingBind: true }
  })

  let firstHuman
  let firstAutoOut
  let firstAutoBack

  await step('default manual control and enabled automatic chain produce real automatic sources', async () => {
    let snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    snap = await c.snapshot()
    const text = `请立即派发：[[primary_send {"targetSeatId":"${seatM}","text":"来自主控的自动消息 AUTO_REPLY_MARKER"}]]`
    const sent = await c.must('message.send', { seatId: seatP, text }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch,
    })
    firstHuman = sent
    const chainId = sent.body.result.chainId
    await waitFor('real automatic message chain to settle', async () => {
      const current = await c.snapshot()
      const chainMessages = current.messages.filter(message => message.chainId === chainId)
      return chainMessages.length === 3 && chainMessages.every(message => message.status === 'ended')
    })
    const current = await c.snapshot()
    const chainMessages = current.messages.filter(message => message.chainId === chainId)
    firstAutoOut = chainMessages.find(message => message.origin === 'agent' && message.hop === 1)
    firstAutoBack = chainMessages.find(message => message.origin === 'agent' && message.hop === 2)
    assert.ok(firstAutoOut && firstAutoBack)
    assert.equal(firstAutoOut.targetSessionId, createdSessionIds[1])
    assert.equal(firstAutoBack.targetSessionId, createdSessionIds[0])
    const chain = current.chains.find(item => item.id === chainId)
    assert.equal(chain.counters.messages, 2)
    assert.equal(chain.counters.wakesReserved, 2)
    for (const message of chainMessages) {
      const kinds = new Set((message.evidence ?? []).map(item => item.kind))
      assert.ok(kinds.has('claimed'), `${message.id} missing claimed evidence`)
      assert.ok(kinds.has('committed'), `${message.id} missing committed evidence`)
      assert.ok(kinds.has('turn_ended'), `${message.id} missing turn_ended evidence`)
    }
    const memberEvents = (await c.helperEvents(createdSessionIds[1])).events
    const autoEvent = memberEvents.find(record => record.type === 'event' && record.event.type === 'user/message' && record.event.data.source?.deliveryId === firstAutoOut.deliveryId)
    assert.ok(autoEvent, 'member lacks the automatic Matrix user message')
    assert.equal(autoEvent.event.data.source.kind, 'session-matrix')
    assert.notEqual(autoEvent.event.data.source.kind, 'user')
    const primaryEvents = (await c.helperEvents(createdSessionIds[0])).events
    const humanEvent = primaryEvents.find(record => record.type === 'event' && record.event.type === 'user/message' && record.event.data.source?.rpcId === sent.body.result.deliveryId)
    assert.ok(humanEvent, 'primary lacks the human Matrix prompt')
    assert.equal(humanEvent.event.data.source.kind, 'user')
    const replyEvent = primaryEvents.find(record => record.type === 'event' && record.event.type === 'user/message' && record.event.data.source?.deliveryId === firstAutoBack.deliveryId)
    assert.ok(replyEvent, 'primary lacks the automatic member reply')
    assert.equal(replyEvent.event.data.source.kind, 'session-matrix')
    assert.equal((await c.helper('/sessions')).sessions.length, 3)
    return { chainId, human: firstHuman.body.result.messageId, auto: firstAutoOut.id, reply: firstAutoBack.id }
  })

  await step('idempotent replay, payload mismatch and stale revision conflict', async () => {
    const before = (await c.snapshot()).messages.length
    const replay = await c.api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(firstHuman.envelope),
    })
    assert.equal(replay.response.status, 200)
    assert.equal(replay.body.replayed, true)
    assert.equal((await c.snapshot()).messages.length, before)
    const mismatch = await c.api('/commands', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...firstHuman.envelope, payload: { seatId: seatP, text: 'different text' } }),
    })
    assert.equal(mismatch.response.status, 409)
    assert.equal(mismatch.body.error.code, 'operation_payload_mismatch')
    const snap = await c.snapshot()
    const stale = await c.command('control.set', { mode: 'manual' }, { matrixRevision: snap.matrix.revision - 1, controlEpoch: snap.matrix.controlEpoch })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.error.code, 'revision_conflict')
    assert.equal((await c.snapshot()).matrix.controlMode, 'auto')
    return { replayed: true, mismatch: true, staleRevision: true }
  })

  await step('owner WebSocket receives changes; unauthenticated WebSocket is refused', async () => {
    const wsUrl = new URL(server.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    wsUrl.pathname = '/session-matrix/api/v1/stream'
    wsUrl.search = ''
    const received = []
    const socket = new WebSocket(wsUrl.href, { headers: { cookie } })
    socket.on('message', raw => { try { received.push(JSON.parse(String(raw))) } catch {} })
    await new Promise((resolvePromise, reject) => {
      socket.once('open', resolvePromise)
      socket.once('error', reject)
    })
    await waitFor('WebSocket hello', async () => received.some(item => item.type === 'hello'))
    const created = await c.must('task.create', { title: 'WS trigger' })
    await waitFor('WebSocket changed frame', async () => received.some(item => item.type === 'changed' && item.revision >= 1))
    const rejected = await new Promise(resolvePromise => {
      const denied = new WebSocket(wsUrl.href)
      let settled = false
      const finish = outcome => { if (settled) return; settled = true; try { denied.terminate() } catch {}; resolvePromise(outcome) }
      denied.once('open', () => finish('unexpected-open'))
      denied.once('error', () => finish('refused'))
      denied.once('unexpected-response', () => finish('refused'))
      setTimeout(() => finish('timeout'), 2500)
    })
    assert.notEqual(rejected, 'unexpected-open')
    socket.close()
    return { received: received.map(item => item.type), unauthenticatedWs: rejected }
  })

  await step('passive overview and live subscription do not wake sessions', async () => {
    const before = {}
    for (const id of createdSessionIds.slice(0, 2)) {
      const result = await c.helperEvents(id)
      before[id] = { events: result.events.length, running: !!result.state?.running }
    }
    await c.snapshot()
    const wsUrl = new URL(server.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    wsUrl.pathname = '/session-matrix/api/v1/stream'
    wsUrl.search = ''
    const socket = new WebSocket(wsUrl.href, { headers: { cookie } })
    await new Promise((resolvePromise, reject) => { socket.once('open', resolvePromise); socket.once('error', reject) })
    await sleep(350)
    socket.close()
    for (const id of createdSessionIds.slice(0, 2)) {
      const after = await c.helperEvents(id)
      assert.equal(after.events.length, before[id].events)
      assert.equal(!!after.state?.running, before[id].running)
    }
    return before
  })

  await step('manual takeover blocks automatic tool sends; seat hold blocks only that seat', async () => {
    let snap = await c.snapshot()
    await c.must('control.set', { mode: 'manual' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    const countBefore = (await c.snapshot()).messages.length
    snap = await c.snapshot()
    const directive = `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"manual blocked"}]]`
    const sent = await c.must('message.send', { seatId: seatP, text: directive }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const chainId = sent.body.result.chainId
    await waitFor('manual primary turn to end', async () => {
      const current = await c.snapshot()
      const root = current.messages.find(message => message.id === sent.body.result.messageId)
      return root?.status === 'ended'
    })
    const afterManual = await c.snapshot()
    const manualChainMessages = afterManual.messages.filter(message => message.chainId === chainId)
    assert.equal(manualChainMessages.length, 1, 'manual control must not create an automatic message')
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    snap = await c.snapshot()
    await c.must('seat.hold', { seatId: seatM }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch })
    snap = await c.snapshot()
    const directive2 = `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"hold blocked"}]]`
    const sent2 = await c.must('message.send', { seatId: seatP, text: directive2 }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const chainId2 = sent2.body.result.chainId
    await waitFor('held primary turn to end', async () => {
      const current = await c.snapshot()
      const root = current.messages.find(message => message.id === sent2.body.result.messageId)
      return root?.status === 'ended'
    })
    assert.equal((await c.snapshot()).messages.filter(message => message.chainId === chainId2).length, 1)
    snap = await c.snapshot()
    await c.must('seat.release', { seatId: seatM }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch })
    assert.equal((await c.snapshot()).messages.length >= countBefore + 2, true)
    return { autoMessagesBlockedInManual: true, heldSeatBlocked: true }
  })

  await step('holding the sending primary freezes its old queued message and no external call occurs until per-item release', async () => {
    let snap = await c.snapshot()
    assert.equal(snap.matrix.controlMode, 'auto')
    const root = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"SLOW_TEST SENDER_HOLD"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const firstAuto = await waitFor('sender-hold first automatic message claimed', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === root.body.result.chainId && message.origin === 'agent'
        && message.targetSeatId === seatM && ['claimed', 'committed'].includes(message.status))
    })
    snap = await c.snapshot()
    const secondRoot = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"QUEUED_SENDER_HELD"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const queued = await waitFor('sender-hold second automatic message queued', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === secondRoot.body.result.chainId && message.origin === 'agent' && message.status === 'queued')
    })
    snap = await c.snapshot()
    await c.must('seat.hold', { seatId: seatP }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
      bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch,
    })
    await waitFor('sender-hold slow automatic turn ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === firstAuto.id)?.status === 'ended'
    })
    await sleep(350)
    const heldSnapshot = await c.snapshot()
    const held = heldSnapshot.messages.find(message => message.id === queued.id)
    assert.equal(held.status, 'queued')
    assert.equal(held.requiresManualRelease, true)
    const heldEvents = (await c.helperEvents(createdSessionIds[1])).events
    assert.ok(!heldEvents.some(record => record.type === 'event' && record.event.type === 'user/message'
      && record.event.data.source?.deliveryId === queued.deliveryId), 'held sender must not produce an external followup')
    const rejected = await c.command('queue.release', { messageId: queued.id }, {
      matrixRevision: heldSnapshot.matrix.revision, controlEpoch: heldSnapshot.matrix.controlEpoch,
    })
    assert.equal(rejected.status, 409)
    assert.equal(rejected.body.error.code, 'seat_held')
    snap = await c.snapshot()
    await c.must('seat.release', { seatId: seatP }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
      bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch,
    })
    await sleep(350)
    assert.equal((await c.snapshot()).messages.find(message => message.id === queued.id)?.status, 'queued')
    const stillHeldEvents = (await c.helperEvents(createdSessionIds[1])).events
    assert.ok(!stillHeldEvents.some(record => record.type === 'event' && record.event.type === 'user/message'
      && record.event.data.source?.deliveryId === queued.deliveryId), 'seat release alone must not release the queue')
    snap = await c.snapshot()
    await c.must('queue.release', { messageId: queued.id }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
    })
    await waitFor('sender-hold queued item released only by per-item owner action', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === queued.id)?.status === 'ended'
    })
    return { queuedMessageId: queued.id, heldSenderBlocked: true, seatReleaseDidNotRelease: true }
  })

  await step('real DSH stop aborts an active turn through the queue-preserving cancel path', async () => {
    const snap = await c.snapshot()
    const sent = await c.must('message.send', { seatId: seatM, text: 'SLOW_TEST 请等待然后停止' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch,
    })
    const messageId = sent.body.result.messageId
    await waitFor('slow target turn to be claimed', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === messageId)
      return message && (message.status === 'claimed' || message.status === 'committed')
    })
    const queued = await c.must('message.send', { seatId: seatM, text: 'KEEP_QUEUE_AFTER_STOP' }, {
      controlEpoch: (await c.snapshot()).matrix.controlEpoch,
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    const queuedId = queued.body.result.messageId
    await waitFor('queue-preserving stop target inbox item', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === queuedId)
      return message && ['accepted', 'inbox', 'claimed'].includes(message.status)
    })
    const stop = await c.must('runtime.stop', { seatId: seatM }, {
      controlEpoch: (await c.snapshot()).matrix.controlEpoch,
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.equal(stop.body.result.keepInbox, true)
    await waitFor('slow turn to end after real cancel', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === messageId)
      return message?.status === 'ended' && message.turnEnd?.reason === 'aborted'
    })
    await sleep(300)
    const preserved = (await c.snapshot()).messages.find(item => item.id === queuedId)
    assert.notEqual(preserved.status, 'cancelled')
    assert.ok(!preserved.evidence.some(item => item.kind === 'discarded'))
    const confirm = await c.must('runtime.confirmClear', { seatId: seatM }, {
      controlEpoch: (await c.snapshot()).matrix.controlEpoch,
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.ok(confirm.body.result.snapshot.nextTurn >= 1, 'queue-preserving stop must keep the DSH inbox item')
    await c.must('runtime.stopAndClear', { seatId: seatM, confirmationId: confirm.body.result.confirmationId }, {
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    await waitFor('preserved item discarded only by explicit clear', async () => {
      const current = await c.snapshot()
      return current.messages.find(item => item.id === queuedId)?.status === 'cancelled'
    })
    return { cancelled: true, reason: 'aborted', queuePreservedMessageId: queuedId, queuePreservedSnapshot: confirm.body.result.snapshot.nextTurn }
  })

  await step('server-issued clear confirmation is bound to the live turn and exact queue snapshot and consumed once', async () => {
    const start = await c.snapshot()
    const slow = await c.must('message.send', { seatId: seatM, text: 'SLOW_TEST CLEAR_TARGET' }, {
      controlEpoch: start.matrix.controlEpoch, bindingEpoch: start.seats.find(item => item.id === seatM).bindingEpoch,
    })
    const slowId = slow.body.result.messageId
    await waitFor('clear target slow turn claimed', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === slowId)
      return message && ['claimed', 'committed'].includes(message.status)
    })
    const queuedIds = []
    for (const text of ['CLEAR_QUEUE_ONE', 'CLEAR_QUEUE_TWO']) {
      const snap = await c.snapshot()
      const sent = await c.must('message.send', { seatId: seatM, text }, {
        controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch,
      })
      queuedIds.push(sent.body.result.messageId)
    }
    await waitFor('two DSH inbox items before confirmation', async () => {
      const current = await c.snapshot()
      return queuedIds.every(id => ['accepted', 'inbox'].includes(current.messages.find(item => item.id === id)?.status))
    })
    let snap = await c.snapshot()
    const first = await c.must('runtime.confirmClear', { seatId: seatM }, {
      matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch,
      bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.ok(first.body.result.snapshot.nextTurn >= 2)
    snap = await c.snapshot()
    const late = await c.must('message.send', { seatId: seatM, text: 'CLEAR_QUEUE_THREE' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch,
    })
    queuedIds.push(late.body.result.messageId)
    await waitFor('late inbox item changes the queue snapshot', async () => {
      const current = await c.snapshot()
      return ['accepted', 'inbox'].includes(current.messages.find(item => item.id === queuedIds.at(-1))?.status)
    })
    const stale = await c.command('runtime.stopAndClear', { seatId: seatM, confirmationId: first.body.result.confirmationId }, {
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.error.code, 'confirmation_stale')
    const second = await c.must('runtime.confirmClear', { seatId: seatM }, {
      matrixRevision: (await c.snapshot()).matrix.revision, controlEpoch: (await c.snapshot()).matrix.controlEpoch,
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.ok(second.body.result.snapshot.nextTurn >= 3)
    const cleared = await c.must('runtime.stopAndClear', { seatId: seatM, confirmationId: second.body.result.confirmationId }, {
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.equal(cleared.body.result.keepInbox, false)
    assert.equal(cleared.body.result.consumed, true)
    await waitFor('clear confirmation aborts the current turn', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === slowId)
      return message?.status === 'ended'
    })
    await waitFor('cleared inbox items are cancelled', async () => {
      const current = await c.snapshot()
      return queuedIds.every(id => current.messages.find(item => item.id === id)?.status === 'cancelled')
    })
    const reuse = await c.command('runtime.stopAndClear', { seatId: seatM, confirmationId: second.body.result.confirmationId }, {
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
    })
    assert.equal(reuse.status, 409)
    assert.equal(reuse.body.error.code, 'confirmation_used')
    return { staleRejected: true, cleared: queuedIds.length, reusedRejected: true }
  })

  await step('persistent automatic queue survives a real Host restart and still requires per-item release after auto re-enable', async () => {
    let snap = await c.snapshot()
    assert.equal(snap.matrix.controlMode, 'auto')
    const root = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"SLOW_TEST RESTART_QUEUE_HOLD"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const firstAuto = await waitFor('restart queue holder claimed', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === root.body.result.chainId && message.origin === 'agent'
        && message.targetSeatId === seatM && ['claimed', 'committed'].includes(message.status))
    })
    snap = await c.snapshot()
    const root2 = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"QUEUED_ACROSS_RESTART"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const queued = await waitFor('restart queue item enters queue', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === root2.body.result.chainId && message.origin === 'agent' && message.status === 'queued')
    })
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'manual' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await waitFor('restart queue holder ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === firstAuto.id)?.status === 'ended'
    })
    await stopServer(server)
    server = await startServer()
    cookie = await login(server.url)
    c = makeClients(cookie, server.url)
    const after = await c.snapshot()
    assert.equal(after.matrix.controlMode, 'manual')
    assert.equal(after.messages.find(message => message.id === queued.id)?.status, 'queued')
    await sleep(500)
    assert.equal((await c.snapshot()).messages.find(message => message.id === queued.id)?.status, 'queued')
    snap = await c.snapshot()
    await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await sleep(300)
    assert.equal((await c.snapshot()).messages.find(message => message.id === queued.id)?.status, 'queued', 'restart recovery must wait for per-item release')
    snap = await c.snapshot()
    await c.must('queue.release', { messageId: queued.id }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    await waitFor('queued item released after restart and per-item manual release', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === queued.id)?.status === 'ended'
    })
    return { queuedId: queued.id, manualAfterRestart: true }
  })

  await step('rebinding a seat cancels only its queued automatic message and never delivers it to the new session', async () => {
    const oldSession = (await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).sessionId
    const newSession = (await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).sessionId
    createdSessionIds.push(oldSession, newSession)
    const seatQ = (await c.must('seat.create', { label: '换绑队列' })).body.result.seatId
    let snap = await c.snapshot()
    await c.must('binding.bind', { seatId: seatQ, sessionId: oldSession }, {
      matrixRevision: snap.matrix.revision, bindingEpoch: snap.seats.find(item => item.id === seatQ).bindingEpoch,
    })
    snap = await c.snapshot()
    const root = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatQ}","text":"SLOW_TEST REBIND_QUEUE_HOLD"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    await waitFor('rebind queue holder claimed', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === root.body.result.chainId && message.origin === 'agent'
        && message.targetSeatId === seatQ && ['claimed', 'committed'].includes(message.status))
    })
    snap = await c.snapshot()
    const root2 = await c.must('message.send', {
      seatId: seatP,
      text: `请派发：[[primary_send {"targetSeatId":"${seatQ}","text":"QUEUE_MUST_NOT_RETARGET"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const queued = await waitFor('queued message before rebind', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.chainId === root2.body.result.chainId && message.origin === 'agent' && message.status === 'queued')
    })
    const newSessionEvents = (await c.helperEvents(newSession)).events.length
    snap = await c.snapshot()
    await c.must('binding.rebind', { seatId: seatQ, sessionId: newSession }, {
      matrixRevision: snap.matrix.revision, bindingEpoch: snap.seats.find(item => item.id === seatQ).bindingEpoch,
    })
    await waitFor('queued automatic message cancelled by rebind', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === queued.id)?.status === 'cancelled'
    })
    await sleep(350)
    const after = await c.snapshot()
    const cancelled = after.messages.find(message => message.id === queued.id)
    assert.equal(cancelled.targetSessionId, oldSession)
    assert.equal(after.seats.find(item => item.id === seatQ).binding.sessionId, newSession)
    assert.equal((await c.helperEvents(newSession)).events.length, newSessionEvents, 'rebind must not receive the queued message')
    assert.ok(!(await c.helperEvents(newSession)).events.some(record => record.type === 'event' && record.event.data?.source?.deliveryId === cancelled.deliveryId))
    return { seatQ, oldSession, newSession, queuedId: queued.id }
  })

  await step('task dependencies, dispatch, human acceptance, and document revisions/withdraw', async () => {
    const base = (await c.must('task.create', { title: '基础任务', description: 'must be accepted first' })).body.result
    const dependent = (await c.must('task.create', { title: '依赖任务', description: 'depends on base', dependencies: [base.taskId] })).body.result
    const blocked = await c.command('task.dispatch', { taskId: dependent.taskId, seatId: seatM, text: 'do dependent' }, {
      controlEpoch: (await c.snapshot()).matrix.controlEpoch,
      bindingEpoch: (await c.snapshot()).seats.find(item => item.id === seatM).bindingEpoch,
      taskVersion: 1,
    })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.error.code, 'dependency_unmet')
    await c.must('task.accept', { taskId: base.taskId, version: 1 })
    const current = await c.snapshot()
    const dispatched = await c.must('task.dispatch', { taskId: dependent.taskId, seatId: seatM, text: '开始依赖任务' }, {
      controlEpoch: current.matrix.controlEpoch,
      bindingEpoch: current.seats.find(item => item.id === seatM).bindingEpoch,
      taskVersion: current.tasks.find(task => task.id === dependent.taskId).version,
    })
    assert.ok(dispatched.body.result.messageId)
    const currentDependent = (await c.snapshot()).tasks.find(task => task.id === dependent.taskId)
    await c.must('task.accept', { taskId: dependent.taskId, version: currentDependent.version })
    const doc1 = (await c.must('doc.publishText', { title: '接口笔记', text: 'v1 body' })).body.result
    const doc2 = (await c.must('doc.publishText', { docId: doc1.docId, title: '接口笔记', text: 'v2 body', revision: 1 })).body.result
    const revision1 = await c.api(`/docs/${encodeURIComponent(doc1.docId)}/revisions/1`)
    assert.equal(revision1.body.text, 'v1 body')
    const revision2 = await c.api(`/docs/${encodeURIComponent(doc1.docId)}/revisions/${doc2.revision}`)
    assert.equal(revision2.body.text, 'v2 body')
    await c.must('doc.withdraw', { docId: doc1.docId, revision: 1 })
    const withdrawn = await c.api(`/docs/${encodeURIComponent(doc1.docId)}/revisions/1`)
    assert.equal(withdrawn.response.status, 409)
    assert.equal(withdrawn.body.error.code, 'doc_withdrawn')
    const stillThere = await c.api(`/docs/${encodeURIComponent(doc1.docId)}/revisions/2`)
    assert.equal(stillThere.body.text, 'v2 body')
    return { dependencyBlocked: true, accepted: true, versions: 2 }
  })

  await step('real primary model tool dispatches and reassigns a task while a reassignment requires fresh acceptance', async () => {
    const created = (await c.must('task.create', { title: '主控结构化任务', description: 'dispatched through matrix_task' })).body.result
    let snap = await c.snapshot()
    await c.must('message.send', {
      seatId: seatP,
      text: `请分派：[[task_dispatch {"taskId":"${created.taskId}","seatId":"${seatM}","text":"PRIMARY_TOOL_DISPATCH"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    let task = await waitFor('primary task dispatch assignment recorded', async () => {
      const current = await c.snapshot()
      const found = current.tasks.find(item => item.id === created.taskId)
      return found && found.assignments.length === 1 ? found : null
    })
    assert.equal(task.acceptance, 'pending')
    assert.equal(task.assignments[0].seatId, seatM)
    const firstMessageId = task.assignments[0].messageId
    await waitFor('dispatch message ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === firstMessageId)?.status === 'ended'
    })
    task = (await c.snapshot()).tasks.find(item => item.id === created.taskId)
    await c.must('task.accept', { taskId: task.id, version: task.version })
    snap = await c.snapshot()
    await c.must('message.send', {
      seatId: seatP,
      text: `请重派：[[task_reassign {"taskId":"${created.taskId}","seatId":"${seatM}","text":"PRIMARY_TOOL_REASSIGN"}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    task = await waitFor('primary task reassignment recorded', async () => {
      const current = await c.snapshot()
      const found = current.tasks.find(item => item.id === created.taskId)
      return found && found.assignments.filter(assignment => !assignment.supersededAt).length === 1 && found.assignments.length === 2 ? found : null
    })
    assert.equal(task.acceptance, 'pending', 'reassignment must require a fresh human acceptance')
    assert.ok(task.assignments.some(assignment => assignment.supersededAt))
    assert.ok(task.acceptanceHistory.some(entry => entry.acceptance === 'accepted' && entry.resetBy === 'agent'))
    const secondMessageId = task.assignments.at(-1).messageId
    await waitFor('reassigned message ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(message => message.id === secondMessageId)?.status === 'ended'
    })
    task = (await c.snapshot()).tasks.find(item => item.id === created.taskId)
    await c.must('task.accept', { taskId: task.id, version: task.version })
    const accepted = (await c.snapshot()).tasks.find(item => item.id === created.taskId)
    assert.equal(accepted.acceptance, 'accepted')
    assert.equal(accepted.acceptedBy, 'owner')
    return { taskId: task.id, dispatchMessage: firstMessageId, reassignMessage: secondMessageId }
  })

  await step('primary direct prompt auto-dispatches a new task without a Matrix message anchor', async () => {
    const before = await c.snapshot()
    assert.equal(before.matrix.controlMode, 'auto')
    const title = '研究 P0：直接会话自动派单'
    const prompted = await c.helper(`/sessions/${encodeURIComponent(createdSessionIds[0])}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `[[task_create {"title":"${title}","description":"direct prompt auto dispatch"}]]` }),
    })
    assert.equal(prompted.ok, true)
    const task = await waitFor('primary direct prompt task auto-dispatched', async () => {
      const current = await c.snapshot()
      const found = current.tasks.find(item => item.title === title)
      return found && found.assignments.length === 1 ? found : null
    })
    assert.equal(task.assignments[0].seatId, seatM)
    assert.equal(task.acceptance, 'pending')
    const message = (await c.snapshot()).messages.find(item => item.id === task.assignments[0].messageId)
    assert.ok(message)
    assert.equal(message.origin, 'agent')
    assert.equal(message.targetSeatId, seatM)
    assert.equal(message.hop, 0)
    const chain = (await c.snapshot()).chains.find(item => item.id === message.chainId)
    assert.equal(chain.rootKind, 'agent')
    await waitFor('direct-prompt auto-dispatch message ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(item => item.id === message.id)?.status === 'ended'
    })
    return { taskId: task.id, messageId: message.id, chainId: message.chainId, targetSeatId: seatM }
  })

  await step('task timeout alert is durable and advisory only during a real slow execution', async () => {
    await c.must('task.timeouts.set', { queuedMs: 0, startedMs: 0, executingMs: 0 }, {})
    const created = (await c.must('task.create', { title: '超时告警任务' })).body.result
    let task = (await c.snapshot()).tasks.find(item => item.id === created.taskId)
    const snap = await c.snapshot()
    const dispatched = await c.must('task.dispatch', { taskId: created.taskId, seatId: seatM, text: 'SLOW_TEST TIMEOUT_TASK' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM).bindingEpoch,
      taskVersion: task.version,
    })
    const messageId = dispatched.body.result.messageId
    await waitFor('timeout task message committed', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === messageId)
      return message && ['committed', 'claimed'].includes(message.status)
    })
    const scanned = await c.must('task.timeouts.scan', {}, {})
    assert.ok(scanned.body.result.count >= 1)
    task = (await c.snapshot()).tasks.find(item => item.id === created.taskId)
    assert.ok(task.alerts.length >= 1)
    assert.equal(task.status, 'open')
    assert.equal(task.acceptance, 'pending')
    assert.equal(task.assignments.length, 1)
    await waitFor('timeout task message ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(item => item.id === messageId)?.status === 'ended'
    })
    await c.must('task.timeouts.set', { queuedMs: 300000, startedMs: 120000, executingMs: 1800000 }, {})
    return { taskId: task.id, alerts: task.alerts.map(alert => alert.kind), assignmentCount: task.assignments.length }
  })

  await step('two real ordinary sessions execute long Matrix tasks concurrently', async () => {
    let snap = await c.snapshot()
    const taskA = (await c.must('task.create', { title: '并行 A' })).body.result
    const taskB = (await c.must('task.create', { title: '并行 B' })).body.result
    const dispatch = async (taskId, seatId, text) => {
      snap = await c.snapshot()
      const task = snap.tasks.find(item => item.id === taskId)
      return c.must('task.dispatch', { taskId, seatId, text }, {
        controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatId).bindingEpoch,
        taskVersion: task.version,
      })
    }
    const a = await dispatch(taskA.taskId, seatP, 'SLOW_TEST PARALLEL_A')
    const b = await dispatch(taskB.taskId, seatM2, 'SLOW_TEST PARALLEL_B')
    const overlap = await waitFor('both slow task turns are live at the same time', async () => {
      const current = await c.snapshot()
      const ma = current.messages.find(message => message.id === a.body.result.messageId)
      const mb = current.messages.find(message => message.id === b.body.result.messageId)
      if (ma && mb && ['claimed', 'committed'].includes(ma.status) && ['claimed', 'committed'].includes(mb.status)) return { ma: ma.status, mb: mb.status }
      return null
    })
    await waitFor('both concurrent task turns finish', async () => {
      const current = await c.snapshot()
      const ma = current.messages.find(message => message.id === a.body.result.messageId)
      const mb = current.messages.find(message => message.id === b.body.result.messageId)
      return ma?.status === 'ended' && mb?.status === 'ended'
    }, 30000)
    return { overlap, taskIds: [taskA.taskId, taskB.taskId] }
  })

  let historyReconcileMessageId
  await step('reconciliation pages a real session history longer than 100 events and finds the original delivery', async () => {
    const snap = await c.snapshot()
    const controlEpoch = snap.matrix.controlEpoch
    const bindingEpoch = snap.seats.find(item => item.id === seatM2).bindingEpoch
    const ids = []
    for (let i = 0; i < 40; i++) {
      const sent = await c.must('message.send', { seatId: seatM2, text: `HISTORY_FILL_${i}` }, { controlEpoch, bindingEpoch })
      ids.push(sent.body.result.messageId)
    }
    historyReconcileMessageId = ids[0]
    await waitFor('all history-fill messages settle', async () => {
      const current = await c.snapshot()
      return ids.every(id => current.messages.find(message => message.id === id)?.status === 'ended')
    }, 60000)
    const events = (await c.helperEvents(createdSessionIds[2])).events
    assert.ok(events.length > 100, `expected >100 real DSH history events, got ${events.length}`)
    const reconciled = await c.must('message.reconcile', { messageId: historyReconcileMessageId }, {})
    assert.equal(reconciled.body.result.reconciled, true)
    assert.ok(Number.isInteger(reconciled.body.result.committedSeq))
    return { events: events.length, messageId: historyReconcileMessageId, seq: reconciled.body.result.committedSeq }
  })

  let uploaded = null

  await step('attachment upload and fixed-version download', async () => {
    const snap = await c.snapshot()
    const uploadId = `upl-e2e-${Date.now()}`
    const operationId = nextOp()
    const bytes = Buffer.from('Session Matrix attachment content\n', 'utf8')
    const upload = await fetch(`${c.origin}/session-matrix/api/v1/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'PUT',
      headers: {
        cookie,
        'content-type': 'text/plain',
        'x-file-name': encodeURIComponent('evidence.txt'),
        'x-matrix-operation-id': operationId,
        'x-matrix-matrix-id': snap.matrix.id,
      },
      body: bytes,
    })
    const uploadBody = await upload.json()
    if (!upload.ok || !uploadBody.ok) {
      uploaded = { uploaded: false, status: upload.status, error: uploadBody?.error }
      return uploaded
    }
    assert.equal(uploadBody.bytes, bytes.length)
    const publish = await c.must('doc.publishAttachment', { title: '附件证据', uploadId, sha256: uploadBody.sha256 })
    const revision = publish.body.result.revision
    const meta = await c.api(`/docs/${encodeURIComponent(publish.body.result.docId)}/revisions/${revision}`)
    assert.equal(meta.body.kind, 'attachment')
    const download = await fetch(`${c.origin}/session-matrix/api/v1/docs/${encodeURIComponent(publish.body.result.docId)}/revisions/${revision}/file`, { headers: { cookie } })
    assert.equal(download.status, 200)
    assert.equal(await download.text(), bytes.toString('utf8'))
    uploaded = { uploaded: true, docId: publish.body.result.docId, revision, bytes: bytes.length }
    return uploaded
  })

  await step('real DSH model tool call reads a bounded text attachment body through matrix_doc', async () => {
    assert.ok(uploaded?.uploaded)
    const snap = await c.snapshot()
    await c.must('message.send', {
      seatId: seatP,
      text: `读取附件：[[doc_read {"docId":"${uploaded.docId}","revision":${uploaded.revision}}]]`,
    }, { controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch })
    const assistant = await waitFor('attachment text appears in a real assistant message after the tool result', async () => {
      const records = (await c.helperEvents(createdSessionIds[0])).events
      for (const record of records) {
        const event = record?.event ?? record
        if (event?.type !== 'assistant/message') continue
        const content = event.data?.message?.content ?? []
        const text = content.filter(part => part?.type === 'text').map(part => part.text).join('')
        if (text.includes('Session Matrix attachment content')) return { seq: event.seq, text: text.slice(0, 1200) }
      }
      return null
    })
    assert.ok(assistant.seq)
    return { docId: uploaded.docId, assistantSeq: assistant.seq }
  })

  await step('rebind and unbind a non-primary seat with no retargeting of old messages', async () => {
    const fourth = (await c.helper('/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).sessionId
    createdSessionIds.push(fourth)
    const fourthInitialEvents = (await c.helperEvents(fourth)).events.length
    const snap = await c.snapshot()
    const oldBindingEpoch = snap.seats.find(item => item.id === seatM).bindingEpoch
    const oldMessages = snap.messages.filter(message => message.targetSeatId === seatM).map(message => ({ id: message.id, sessionId: message.targetSessionId }))
    const rebound = await c.must('binding.rebind', { seatId: seatM, sessionId: fourth }, { matrixRevision: snap.matrix.revision, bindingEpoch: oldBindingEpoch })
    assert.equal(rebound.body.result.bindingEpoch, oldBindingEpoch + 1)
    const after = await c.snapshot()
    for (const item of oldMessages) {
      const message = after.messages.find(entry => entry.id === item.id)
      assert.equal(message.targetSessionId, item.sessionId, 'existing message must not be retargeted by rebind')
    }
    assert.equal(after.seats.find(item => item.id === seatM).binding.sessionId, fourth)
    assert.equal((await c.helperEvents(fourth)).events.length, fourthInitialEvents, 'rebind must not wake the new session')
    const seatCurrent = after.seats.find(item => item.id === seatM)
    const primarySeat = after.seats.find(item => item.id === seatP)
    const directive = `请派发：[[primary_send {"targetSeatId":"${seatM}","text":"给新绑定的消息 AUTO_REPLY_MARKER"}]]`
    const sent = await c.must('message.send', { seatId: seatP, text: directive }, { controlEpoch: after.matrix.controlEpoch, bindingEpoch: primarySeat.bindingEpoch })
    const chainId = sent.body.result.chainId
    await waitFor('new binding auto chain to settle', async () => {
      const current = await c.snapshot()
      const chainMessages = current.messages.filter(message => message.chainId === chainId)
      return chainMessages.length === 3 && chainMessages.every(message => message.status === 'ended')
    })
    const newSessionEvents = (await c.helperEvents(fourth)).events
    const firstAuto = (await c.snapshot()).messages.filter(message => message.chainId === chainId).find(message => message.hop === 1)
    assert.ok(newSessionEvents.some(record => record.type === 'event' && record.event.type === 'user/message' && record.event.data.source?.deliveryId === firstAuto.deliveryId))
    const unboundSnap = await c.snapshot()
    await c.must('binding.unbind', { seatId: seatM }, { matrixRevision: unboundSnap.matrix.revision, bindingEpoch: seatCurrent.bindingEpoch })
    const unbound = await c.snapshot()
    assert.equal(unbound.seats.find(item => item.id === seatM).binding, null)
    assert.equal(unbound.matrix.primarySeatId, seatP)
    return { fourthSession: fourth, newBindingWorked: true, unbound: true }
  })

  let messageCountBeforeRestart
  await step('hard interruption leaves an inbox delivery uncertain, forces manual control and never resends it', async () => {
    let snap = await c.snapshot()
    if (snap.matrix.controlMode !== 'auto') {
      await c.must('control.set', { mode: 'auto' }, { matrixRevision: snap.matrix.revision, controlEpoch: snap.matrix.controlEpoch })
    }
    snap = await c.snapshot()
    const targetSession = createdSessionIds[2]
    const slow = await c.must('message.send', { seatId: seatM2, text: 'SLOW_TEST INTERRUPT_ACTIVE' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM2).bindingEpoch,
    })
    await waitFor('interruption target turn claimed', async () => {
      const current = await c.snapshot()
      const message = current.messages.find(item => item.id === slow.body.result.messageId)
      return message && ['claimed', 'committed'].includes(message.status)
    })
    snap = await c.snapshot()
    const pending = await c.must('message.send', { seatId: seatM2, text: 'INBOX_BEFORE_CRASH' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatM2).bindingEpoch,
    })
    const pendingId = pending.body.result.messageId
    await waitFor('second message is durably in the DSH inbox', async () => {
      const current = await c.snapshot()
      return current.messages.find(item => item.id === pendingId)?.status === 'inbox'
    })
    const pendingDelivery = pending.body.result.deliveryId
    const eventsBeforeKill = (await c.helperEvents(targetSession)).events
    assert.ok(!eventsBeforeKill.some(record => record.type === 'event' && record.event.type === 'user/message'
      && (record.event.data.source?.rpcId === pendingDelivery || record.event.data.source?.deliveryId === pendingDelivery)))
    messageCountBeforeRestart = (await c.snapshot()).messages.length
    const sessionCount = (await c.helper('/sessions')).sessions.length
    await hardKillServer(server)
    server = await startServer()
    cookie = await login(server.url)
    c = makeClients(cookie, server.url)
    const after = await c.snapshot()
    assert.equal(after.matrix.controlMode, 'manual')
    assert.equal(after.matrix.primarySeatId, seatP)
    assert.equal(after.seats.find(item => item.id === seatM).binding, null)
    assert.equal(after.messages.length, messageCountBeforeRestart)
    assert.equal((await c.helper('/sessions')).sessions.length, sessionCount)
    const uncertain = after.messages.find(item => item.id === pendingId)
    assert.equal(uncertain.status, 'uncertain')
    assert.ok(uncertain.evidence.some(item => item.kind === 'restart_uncertain'))
    await sleep(800)
    const settled = await c.snapshot()
    assert.equal(settled.messages.length, messageCountBeforeRestart)
    assert.equal(settled.messages.find(item => item.id === pendingId)?.status, 'uncertain', 'restart must not retry an uncertain delivery')
    const eventsAfter = (await c.helperEvents(targetSession)).events
    const userMessagesBefore = eventsBeforeKill.filter(record => record.type === 'event' && record.event.type === 'user/message').length
    const userMessagesAfter = eventsAfter.filter(record => record.type === 'event' && record.event.type === 'user/message').length
    assert.equal(userMessagesAfter, userMessagesBefore, 'recovery must not resend the uncertain inbox message')
    assert.ok(!eventsAfter.some(record => record.type === 'event' && record.event.type === 'user/message'
      && (record.event.data.source?.rpcId === pendingDelivery || record.event.data.source?.deliveryId === pendingDelivery)))
    const reconcile = await c.command('message.reconcile', { messageId: pendingId }, {})
    assert.equal(reconcile.status, 200)
    assert.equal(reconcile.body.result.reconciled, false)
    assert.equal(reconcile.body.result.reason, 'not_found')
    assert.equal((await c.snapshot()).messages.find(item => item.id === pendingId)?.status, 'uncertain')
    const resolved = await c.must('message.resolve', { messageId: pendingId, decision: 'mark_failed', reason: 'owner resolved uncertain inbox after hard kill' }, {})
    assert.equal(resolved.body.result.status, 'failed')
    return { mode: 'manual', messagesPersisted: messageCountBeforeRestart, uncertainId: pendingId, noResend: true }
  })

  await step('online uninstall removes routes, closes streaming and immediately revokes active session tools without a restart', async () => {
    let snap = await c.snapshot()
    const active = await c.must('message.send', { seatId: seatP, text: 'ONLINE_UNINSTALL_ACTIVE_TOOL' }, {
      controlEpoch: snap.matrix.controlEpoch, bindingEpoch: snap.seats.find(item => item.id === seatP).bindingEpoch,
    })
    await waitFor('online uninstall probe message ends', async () => {
      const current = await c.snapshot()
      return current.messages.find(item => item.id === active.body.result.messageId)?.status === 'ended'
    })
    const toolsBefore = (await c.helper(`/sessions/${encodeURIComponent(createdSessionIds[0])}/tools`)).tools
    for (const name of ['matrix_send', 'matrix_task', 'matrix_doc', 'matrix_state']) {
      assert.ok(toolsBefore.includes(name), `missing active Matrix tool before uninstall: ${name}`)
    }
    const wsUrl = new URL(server.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'
    wsUrl.pathname = '/session-matrix/api/v1/stream'
    wsUrl.search = ''
    const socket = new WebSocket(wsUrl.href, { headers: { cookie } })
    await new Promise((resolvePromise, reject) => { socket.once('open', resolvePromise); socket.once('error', reject) })
    const socketFrames = []
    socket.on('message', raw => { try { socketFrames.push(JSON.parse(String(raw))) } catch {} })
    await waitFor('online uninstall WebSocket hello', async () => socketFrames.some(frame => frame.type === 'hello'), 5000)
    let socketClosed = false
    socket.once('close', () => { socketClosed = true })
    await runCli(['plugin', '--profile', PROFILE, 'remove', '@local/dsh-session-matrix'])
    await waitFor('online uninstall route removal', async () => {
      const bootstrap = await c.api('/bootstrap')
      return bootstrap.response.status === 404 ? bootstrap : null
    }, 20000)
    await waitFor('online uninstall revokes active session tools', async () => {
      const toolsAfter = (await c.helper(`/sessions/${encodeURIComponent(createdSessionIds[0])}/tools`)).tools
      return toolsAfter.every(name => !name.startsWith('matrix_')) ? toolsAfter : null
    }, 20000)
    await waitFor('online uninstall closes the Matrix WebSocket', async () => socketClosed ? true : null, 10000)
    const html = await (await fetch(`${c.origin}/`, { headers: { cookie } })).text()
    assert.ok(!html.includes('@local/dsh-session-matrix/client.js'))
    const sessionList = (await c.helper('/sessions')).sessions
    for (const id of createdSessionIds) assert.ok(sessionList.some(item => item.sessionId === id), 'session lost after plugin uninstall')
    try { socket.terminate() } catch {}
    return {
      sessionsPreserved: createdSessionIds.length, routeRemoved: true, clientRemoved: true,
      toolsBefore, toolsAfterRevoked: true, websocketClosed: true, restarted: false,
    }
  })

  await step('verify test used an isolated home and did not touch the production profile path', async () => {
    const profilePackage = JSON.parse(await readFile(join(HOME, 'profiles', PROFILE, 'package.json'), 'utf8'))
    assert.ok(!profilePackage.dsh.profile.bundles.includes('@local/dsh-session-matrix'))
    assert.ok(!HOME.startsWith('/data/.dsh'))
    assert.ok(!HOME.includes('/profiles/web'))
    return { isolatedHome: HOME, productionProfileUntouched: true }
  })

  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: true, at: new Date().toISOString(), dshVersion: '0.3.0-rc.2',
    tarball: TARBALL,
    note: `Real DSH Host + Web run in an isolated DSH_HOME, with @local/dsh-session-matrix ${VERSION} installed from the candidate tarball, using dedicated ordinary sessions and a deterministic test model provider. No production profile or Admin-OS was touched.`,
    steps,
  }, null, 2))
  console.log('E2E PASS')
  await stopServer(server)
  await rm(HOME, { recursive: true, force: true })
} catch (error) {
  try { await stopServer(server) } catch {}
  await mkdir(dirname(EVIDENCE), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify({
    ok: false, at: new Date().toISOString(), dshVersion: '0.3.0-rc.2', error: error.stack ?? String(error), steps,
  }, null, 2))
  console.log('E2E FAIL', error.message)
  console.log(`Isolated test home retained for diagnosis: ${HOME}`)
  process.exitCode = 1
}
