import { createHash, randomUUID } from 'node:crypto'

export class MatrixError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'MatrixError'
    this.code = code
    this.details = details
  }
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`
}

export function nowIso(clock = Date.now) {
  return new Date(clock()).toISOString()
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key])
    return out
  }
  return value
}

export function stableStringify(value) {
  return JSON.stringify(sortValue(value))
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function messageText(content) {
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text').map(part => part.text).join('')
}

export function normalizeText(value, field, max = 32000) {
  if (typeof value !== 'string') throw new MatrixError('invalid_request', `${field} must be a string`)
  const text = value.trim()
  if (!text) throw new MatrixError('invalid_request', `${field} must not be empty`)
  if (text.length > max) throw new MatrixError('message_too_long', `${field} exceeds ${max} characters`, { max })
  return text
}

export function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function jsonClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}
