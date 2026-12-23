import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MatrixError } from './util.js'

const PACKAGE_JSON = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const PACKAGE_NAME = PACKAGE_JSON.name
const FALLBACK_VERSION = PACKAGE_JSON.version
const RELEASE_FILE = 'session-matrix-release.json'
const STATUS_CACHE_TTL_MS = 15000

function versionParts(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

export function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1
  }
  if (!a.pre.length && !b.pre.length) return 0
  if (!a.pre.length) return 1
  if (!b.pre.length) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.pre[index]
    const y = b.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const numericX = /^\d+$/.test(x)
    const numericY = /^\d+$/.test(y)
    if (numericX && numericY) return Number(x) > Number(y) ? 1 : -1
    if (numericX !== numericY) return numericX ? -1 : 1
    return x > y ? 1 : -1
  }
  return 0
}

export function isNewerVersion(candidate, current) {
  return versionParts(candidate) != null && versionParts(current) != null && compareVersions(candidate, current) > 0
}

function fileSpecToPath(source) {
  if (typeof source !== 'string') return null
  if (source.startsWith('link:')) source = `file:${source.slice(5)}`
  if (!source.startsWith('file:')) return null
  const raw = source.slice(5)
  if (!raw) return null
  if (raw.startsWith('//')) {
    try { return fileURLToPath(`file:${raw}`) } catch { return null }
  }
  if (isAbsolute(raw)) return raw
  return resolve(raw)
}

async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function publicCandidate(candidate) {
  if (!candidate) return null
  return {
    version: candidate.version,
    sha256: candidate.sha256 ?? null,
    tarball: candidate.tarball ?? null,
    publishedAt: candidate.publishedAt ?? null,
    source: candidate.source,
  }
}

export class MatrixUpgradeManager {
  constructor({
    getPluginManager,
    logger,
    currentVersion = FALLBACK_VERSION,
    packageName = PACKAGE_NAME,
    env = process.env,
  }) {
    this.getPluginManager = getPluginManager
    this.logger = logger
    this.currentVersion = currentVersion
    this.packageName = packageName
    this.env = env
    this.inFlight = null
    this.lastUpgrade = null
    this.cachedCheck = null
    this.statusCache = null
    this.statusInFlight = null
  }

  pluginManager() {
    let manager = null
    try { manager = this.getPluginManager?.() ?? null } catch {}
    if (!manager) throw new MatrixError('upgrade_unavailable', 'DSH pluginManager 服务不可用，无法在线升级。')
    return manager
  }

  upgradeState() {
    return {
      inFlight: this.inFlight ? { ...this.inFlight, target: publicCandidate(this.inFlight.target) } : null,
      lastUpgrade: this.lastUpgrade ? { ...this.lastUpgrade } : null,
    }
  }

  async installedBundle() {
    const manager = this.pluginManager()
    if (typeof manager.listBundles !== 'function') {
      throw new MatrixError('upgrade_unavailable', 'DSH pluginManager 不支持读取插件包信息。')
    }
    let bundles
    try {
      bundles = await manager.listBundles({ names: [this.packageName] })
    } catch (error) {
      throw new MatrixError('upgrade_unavailable', `无法读取当前插件包：${error?.message ?? error}`)
    }
    const bundle = Array.isArray(bundles) ? bundles.find(item => item?.name === this.packageName) : null
    if (!bundle) throw new MatrixError('upgrade_unavailable', `未找到已安装的插件包 ${this.packageName}。`)
    if (bundle.error) throw new MatrixError('upgrade_unavailable', `已安装插件包存在错误：${bundle.error.code ?? bundle.error}`)
    return bundle
  }

  releaseSource(bundle) {
    if (this.env.SESSION_MATRIX_RELEASE_DIR) {
      return { kind: 'local', directory: resolve(this.env.SESSION_MATRIX_RELEASE_DIR), label: '本地发布目录' }
    }
    const fromSource = fileSpecToPath(bundle?.source)
    if (fromSource) {
      return { kind: 'local', directory: fromSource.endsWith('.tgz') || fromSource.endsWith('.tar.gz') ? dirname(fromSource) : fromSource, label: '本地发布目录' }
    }
    if (bundle?.update === 'registry') return { kind: 'registry', label: '插件仓库' }
    if (bundle?.update === 'git') return { kind: 'git', label: 'Git 发布源' }
    return null
  }

