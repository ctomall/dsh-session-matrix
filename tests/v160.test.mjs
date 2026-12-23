import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DshBridge } from '../plugin/host/bridge.js'
import { MatrixService } from '../plugin/host/service.js'
import { MatrixHub } from '../plugin/host/groups.js'
import { MemoryStore } from '../plugin/host/store.js'
import { MatrixUpgradeManager, PACKAGE_NAME } from '../plugin/host/upgrade.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('DshBridge caches the session list and coalesces concurrent readers', async () => {
  let listCalls = 0
  let release
  const gate = new Promise(resolve => { release = resolve })
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async list() {
          listCalls += 1
          await gate
          return { items: [{ sessionId: 'session-cached', running: false }] }
        },
      }
    },
  })
  const first = bridge.describeSessions()
  const second = bridge.describeSessions()
  await sleep(0)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(listCalls, 1)
  assert.equal(a[0].sessionId, 'session-cached')
  assert.equal(b[0].sessionId, 'session-cached')
  await bridge.describeSessions()
  assert.equal(listCalls, 1, 'a warm session list should not be read again')
  await bridge.describeSessions({ fresh: true })
  assert.equal(listCalls, 2, 'explicit fresh reads must bypass the cache')
})

test('DshBridge falls back to the last session rows when a refresh fails', async () => {
  let listCalls = 0
  let failing = false
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async list() {
          listCalls += 1
          if (failing) throw new Error('session list unavailable')
          return { items: [{ sessionId: 'session-stale', running: true }] }
        },
      }
    },
  })
  const warm = await bridge.describeSessions()
  assert.equal(warm[0].running, true)
  failing = true
  bridge.sessionListCache.at = 0
  const stale = await bridge.describeSessions()
  assert.equal(listCalls, 2)
  assert.equal(stale[0].sessionId, 'session-stale')
})

test('DshBridge invalidates cached session rows when the host reports a session change', async () => {
  let listCalls = 0
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async list() {
          listCalls += 1
          return { items: listCalls === 1 ? [{ sessionId: 'session-old' }] : [{ sessionId: 'session-old' }, { sessionId: 'session-new' }] }
        },
      }
    },
  })
  const first = await bridge.describeSessions()
  assert.equal(first.length, 1)
  await bridge.describeSessions()
  assert.equal(listCalls, 1)
  bridge.invalidateSessionList()
  const changed = await bridge.describeSessions()
  assert.equal(listCalls, 2)
  assert.deepEqual(changed.map(session => session.sessionId), ['session-old', 'session-new'])
})

test('DshBridge reads pane snapshots in parallel and serves a short-lived cache', async () => {
  let eventsCalls = 0
  let active = 0
  let maxActive = 0
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async events() {
          eventsCalls += 1
          active += 1
          maxActive = Math.max(maxActive, active)
          await sleep(25)
          active -= 1
          return {
            records: [{
              type: 'event',
              event: {
                seq: eventsCalls,
                type: 'assistant/message',
                data: { message: { content: [{ type: 'text', text: 'pane text' }] } },
              },
            }],
          }
        },
      }
    },
  })
  const seats = [1, 2, 3, 4].map(index => ({
    id: `seat-${index}`,
    binding: { id: `binding-${index}`, bindingEpoch: 1, sessionId: `session-${index}` },
  }))
  const panes = await bridge.paneSnapshot(seats)
  assert.equal(panes.length, 4)
  assert.equal(eventsCalls, 4)
  assert.ok(maxActive >= 2, `expected parallel pane reads, saw max concurrency ${maxActive}`)
  assert.equal(panes[0].activities[0].text, 'pane text')
  const cached = await bridge.paneSnapshot(seats)
  assert.equal(eventsCalls, 4, 'pane reads inside the cache window should not reach DSH')
  assert.equal(cached.length, 4)
})

test('service bootstrap only reads pane snapshots when they are requested', async () => {
  let paneCalls = 0
  let sessionCalls = 0
  const bridge = {
    async describeSessions() { sessionCalls += 1; return [] },
    async paneSnapshot() { paneCalls += 1; return [] },
  }
  const service = new MatrixService({ store: new MemoryStore(), bridge })
  await service.init()
  const overview = await service.bootstrap({ protocolVersion: 1, includePanes: false })
  assert.equal(paneCalls, 0)
  assert.equal(sessionCalls, 1)
  assert.equal(Object.hasOwn(overview, 'panes'), false)
  await service.bootstrap({ protocolVersion: 1 })
  assert.equal(paneCalls, 1)
})

