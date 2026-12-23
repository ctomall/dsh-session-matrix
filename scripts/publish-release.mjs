import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGIN = resolve(ROOT, 'plugin')
const DIST = resolve(ROOT, 'dist')
const RELEASE_FILE = resolve(DIST, 'session-matrix-release.json')
const VERSION = process.env.MATRIX_VERSION || JSON.parse(await readFile(resolve(PLUGIN, 'package.json'), 'utf8')).version
const TARBALL = process.env.MATRIX_TARBALL || resolve(DIST, `local-dsh-session-matrix-${VERSION}.tgz`)
const CHECKSUM = `${TARBALL}.sha256`

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

const manifest = JSON.parse(await readFile(resolve(PLUGIN, 'package.json'), 'utf8'))
assert.equal(manifest.version, VERSION, `plugin/package.json version must be ${VERSION}`)
assert.equal(manifest.name, '@local/dsh-session-matrix')
const info = await stat(TARBALL).catch(() => null)
assert.ok(info?.isFile(), `Release tarball not found: ${TARBALL}`)
const packaged = JSON.parse(execFileSync('tar', ['-xOzf', TARBALL, 'package/package.json'], { encoding: 'utf8' }))
assert.equal(packaged.name, manifest.name, 'tarball package name mismatch')
assert.equal(packaged.version, VERSION, 'tarball package version mismatch')
const bytes = await readFile(TARBALL)
const sha256Hex = sha256(bytes)
const entry = {
  name: manifest.name,
  version: VERSION,
  tarball: basename(TARBALL),
  sha256: sha256Hex,
  publishedAt: new Date().toISOString(),
  size: bytes.length,
}
if (process.env.MATRIX_RELEASE_NOTES) entry.notes = String(process.env.MATRIX_RELEASE_NOTES)
await writeFile(RELEASE_FILE, `${JSON.stringify(entry, null, 2)}\n`)
await writeFile(CHECKSUM, `${sha256Hex}  ${TARBALL}\n`)
console.log(JSON.stringify({
  release: RELEASE_FILE,
  checksum: CHECKSUM,
  manifest: entry,
}, null, 2))
