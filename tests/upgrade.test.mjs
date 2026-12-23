import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MatrixUpgradeManager,
  compareVersions,
  isNewerVersion,
  PACKAGE_NAME,
} from '../plugin/host/upgrade.js'

const VERSION = '1.2.7'
const NEW_VERSION = '1.2.8'
const RELEASE_FILE = 'session-matrix-release.json'

function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

async function createRelease({ tarball = 'next.tgz', version = NEW_VERSION, sha256, manifestTarball = tarball } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-upgrade-test-'))
  const content = `test tarball ${version}`
  await writeFile(join(directory, tarball), content)
  await writeFile(join(directory, 'local-dsh-session-matrix-1.2.7.tgz'), 'installed tarball')
  const manifest = {
    name: PACKAGE_NAME,
    version,
    tarball: manifestTarball,
    sha256: sha256 ?? digest(content),
    publishedAt: '2026-12-18T10:00:00.000Z',
  }
  await writeFile(join(directory, RELEASE_FILE), JSON.stringify(manifest))
  return { directory, manifest, content }
}

function fakeManager({ version = VERSION, source, update, installed = true, versions = [], installResult, updateResult } = {}) {
  const calls = { listBundles: 0, listVersions: 0, installBundle: [], updateBundle: [] }
  return {
    calls,
    async listBundles() {
      calls.listBundles += 1
      return installed ? [{ name: PACKAGE_NAME, version, source, ...(update ? { update } : {}), installed: true }] : []
    },
    async listVersions() {
      calls.listVersions += 1
      return { status: 'listed', installed: version, versions }
    },
    async installBundle(spec, options) {
      calls.installBundle.push({ spec, options })
      return installResult ?? { changed: true, application: 'applied', stage: 'install', target: PACKAGE_NAME, version: options.expected.version }
    },
    async updateBundle(name, targetVersion, options) {
      calls.updateBundle.push({ name, targetVersion, options })
      return updateResult ?? { from: version, to: targetVersion, step: 'install', result: { application: 'applied' } }
    },
  }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for upgrade test condition')
}

test('semantic version comparison orders stable releases and prereleases', () => {
  assert.equal(compareVersions('1.2.7', '1.2.7'), 0)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.2.7', '1.2.8'), -1)
  assert.equal(compareVersions('1.2.8', '1.2.8-rc.1'), 1)
  assert.equal(compareVersions('1.2.8-rc.2', '1.2.8-rc.1'), 1)
  assert.equal(isNewerVersion('1.2.8', '1.2.7'), true)
  assert.equal(isNewerVersion('1.2.7', '1.2.8'), false)
  assert.equal(isNewerVersion('not-a-version', '1.2.7'), false)
})

test('local release manifest detects an update and one-click install calls pluginManager with the exact package', async () => {
  const release = await createRelease()
  const manager = fakeManager({
    source: `file:${join(release.directory, 'local-dsh-session-matrix-1.2.7.tgz')}`,
  })
  const upgrader = new MatrixUpgradeManager({ getPluginManager: () => manager, env: {} })
  try {
    const status = await upgrader.status()
    assert.equal(status.currentVersion, VERSION)
    assert.equal(status.available, true)
    assert.equal(status.latest.version, NEW_VERSION)
    assert.equal(status.latest.sha256, release.manifest.sha256)
    assert.equal(status.checkRequired, false)
    assert.equal(status.error, null)

    const started = await upgrader.startUpgrade()
    assert.equal(started.started, true)
    assert.equal(started.targetVersion, NEW_VERSION)
    await waitFor(() => manager.calls.installBundle.length === 1)
    await waitFor(() => upgrader.inFlight === null)
    const call = manager.calls.installBundle[0]
    assert.equal(call.spec, `file:${join(release.directory, release.manifest.tarball)}`)
    assert.deepEqual(call.options.expected, { name: PACKAGE_NAME, version: NEW_VERSION })
    assert.equal(call.options.enabled, true)
    assert.equal(upgrader.lastUpgrade.status, 'applied')
    assert.equal(upgrader.lastUpgrade.targetVersion, NEW_VERSION)
  } finally {
    await rm(release.directory, { recursive: true, force: true })
  }
})

