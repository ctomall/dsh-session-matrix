import { z } from 'zod'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Test and fallback persistence. The plugin uses the DSH storage domain in its Host entry. */
export class MemoryStore {
  constructor(initial = null) {
    this.value = initial
    this.entries = new Map()
  }
  async load(key = 'current') {
    if (key === 'current') return this.value
    return this.entries.has(key) ? JSON.parse(JSON.stringify(this.entries.get(key))) : null
  }
  async save(value, key = 'current') {
    const copy = JSON.parse(JSON.stringify(value))
    if (key === 'current') this.value = copy
    else this.entries.set(key, copy)
  }
  async close() {}
}

export class JsonFileStore {
  constructor(path) { this.path = path }
  async load() {
    try { return JSON.parse(await readFile(this.path, 'utf8')) }
    catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  }
  async save(value) {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp-${process.pid}-${Date.now()}`
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await rename(temp, this.path)
  }
  async close() {}
}

/** Durable native storage: one JSON aggregate in the plugin's own storage domain. */
export class DshDomainStore {
  constructor(ctx) { this.ctx = ctx }
  async open() {
    this.domain = await this.ctx.storageDomain.open({
      name: 'dsh_session_matrix',
      version: 1,
      tables: { state: { valueSchema: z.any() } },
    })
    this.table = this.domain.table('state')
  }
  async load(key = 'current') { return this.table.get(key) ?? null }
  async save(value, key = 'current') { await this.table.put(key, value) }
  async close() { await this.domain?.close() }
}

/**
 * One keyed view over a shared durable store. Each Matrix group owns one
 * scoped store and therefore one independent aggregate of seats, messages,
 * tasks, docs and operations.
 */
export class ScopedStore {
  constructor(store, key) {
    this.store = store
    this.key = key
  }
  async load() { return this.store.load(this.key) }
  async save(value) { await this.store.save(value, this.key) }
  async close() {}
}
