/**
 * Shared plumbing for the metadata tools: environment selection, workspace
 * artifact writing, and the plain-text formatting used in tool results.
 *
 * Every tool result is "summary + path": the model gets a short, readable
 * digest, and the complete data lands in a file it can read in full when the
 * question needs it. That keeps results small without losing evidence.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DataverseClient } from './client.js'
import { D365Error } from './errors.js'
import { credentialStatus, dataDirectory } from './config.js'
import { KEY_FIELDS, COMPARE_FIELDS, keyedRows } from './resources.js'
import { t } from './i18n.js'

/** Rows kept in the inline digest before the rest is left to the artifact. */
export const INLINE_ROWS = 12

/**
 * Pick and validate the environments a call targets.
 * @param config - normalized config.
 * @param args - tool arguments (`environment`, `environments`, `allEnvironments`).
 * @returns the ordered list of environments to query.
 */
export function pickEnvironments(config, args = {}) {
  const available = config.environments
  const keys = Object.keys(available)
  if (!keys.length) {
    throw new D365Error('No D365 environments are configured.', {
      code: 'no-environments',
      i18nKey: 'runtime.noEnvironments',
      hint: 'Add an environment under environments in the plugin configuration.',
      hintKey: 'runtime.noEnvironments.hint',
    })
  }

  if (args.allEnvironments) return keys.map((key) => available[key])

  const requested = []
  if (Array.isArray(args.environments)) requested.push(...args.environments)
  if (args.environment) requested.push(args.environment)

  const unique = [...new Set(requested.filter((key) => typeof key === 'string' && key.trim()))]
  if (!unique.length) {
    const fallback = config.defaultEnvironment
    if (!fallback) throw new D365Error('No environment was specified and no default environment is configured.', {
      code: 'no-default',
      i18nKey: 'runtime.noDefault',
    })
    return [available[fallback]]
  }

  const missing = unique.filter((key) => !available[key])
  if (missing.length) {
    throw new D365Error(`Unknown environment: ${missing.join(', ')}`, {
      code: 'unknown-environment',
      i18nKey: 'runtime.unknownEnvironment',
      i18nParams: { keys: missing.join(', ') },
      hint: `Available: ${keys.join(', ')}`,
      hintKey: 'runtime.available',
      hintParams: { keys: keys.join(', ') },
    })
  }
  return unique.map((key) => available[key])
}

/**
 * Create a client for one environment.
 * @param env - normalized environment.
 * @param config - normalized config (for timeout).
 * @returns a read-only client.
 */
export function makeClient(env, config) {
  return new DataverseClient(env, { timeoutMs: config.timeoutMs })
}

/** Run per-environment work with bounded concurrency while preserving input order. */
export async function mapEnvironments(items, worker, concurrency = 3) {
  const limit = Number.isFinite(concurrency) ? Math.max(1, Math.min(4, Math.trunc(concurrency))) : 3
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  }))
  return results
}

/**
 * Read the organization record plus the platform version.
 *
 * No `$select`: real deployments reject columns this plugin assumed were
 * universal (`version`, then `organizationstructure` — both 0x80060888 "Could
 * not find a property named ..."), and an unfiltered row is the only shape that
 * works everywhere. The record is optional — the version endpoint alone proves
 * the connection — so a rejected organization read is not fatal on its own.
 * @returns `{ ...organizationProperties, version? }`
 */
export async function readOrganization(client, signal) {
  let record = {}
  let failure
  try {
    const page = await client.getPaged('organizations', {}, 1, signal)
    record = page.records[0] ?? {}
  } catch (error) {
    failure = error
  }

  const version = await client.readVersion(signal)
  if (!Object.keys(record).length && !version && failure) throw failure
  return { ...record, version }
}

/**
 * Report environments and whether they can authenticate, without calling the
 * network unless `check` is set.
 * @returns a printable status report.
 */
export async function environmentStatus(config, options = {}) {
  const report = []
  for (const env of Object.values(config.environments)) {
    const status = credentialStatus(env)
    const row = {
      env,
      ...status,
      reachable: undefined,
      error: undefined,
    }
    if (options.check) {
      try {
        const client = makeClient(env, config)
        row.organization = await readOrganization(client, options.signal)
        row.reachable = true
      } catch (error) {
        row.reachable = false
        row.error = error.message
        row.code = error.code
        row.permission = error.permission
      }
    }
    report.push(row)
  }
  return report
}

/** Resolve the directory artifacts are written to. */
export function artifactRoot(config) {
  return join(dataDirectory(config), '.d365', 'query')
}

/**
 * Write one artifact and return its absolute path.
 *
 * Absolute matters: the artifact lives under the config directory (usually
 * `~/Documents/deepseek-harness/...`), while the plugin's cwd is the profile
 * directory. A path relative to that cwd (`../../../Documents/...`) cannot be
 * opened from the session workspace the model actually reads files in.
 * @param name - filename without extension.
 * @param payload - JSON-serialisable data.
 */