test('release manifest rejects bad SHA-256, path traversal, and same-version releases', async () => {
  const badSha = await createRelease({ sha256: '0'.repeat(64) })
  const badShaManager = fakeManager({ source: `file:${join(badSha.directory, 'local-dsh-session-matrix-1.2.7.tgz')}` })
  const badShaUpgrader = new MatrixUpgradeManager({ getPluginManager: () => badShaManager, env: {} })
  try {
    const status = await badShaUpgrader.status()
    assert.equal(status.available, false)
    assert.equal(status.error.code, 'upgrade_integrity_failed')
    await assert.rejects(() => badShaUpgrader.startUpgrade(), error => error.code === 'upgrade_integrity_failed')
  } finally {
    await rm(badSha.directory, { recursive: true, force: true })
  }

  const traversal = await createRelease({ manifestTarball: '../escaped.tgz' })
  const traversalManager = fakeManager({ source: `file:${join(traversal.directory, 'local-dsh-session-matrix-1.2.7.tgz')}` })
  const traversalUpgrader = new MatrixUpgradeManager({ getPluginManager: () => traversalManager, env: {} })
  try {
    const status = await traversalUpgrader.status()
    assert.equal(status.available, false)
    assert.equal(status.error.code, 'upgrade_target_invalid')
  } finally {
    await rm(traversal.directory, { recursive: true, force: true })
  }

  const current = await createRelease({ version: VERSION })
  const currentManager = fakeManager({ source: `file:${join(current.directory, 'local-dsh-session-matrix-1.2.7.tgz')}` })
  const currentUpgrader = new MatrixUpgradeManager({ getPluginManager: () => currentManager, env: {} })
  try {
    const status = await currentUpgrader.status()
    assert.equal(status.available, false)
    await assert.rejects(() => currentUpgrader.startUpgrade(), error => error.code === 'upgrade_not_available')
  } finally {
    await rm(current.directory, { recursive: true, force: true })
  }
})

test('registry releases use listVersions for explicit checks and updateBundle for installation', async () => {
  const manager = fakeManager({
    version: VERSION,
    source: `@local/dsh-session-matrix@${VERSION}`,
    update: 'registry',
    versions: [
      { version: '1.2.9', bundle: true, prerelease: true },
      { version: NEW_VERSION, bundle: true, prerelease: false },
      { version: '1.2.7', bundle: true, prerelease: false },
    ],
  })
  const upgrader = new MatrixUpgradeManager({ getPluginManager: () => manager, env: {} })
  const automatic = await upgrader.status()
  assert.equal(automatic.checkRequired, true)
  assert.equal(automatic.available, false)
  assert.equal(manager.calls.listVersions, 0)

  const checked = await upgrader.check()
  assert.equal(manager.calls.listVersions, 1)
  assert.equal(checked.available, true)
  assert.equal(checked.latest.version, NEW_VERSION)
  const started = await upgrader.startUpgrade()
  assert.equal(started.started, true)
  await waitFor(() => manager.calls.updateBundle.length === 1)
  await waitFor(() => upgrader.inFlight === null)
  assert.equal(manager.calls.updateBundle[0].name, PACKAGE_NAME)
  assert.equal(manager.calls.updateBundle[0].targetVersion, NEW_VERSION)
  assert.equal(upgrader.lastUpgrade.status, 'applied')
})

test('SESSION_MATRIX_RELEASE_DIR overrides the local release directory for isolated upgrade acceptance', async () => {
  const installed = await mkdtemp(join(tmpdir(), 'matrix-upgrade-installed-'))
  const release = await createRelease()
  await writeFile(join(installed, 'local-dsh-session-matrix-1.2.7.tgz'), 'old')
  const manager = fakeManager({ source: `file:${join(installed, 'local-dsh-session-matrix-1.2.7.tgz')}` })
  const upgrader = new MatrixUpgradeManager({
    getPluginManager: () => manager,
    env: { SESSION_MATRIX_RELEASE_DIR: release.directory },
  })
  try {
    const status = await upgrader.status()
    assert.equal(status.available, true)
    assert.equal(status.source.kind, 'local')
    assert.equal(status.latest.version, NEW_VERSION)
  } finally {
    await rm(installed, { recursive: true, force: true })
    await rm(release.directory, { recursive: true, force: true })
  }
})