test('upgrade status reuses a short-lived cached check and explicit check refreshes it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-upgrade-cache-'))
  const version = '1.6.0'
  const nextVersion = '1.6.1'
  const content = 'cached release tarball'
  const tarball = 'next.tgz'
  await writeFile(join(directory, tarball), content)
  await writeFile(join(directory, 'session-matrix-release.json'), JSON.stringify({
    name: PACKAGE_NAME,
    version: nextVersion,
    tarball,
    sha256: createHash('sha256').update(content).digest('hex'),
  }))
  let listCalls = 0
  const manager = {
    async listBundles() {
      listCalls += 1
      return [{ name: PACKAGE_NAME, version, source: `file:${join(directory, 'installed.tgz')}`, installed: true }]
    },
  }
  const upgrader = new MatrixUpgradeManager({ getPluginManager: () => manager, env: {} })
  try {
    const first = await upgrader.status()
    const second = await upgrader.status()
    assert.equal(first.available, true)
    assert.equal(second.available, true)
    assert.equal(listCalls, 1, 'automatic status checks should reuse the cache')
    const checked = await upgrader.check()
    assert.equal(checked.latest.version, nextVersion)
    assert.equal(listCalls, 2, 'the explicit check button must refresh the status')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('compact bootstrap trims heavy message, chain and task fields while keeping detail routes complete', async () => {
  const hub = new MatrixHub({ store: new MemoryStore(), bridge: {}, clock: () => Date.now() })
  await hub.init()
  const service = hub.services.get(hub.groups[0].id)
  service.state.messages = {
    msg_compact: {
      id: 'msg_compact', deliveryId: 'del_compact', chainId: 'chain_compact', hop: 1,
      origin: 'agent', originSeatId: 'seat_a', targetSeatId: 'seat_b',
      text: 'compact message', status: 'queued',
      createdAt: '2026-12-20T00:00:00.000Z', queuedAt: '2026-12-20T00:00:01.000Z',
      requiresManualRelease: true, freezeReason: 'manual_control',
      evidence: Array.from({ length: 7 }, (_, index) => ({ kind: 'claimed', at: `2026-12-20T00:00:0${index}.000Z` })),
      authorization: { token: 'internal-authorization' }, wakeReservationId: 'wake_x', targetSessionId: 'session_x',
    },
  }
  service.state.chains = {
    chain_compact: {
      id: 'chain_compact', state: 'active', breaker: null,
      limits: { maxHop: 6 }, counters: { messages: 1 }, edgeCounts: { edge: 1 },
      rootMessageId: 'msg_compact', rootSeatId: 'seat_a', rootKind: 'human',
    },
  }
  service.state.tasks = [{
    id: 'task_compact', title: '紧凑任务', description: '任务说明', status: 'open', acceptance: 'pending', version: 1,
    dependencies: [], assignments: [{
      id: 'assign_compact', seatId: 'seat_a', messageId: 'msg_compact', claimedBy: 'auto',
      bindingId: 'binding_a', bindingEpoch: 1, supersededAt: null, createdAt: '2026-12-20T00:00:00.000Z',
    }],
    artifactRefs: [], notes: ['a note'], alerts: [], acceptanceHistory: [{ at: '2026-12-20T00:00:00.000Z' }],
    stage: { current: 'queued' }, claimSeatId: 'seat_a', acceptedBy: null,
    createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
  }]

  const compact = await hub.bootstrap({ compact: true, includePanes: false })
  const compactMessage = compact.messages.find(message => message.id === 'msg_compact')
  const compactChain = compact.chains.find(chain => chain.id === 'chain_compact')
  const compactTask = compact.tasks.find(task => task.id === 'task_compact')
  assert.equal(compactMessage.evidence.length, 4)
  assert.equal(compactMessage.evidenceTotal, 7)
  assert.equal('authorization' in compactMessage, false)
  assert.equal('wakeReservationId' in compactMessage, false)
  assert.equal('targetSessionId' in compactMessage, false)
  assert.equal('limits' in compactChain, false)
  assert.equal('counters' in compactChain, false)
  assert.equal('acceptanceHistory' in compactTask, false)
  assert.equal('stage' in compactTask, false)
  assert.equal(compactTask.assignments[0].seatId, 'seat_a')

  const full = await hub.bootstrap({ includePanes: false })
  const fullMessage = full.messages.find(message => message.id === 'msg_compact')
  const fullChain = full.chains.find(chain => chain.id === 'chain_compact')
  const fullTask = full.tasks.find(task => task.id === 'task_compact')
  assert.equal(fullMessage.evidence.length, 7)
  assert.equal(fullMessage.authorization.token, 'internal-authorization')
  assert.deepEqual(fullChain.limits, { maxHop: 6 })
  assert.equal(fullTask.acceptanceHistory.length, 1)

  const detail = hub.messageDetail('msg_compact')
  assert.equal(detail.evidence.length, 7)
  assert.equal(detail.authorization.token, 'internal-authorization')
  assert.equal(hub.messageDetail('msg_missing'), null)
})