  async localCandidate(source) {
    const manifestPath = join(source.directory, RELEASE_FILE)
    let raw
    try {
      const info = await stat(manifestPath)
      if (!info.isFile() || info.size > 64 * 1024) throw new Error('发布清单大小异常。')
      raw = await readFile(manifestPath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw new MatrixError('upgrade_unavailable', `发布清单不可读：${error?.message ?? error}`)
    }
    let manifest
    try { manifest = JSON.parse(raw) }
    catch { throw new MatrixError('upgrade_target_invalid', '发布清单不是有效 JSON。') }
    if (!manifest || typeof manifest !== 'object') throw new MatrixError('upgrade_target_invalid', '发布清单格式无效。')
    if (manifest.name !== this.packageName) throw new MatrixError('upgrade_target_invalid', '发布清单的包名与当前插件不一致。')
    if (!versionParts(manifest.version)) throw new MatrixError('upgrade_target_invalid', '发布清单缺少有效版本号。')
    if (typeof manifest.tarball !== 'string' || !manifest.tarball || isAbsolute(manifest.tarball)) {
      throw new MatrixError('upgrade_target_invalid', '发布清单的 tarball 必须是相对路径。')
    }
    const tarballPath = resolve(source.directory, manifest.tarball)
    const rel = relative(source.directory, tarballPath)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new MatrixError('upgrade_target_invalid', '发布清单的 tarball 路径越界。')
    }
    if (typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
      throw new MatrixError('upgrade_target_invalid', '发布清单缺少有效的 sha256。')
    }
    let info
    try { info = await stat(tarballPath) } catch { throw new MatrixError('upgrade_integrity_failed', '发布包不存在。') }
    if (!info.isFile()) throw new MatrixError('upgrade_integrity_failed', '发布包不是文件。')
    const sha256 = await sha256File(tarballPath)
    if (sha256.toLowerCase() !== manifest.sha256.toLowerCase()) {
      throw new MatrixError('upgrade_integrity_failed', '发布包 SHA-256 与发布清单不一致。')
    }
    return {
      source: 'local',
      version: manifest.version,
      sha256,
      tarball: manifest.tarball,
      tarballPath,
      publishedAt: manifest.publishedAt ?? null,
      directory: source.directory,
    }
  }

  async registryCandidate() {
    const manager = this.pluginManager()
    if (typeof manager.listVersions !== 'function') {
      throw new MatrixError('upgrade_unavailable', 'DSH pluginManager 不支持查询可用版本。')
    }
    let list
    try { list = await manager.listVersions(this.packageName) }
    catch (error) { throw new MatrixError('upgrade_unavailable', `无法查询插件仓库版本：${error?.message ?? error}`) }
    if (list?.status !== 'listed') {
      throw new MatrixError('upgrade_unavailable', list?.reason ?? '插件仓库没有返回可用版本。')
    }
    const candidates = Array.isArray(list.versions) ? list.versions.filter(item => item?.bundle && !item.incompatible) : []
    const stable = candidates.find(item => !item.prerelease)
    const chosen = stable ?? candidates[0] ?? null
    if (!chosen) return null
    return {
      source: 'registry',
      version: chosen.version,
      sha256: null,
      tarball: null,
      publishedAt: chosen.publishedAt ?? null,
      bundle: true,
    }
  }

  async inspect({ automatic = false } = {}) {
    const bundle = await this.installedBundle()
    const currentVersion = bundle.version ?? this.currentVersion
    const source = this.releaseSource(bundle)
    if (!source) throw new MatrixError('upgrade_unavailable', '当前插件不是可通过在线升级的发布包。')
    if (source.kind === 'local') {
      const candidate = await this.localCandidate(source)
      return {
        currentVersion,
        source: { kind: 'local', label: source.label },
        candidate,
        available: !!candidate && isNewerVersion(candidate.version, currentVersion),
        checkRequired: false,
        checkedAt: new Date().toISOString(),
      }
    }
    if (source.kind === 'registry') {
      if (automatic) {
        if (this.cachedCheck) return { ...this.cachedCheck, currentVersion }
        return {
          currentVersion,
          source: { kind: 'registry', label: source.label },
          candidate: null,
          available: false,
          checkRequired: true,
          checkedAt: null,
        }
      }
      const candidate = await this.registryCandidate()
      const result = {
        currentVersion,
        source: { kind: 'registry', label: source.label },
        candidate,
        available: !!candidate && isNewerVersion(candidate.version, currentVersion),
        checkRequired: false,
        checkedAt: new Date().toISOString(),
      }
      this.cachedCheck = result
      return result
    }
    throw new MatrixError('upgrade_unavailable', `暂不支持 ${source.kind} 发布源的在线升级。`)
  }

  publicStatus(result) {
    return {
      currentVersion: result.currentVersion,
      source: result.source ?? null,
      latest: publicCandidate(result.candidate),
      available: result.available === true,
      checkRequired: result.checkRequired === true,
      checkedAt: result.checkedAt ?? null,
      error: result.error ?? null,
      upgrade: this.upgradeState(),
    }
  }