export async function writeArtifact(config, name, payload) {
  const root = artifactRoot(config)
  await mkdir(root, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  // Two calls can finish in the same millisecond; a short random suffix keeps
  // them from overwriting each other's artifact.
  const suffix = Math.random().toString(16).slice(2, 6).padEnd(4, '0')
  const file = join(root, `${stamp}-${suffix}-${name.replace(/[^a-zA-Z0-9._-]+/g, '-')}.json`)
  // Artifacts are machine data. `d365_reports view` pretty-renders them on read
  // when a human wants formatting, so persisting indentation only wastes disk.
  await writeFile(file, `${JSON.stringify(payload)}\n`, 'utf8')
  return resolve(file).replace(/\\/g, '/')
}

/** Truncate a cell so one wide field cannot blow up the digest. */
function cell(value, width = 40) {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return text.length > width ? `${text.slice(0, width - 1)}…` : text
}

/** `(N requests / X.Xs)` — the cost of one environment, for a heading. */
export function costSuffix(requests, startedAt) {
  const seconds = Math.max(0, Date.now() - startedAt) / 1000
  return t('runtime.cost', { requests, seconds: seconds.toFixed(1) })
}

/**
 * Would the inline table cut a value?
 *
 * The digest shows at most `INLINE_ROWS` rows with each cell cut to `width`
 * characters. A five-row result of `formxml` therefore renders as five useless
 * stubs — and, before this existed, no artifact was written either, so the full
 * text was simply lost. Anything wide must be saved even when it is short.
 * @param rows - records already flattened.
 * @param columns - columns that will be shown; defaults to the first row's keys.
 */
export function hasWideCell(rows, columns, width = 40) {
  const names = columns?.length ? columns : (rows[0] ? Object.keys(rows[0]) : [])
  return rows.some((row) => names.some((name) => {
    const value = row?.[name]
    if (value === undefined || value === null) return false
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
    return text.length > width
  }))
}

/**
 * Render rows as a fixed-width markdown table; omitted columns are counted.
 * @param rows - records already flattened.
 * @param columns - column names in display order.
 */
export function formatTable(rows, columns, options = {}) {
  const width = options.width ?? 40
  const limit = options.limit ?? INLINE_ROWS
  const shown = rows.slice(0, limit)
  const header = `| ${columns.map((c) => cell(c, 24)).join(' | ')} |`
  const divider = `| ${columns.map(() => '---').join(' | ')} |`
  const body = shown.map((row) => `| ${columns.map((c) => cell(row?.[c], width)).join(' | ')} |`)
  const lines = [header, divider, ...body]
  if (rows.length > shown.length) lines.push(t('runtime.moreRows', { count: rows.length - shown.length }))
  return lines.join('\n')
}

/**
 * Compare rows from several environments and describe what differs.
 * Presence is always compared; a few resources also compare meaningful fields.
 * @param resource - resource key, for key/compare field lookup.
 * @param perEnv - array of `{ env, rows }`.
 * @returns `{ lines, missing, extra, changed }` where `lines` is printable text.
 */
export function compareEnvironments(resource, perEnv) {
  if (perEnv.length < 2) return null

  const keysByEnv = new Map()
  const rowsByEnv = new Map()
  for (const { env, rows } of perEnv) {
    const map = keyedRows(resource, rows)
    keysByEnv.set(env.key, map)
    rowsByEnv.set(env.key, rows)
  }

  const envKeys = perEnv.map((entry) => entry.env.key)
  const allKeys = [...new Set(perEnv.flatMap((entry) => [...keysByEnv.get(entry.env.key).keys()]))]

  const onlyIn = new Map()
  const changed = []
  const compareFields = COMPARE_FIELDS[resource] ?? []

  for (const key of allKeys) {
    const present = envKeys.filter((envKey) => keysByEnv.get(envKey).has(key))
    if (present.length !== envKeys.length) {
      const missingIn = envKeys.filter((envKey) => !present.includes(envKey))
      const label = t('runtime.compare.only', { key, present: present.join('/'), missing: missingIn.join('/') })
      onlyIn.set(key, { present, missingIn, label })
    }
    if (compareFields.length && present.length > 1) {
      const diffs = []
      for (const field of compareFields) {
        const values = present.map((envKey) => String(keysByEnv.get(envKey).get(key)?.[field] ?? ''))
        if (new Set(values).size > 1) {
          diffs.push(`${field}: ${present.map((envKey, i) => `${envKey}=${values[i] || '∅'}`).join(' / ')}`)
        }
      }
      if (diffs.length) changed.push(`${key} — ${diffs.join('；')}`)
    }
  }

  const lines = []
  const incomplete = perEnv.filter((entry) => entry.hasMore || entry.error).map((entry) => entry.env.key)
  if (incomplete.length) {
    lines.push(t('runtime.compare.incomplete', { environments: incomplete.join(' / ') }))
  }
  if (!onlyIn.size && !changed.length && !incomplete.length) {
    lines.push(t('runtime.compare.equal', {
      environments: envKeys.join(' / '),
      key: KEY_FIELDS[resource] ?? t('runtime.compare.missing'),
    }))
  } else {
    if (onlyIn.size) {
      lines.push(t('runtime.compare.presence', { count: onlyIn.size }))
      for (const entry of [...onlyIn.values()].slice(0, 15)) lines.push(`- ${entry.label}`)
      if (onlyIn.size > 15) lines.push(`- ${t('runtime.compare.more', { count: onlyIn.size - 15 })}`)
    }
    if (changed.length) {
      lines.push(t('runtime.compare.changed', { count: changed.length }))
      for (const line of changed.slice(0, 15)) lines.push(`- ${line}`)
      if (changed.length > 15) lines.push(`- ${t('runtime.compare.more', { count: changed.length - 15 })}`)
    }
  }
  return { lines, onlyIn, changed, allKeys, incomplete }
}
