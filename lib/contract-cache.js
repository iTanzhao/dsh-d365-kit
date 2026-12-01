/**
 * Short-lived cache for the plug-in contract facts of one environment.
 *
 * The drift comparison is usually run twice in a row (before and after a
 * deployment) and both reads hit tables that barely change. Caching the plug-in
 * facts for a few minutes makes the second run cheap without hiding a real
 * change for long. Visual facts are not cached: formxml is large and a stale
 * form is exactly the kind of drift this tool exists to find.
 *
 * The cache is an optimisation, never a permission path: callers must check
 * `metadata.read` before reading it, so revoking the capability also revokes
 * access to previously cached facts.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataRoot } from './snapshot.js'

export const CONTRACT_CACHE_TTL_MS = 5 * 60 * 1000
const SCHEMA_VERSION = 1

export function contractCachePath(config, envKey) {
  return join(dataRoot(config), 'cache', envKey, 'contract-facts.json')
}

function normalizedScope(scope) {
  return {
    assemblies: [...(scope?.assemblies ?? [])].map(String).sort(),
    publishers: [...(scope?.publishers ?? [])].map(String).sort(),
    assemblyNames: [...(scope?.assemblyNames ?? [])].map(String).sort(),
  }
}

function sameScope(left, right) {
  return JSON.stringify(normalizedScope(left)) === JSON.stringify(normalizedScope(right))
}

function encode(facts, readAt) {
  return {
    schemaVersion: SCHEMA_VERSION,
    readAt,
    scope: normalizedScope(facts.scope),
    assemblies: facts.assemblies ?? [],
    types: facts.types ?? [],
    steps: facts.steps ?? [],
    stepsByType: [...(facts.stepsByType ?? new Map())].map(([id, steps]) => [id, [...steps]]),
    messageNames: [...(facts.messageNames ?? new Map())],
  }
}

function decode(payload) {
  return {
    assemblies: payload.assemblies ?? [],
    types: payload.types ?? [],
    steps: payload.steps ?? [],
    stepsByType: new Map((payload.stepsByType ?? []).map(([id, steps]) => [id, new Set(steps)])),
    messageNames: new Map(payload.messageNames ?? []),
    forms: [],
    resources: [],
    sitemaps: [],
    scope: payload.scope ?? {},
  }
}

/**
 * @returns `{ facts, readAt }` when a fresh cache for the same scope exists.
 */
export async function readContractCache(config, envKey, scope, now = Date.now()) {
  try {
    const payload = JSON.parse(await readFile(contractCachePath(config, envKey), 'utf8'))
    if (payload?.schemaVersion !== SCHEMA_VERSION) return null
    if (!sameScope(payload.scope, scope)) return null
    const readAt = Date.parse(payload.readAt)
    if (!Number.isFinite(readAt)) return null
    if (readAt > now + 60_000 || now - readAt > CONTRACT_CACHE_TTL_MS) return null
    return { facts: decode(payload), readAt: payload.readAt }
  } catch {
    return null
  }
}

/**
 * @returns the stored timestamp, or null when the cache could not be written.
 */
export async function writeContractCache(config, envKey, scope, facts) {
  const readAt = new Date().toISOString()
  try {
    const file = contractCachePath(config, envKey)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify(encode({ ...facts, scope }, readAt))}\n`, 'utf8')
    return readAt
  } catch {
    return null
  }
}
