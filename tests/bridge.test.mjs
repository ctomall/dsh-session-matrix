import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DshBridge } from '../plugin/host/bridge.js'

test('session summaries expose only the token usage projection and never leak projection internals', async () => {
  const bridge = new DshBridge({
    get(name) {
      if (name !== 'sessionController') return null
      return {
        async list() {
          return {
            items: [
              {
                sessionId: 'session-with-usage',
                running: true,
                agentAvailable: true,
                blank: false,
                parentSessionId: null,
                origin: null,
                cwd: '/tmp/workspace',
                formatStatus: 'current',
                projections: {
                  kind: 'sequenced',
                  asOfSeq: 12,
                  values: {
                    tokenUsage: {
                      uncachedInputTokens: 120,
                      cacheReadTokens: 340,
                      cacheWriteTokens: 56,
                      outputTokens: 78,
                    },
                    anotherProjection: { secret: 'do not expose' },
                  },
                },
              },
              { sessionId: 'session-without-usage', running: false, agentAvailable: false },
            ],
          }
        },
      }
    },
  })
  const sessions = await bridge.describeSessions()
  assert.deepEqual(sessions[0].tokenUsage, {
    uncachedInputTokens: 120,
    cacheReadTokens: 340,
    cacheWriteTokens: 56,
    outputTokens: 78,
  })
  assert.equal(sessions[1].tokenUsage, null)
  assert.equal(Object.hasOwn(sessions[0], 'projections'), false)
  assert.equal(JSON.stringify(sessions).includes('do not expose'), false)
})

function provisioningContext(overrides = {}) {
  const calls = {
    create: [], rename: [], append: [], flush: 0, resolve: 0, archive: 0,
  }
  const session = {
    append(type, data, options) {
      calls.append.push({ type, data, options })
      return { seq: 7, data: { message: { id: data.message.id } } }
    },
  }
  const services = {
    sessionController: {
      async create(request) {
        calls.create.push(request)
        return { sessionId: 'session-new', agentPreset: request.agentPreset ?? 'standard' }
      },
      async rename(request) {
        calls.rename.push(request)
        return { title: request.title, seq: 8 }
      },
    },
    sessions: {
      get(sessionId) { return sessionId === 'session-new' ? session : undefined },
      async flush() { calls.flush += 1; return true },
    },
    workspaceRegistry: {
      async resolveByPath(path) {
        return overrides.workspace === false ? undefined : { id: 'workspace-admin', path }
      },
      async archiveSession() { calls.archive += 1 },
    },
    agentPresets: {
      async resolve(id) {
        calls.resolve += 1
        if (overrides.invalidPreset && id === overrides.invalidPreset) throw new Error('not found')
        return { id }
      },
      async remoteExportList() {
        return {
          presets: [
            { id: 'standard', name: 'Standard', isDefault: true },
            { id: 'cordis', name: 'Cordis', isDefault: false },
          ],
        }
      },
    },
  }
  const ctx = {
    get(name) {
      if (overrides.failAppend && name === 'sessions') {
        return {
          get() { return { append() { throw new Error('append denied') } } },
          async flush() {},
        }
      }
      return services[name] ?? null
    },
  }
  return { bridge: new DshBridge(ctx), calls }
}

test('member provisioning creates an ordinary project session and leaves persona delivery to Matrix envelopes', async () => {
  const { bridge, calls } = provisioningContext()
  const created = await bridge.createProjectSession({
    projectPath: '/tmp/admin-os',
    agentPreset: 'standard',
    title: '前端',
    label: '前端',
    persona: '你是资深前端工程师，负责界面实现与交互验证。',
  })
  assert.equal(created.sessionId, 'session-new')
  assert.equal(created.agentPreset, 'standard')
  assert.equal(created.workspaceId, 'workspace-admin')
  assert.equal(created.titleApplied, true)
  assert.deepEqual(calls.create, [{ workspaceId: 'workspace-admin', agentPreset: 'standard' }])
  assert.deepEqual(calls.rename, [{ sessionId: 'session-new', title: '前端' }])
  // DSH 0.3.0-rc.2 rejects a developer/message outside an open turn/step.
  // The persona stays on the seat and is included in later Matrix envelopes.
  assert.equal(calls.append.length, 0)
  assert.equal(created.personaMessageId, null)
  assert.equal(created.personaSeq, null)
})

test('member provisioning falls back to the project cwd when no workspace is registered', async () => {
  const { bridge, calls } = provisioningContext({ workspace: false })
  const created = await bridge.createProjectSession({
    projectPath: '/tmp/plain-project',
    title: '研究',
    label: '研究',
    persona: '你负责资料研究。',
  })
  assert.equal(created.workspaceId, null)
  assert.deepEqual(calls.create, [{ cwd: '/tmp/plain-project' }])
  assert.equal(calls.resolve, 0)
  assert.equal(calls.append.length, 0)
})

test('member provisioning rejects an unknown agent preset before creating a session', async () => {
  const { bridge, calls } = provisioningContext({ invalidPreset: 'missing' })
  await assert.rejects(
    bridge.createProjectSession({
      projectPath: '/tmp/admin-os',
      agentPreset: 'missing',
      title: '验证',
      label: '验证',
      persona: '你负责验证。',
    }),
    error => error.code === 'agent_preset_not_found',
  )
  assert.equal(calls.create.length, 0)
  assert.equal(calls.append.length, 0)
})

test('member provisioning does not write session history even when the sessions service rejects appends', async () => {
  const { bridge, calls } = provisioningContext({ failAppend: true })
  const created = await bridge.createProjectSession({
    projectPath: '/tmp/admin-os',
    title: '失败',
    label: '失败',
    persona: '人设写入测试。',
  })
  assert.equal(created.sessionId, 'session-new')
  assert.equal(calls.create.length, 1)
  assert.equal(calls.append.length, 0)
  assert.equal(calls.archive, 0)
})

test('agent preset list exposes the default and available presets', async () => {
  const { bridge } = provisioningContext()
  const roster = await bridge.listAgentPresets()
  assert.equal(roster.available, true)
  assert.equal(roster.defaultAgentPreset, 'standard')
  assert.deepEqual(roster.presets.map(item => item.id), ['standard', 'cordis'])
  assert.equal(roster.presets[0].isDefault, true)
})