  async status() {
    const now = Date.now()
    if (this.statusCache && now - this.statusCache.at < STATUS_CACHE_TTL_MS) {
      return { ...this.statusCache.value, upgrade: this.upgradeState() }
    }
    if (this.statusInFlight) return this.statusInFlight
    const request = (async () => {
      let value
      try {
        const result = await this.inspect({ automatic: true })
        value = this.publicStatus({ ...result, error: null })
      } catch (error) {
        value = this.publicStatus({
          currentVersion: this.currentVersion,
          source: null,
          candidate: null,
          available: false,
          checkRequired: false,
          checkedAt: new Date().toISOString(),
          error: { code: error?.code ?? 'upgrade_unavailable', message: error?.message ?? String(error) },
        })
      }
      this.statusCache = { at: Date.now(), value }
      return { ...value, upgrade: this.upgradeState() }
    })()
    const tracked = request.finally(() => {
      if (this.statusInFlight === tracked) this.statusInFlight = null
    })
    this.statusInFlight = tracked
    return tracked
  }

  async check() {
    let value
    try {
      const result = await this.inspect({ automatic: false })
      value = this.publicStatus({ ...result, error: null })
    } catch (error) {
      value = this.publicStatus({
        currentVersion: this.currentVersion,
        source: null,
        candidate: null,
        available: false,
        checkRequired: false,
        checkedAt: new Date().toISOString(),
        error: { code: error?.code ?? 'upgrade_unavailable', message: error?.message ?? String(error) },
      })
    }
    this.statusCache = { at: Date.now(), value }
    return { ...value, upgrade: this.upgradeState() }
  }

  async startUpgrade() {
    if (this.inFlight) throw new MatrixError('upgrade_already_running', '已有在线升级正在进行。')
    let result
    try { result = await this.inspect({ automatic: false }) }
    catch (error) {
      throw new MatrixError(error?.code ?? 'upgrade_unavailable', error?.message ?? String(error))
    }
    if (!result.available || !result.candidate) {
      throw new MatrixError('upgrade_not_available', '当前没有可安装的新版本。')
    }
    const candidate = result.candidate
    const requestId = `matrix-upgrade-${Date.now()}-${randomUUID().replaceAll('-', '').slice(0, 20)}`
    const startedAt = new Date().toISOString()
    this.inFlight = { requestId, targetVersion: candidate.version, target: candidate, startedAt }
    this.lastUpgrade = null
    this.statusCache = null
    const target = publicCandidate(candidate)
    setImmediate(() => {
      void this.runInstall(candidate, requestId).then(outcome => {
        this.lastUpgrade = {
          status: outcome.application === 'applied' ? 'applied'
            : outcome.application === 'restart-required' ? 'restart-required'
              : outcome.application === 'cancelled' ? 'cancelled' : 'failed',
          targetVersion: candidate.version,
          startedAt,
          finishedAt: new Date().toISOString(),
          application: outcome.application ?? 'failed',
          error: outcome.error ? { code: outcome.error.code, message: outcome.error.diagnostic ?? outcome.error.code } : null,
        }
      }).catch(error => {
        this.lastUpgrade = {
          status: 'failed',
          targetVersion: candidate.version,
          startedAt,
          finishedAt: new Date().toISOString(),
          error: { code: error?.code ?? 'upgrade_failed', message: error?.message ?? String(error) },
        }
      }).finally(() => {
        this.statusCache = null
        if (this.inFlight?.requestId === requestId) this.inFlight = null
      })
    })
    return {
      started: true,
      requestId,
      currentVersion: result.currentVersion,
      targetVersion: candidate.version,
      target,
      source: result.source,
      upgrade: this.upgradeState(),
    }
  }

  async runInstall(candidate, requestId) {
    const manager = this.pluginManager()
    if (candidate.source === 'local') {
      if (!candidate.tarballPath) throw new MatrixError('upgrade_integrity_failed', '发布包路径缺失。')
      const actual = await sha256File(candidate.tarballPath)
      if (actual.toLowerCase() !== String(candidate.sha256).toLowerCase()) {
        throw new MatrixError('upgrade_integrity_failed', '升级前校验发现发布包已被修改。')
      }
      return manager.installBundle(`file:${candidate.tarballPath}`, {
        enabled: true,
        saveExact: true,
        expected: { name: this.packageName, version: candidate.version },
        requestId,
      })
    }
    if (candidate.source === 'registry') {
      const update = await manager.updateBundle(this.packageName, candidate.version, { requestId })
      return update?.result ?? update
    }
    throw new MatrixError('upgrade_unavailable', `不支持 ${candidate.source} 发布源的安装。`)
  }
}

export { PACKAGE_NAME, FALLBACK_VERSION, RELEASE_FILE, versionParts }
