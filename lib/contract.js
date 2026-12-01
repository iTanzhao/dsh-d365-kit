/**
 * Contract matrix and drift rules.
 *
 * The matrix answers "which registration does the code imply, and does it
 * exist in every environment". The drift engine answers "which of the implied
 * things are missing or older downstream" — with a direction: upstream (the
 * source of the change) to downstream (targets).
 *
 * Both run on live queries rather than snapshots: plugin registration is small
 * enough to read directly, and a stale snapshot would produce false drift.
 */

import { D365Error } from './errors.js'
import { makeClient } from './runtime.js'
import { dataRoot } from './snapshot.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { t } from './i18n.js'

/** Rules are data: id, severity, title and a predicate over contract data. */
export const RULES = [
  {
    id: 'assembly-missing',
    severity: 'blocker',
    title: 'Downstream environment is missing an upstream custom assembly',
  },
  {
    id: 'assembly-version-older',
    severity: 'warning',
    title: 'Downstream assembly version is older than upstream',
  },
  {
    id: 'plugin-type-missing',
    severity: 'blocker',
    title: 'Downstream environment is missing a plug-in type',
  },
  {
    id: 'plugin-step-missing',
    severity: 'blocker',
    title: 'Downstream environment is missing a plug-in step',
  },
  {
    id: 'plugin-step-duplicate',
    severity: 'warning',
    title: 'The same plug-in step is registered more than once',
  },
  {
    id: 'option-value-missing',
    severity: 'warning',
    title: 'Downstream option set is missing an upstream value',
  },
  {
    id: 'form-library-missing',
    severity: 'blocker',
    title: 'A form references a Web resource that does not exist',
  },
  {
    id: 'sitemap-missing',
    severity: 'warning',
    title: 'Downstream environment is missing an upstream custom site map',
  },
  {
    id: 'handler-missing',
    severity: 'warning',
    title: 'A form handler function cannot be found in its script',
  },
]

function normalizeAssembly(name) {
  return String(name ?? '').toLowerCase().replace(/\.dll$/, '')
}

/**
 * Compare two dotted version strings numerically.
 * @returns negative when `left` is older, 0 when equal, positive when newer.
 */
export function compareVersion(left, right) {
  const a = String(left ?? '0').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = String(right ?? '0').split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

async function readAll(client, path, params, signal) {
  const rows = []
  let next = client.buildUrl(path, params)
  let pages = 0
  while (next && pages < 200) {
    const page = await client.requestJson(next, { signal })
    rows.push(...(page?.value ?? []))
    next = page?.['@odata.nextLink'] ?? null
    pages += 1
  }
  return rows
}

/**
 * Read the registered steps, with the message filter's table when the
 * environment allows the expand. The lookup columns are selected in both paths:
 * dropping them made every step look like the same message on the same stage.
 * A scoped read filters by the selected types; Dataverse refuses filters with
 * hundreds of GUIDs, so the ids are OR-combined in batches.
 */
async function readSteps(client, signal, typeIds) {
  const select = 'sdkmessageprocessingstepid,name,_eventhandler_value,_sdkmessageid_value,_sdkmessagefilterid_value,stage,mode,rank'
  const batches = typeIds ? chunk(typeIds, 8) : [null]
  const rows = []
  for (const batch of batches) {
    const filter = batch ? batch.map((id) => `_eventhandler_value eq ${id}`).join(' or ') : undefined
    const params = { $select: select, ...(filter ? { $filter: filter } : {}) }
    try {
      rows.push(...await readAll(client, 'sdkmessageprocessingsteps', {
        ...params,
        $expand: 'sdkmessagefilterid($select=primaryobjecttypecode)',
      }, signal))
    } catch (error) {
      if (error?.status !== 400) throw error
      // Without the expand the table is unknown; `stepTable` keeps that visible as
      // `*` instead of pretending every filtered table is the same one.
      rows.push(...await readAll(client, 'sdkmessageprocessingsteps', params, signal))
    }
  }
  if (!typeIds) return rows
  const allowed = new Set(typeIds)
  return rows.filter((step) => allowed.has(step._eventhandler_value))
}

async function readTypes(client, signal, assemblyIds) {
  const select = 'plugintypeid,typename,_pluginassemblyid_value'
  if (!assemblyIds) return readAll(client, 'plugintypes', { $select: select }, signal)
  const allowed = new Set(assemblyIds)
  const rows = []
  for (const batch of chunk(assemblyIds, 8)) {
    rows.push(...await readAll(client, 'plugintypes', {
      $select: select,
      $filter: batch.map((id) => `_pluginassemblyid_value eq ${id}`).join(' or '),
    }, signal))
  }
  return rows.filter((type) => allowed.has(type._pluginassemblyid_value))
}

const ASSEMBLY_SELECT = 'pluginassemblyid,name,version,ismanaged,isolationmode,_publisherid_value'
const PUBLISHER_SELECT = 'publisherid,uniquename,customizationprefix'

async function readAssemblies(client, signal) {
  try {
    return await readAll(client, 'pluginassemblies', {
      $select: ASSEMBLY_SELECT,
      $expand: 'publisherid($select=uniquename,customizationprefix)',
    }, signal)
  } catch (error) {
    if (error?.status !== 400) throw error
    return readAll(client, 'pluginassemblies', { $select: ASSEMBLY_SELECT }, signal)
  }
}

function chunk(items, size) {
  const batches = []
  for (let index = 0; index < items.length; index += size) batches.push(items.slice(index, index + size))
  return batches
}

function scopeSet(values) {
  return new Set((values ?? []).map((value) => String(value).trim().toLowerCase()).filter(Boolean))
}

/**
 * Scope is applied after reading the assembly list (that table is small): the
 * expensive tables are types and steps, which are then filtered by assembly id.
 */
function filterAssemblies(assemblies, options) {
  const names = scopeSet(options.assemblies)
  const scopedNames = scopeSet(options.assemblyNames)
  const publishers = scopeSet(options.publishers)
  if (!names.size && !scopedNames.size && !publishers.size) return assemblies
  return assemblies.filter((assembly) => {
    const name = normalizeAssembly(assembly.name)
    if (names.size && !names.has(name)) return false
    if (scopedNames.size && !scopedNames.has(name)) return false
    if (publishers.size) {
      const publisher = String(assembly.publisherUniqueName ?? '').toLowerCase()
      const prefix = String(assembly.publisherPrefix ?? '').toLowerCase()
      if (!publishers.has(publisher) && !publishers.has(prefix)) return false
    }
    return true
  })
}

function attachPublishers(assemblies, publishers) {
  const byId = new Map()
  for (const publisher of publishers) byId.set(publisher.publisherid, publisher)
  for (const assembly of assemblies) {
    const publisher = assembly.publisherid ?? byId.get(assembly._publisherid_value)
    assembly.publisherUniqueName = publisher?.uniquename ?? null
    assembly.publisherPrefix = publisher?.customizationprefix ?? null
    assembly.isPlatform = assembly.ismanaged === true
      && /^microsoft(\.|$)/i.test(String(assembly.publisherUniqueName ?? ''))
  }
}

/** Table a step's message filter is registered for, or `*` when unresolved. */
function stepTable(step) {
  const table = String(step.sdkmessagefilterid?.primaryobjecttypecode ?? '').trim().toLowerCase()
  return table || '*'
}

/** Visual-layer facts are read live: caching dozens of full formxml documents is not worth it. */
export async function readVisualFacts(client, signal) {
  const forms = await readAll(client, 'systemforms', { $select: 'name,objecttypecode,formxml' }, signal)
  const resources = await readAll(client, 'webresourceset', { $select: 'name' }, signal)
  const sitemaps = await readAll(client, 'sitemaps', { $select: 'sitemapname,ismanaged' }, signal)
  return { forms, resources, sitemaps }
}

/** Read the registration facts a contract needs from one environment. */
export async function readContractFacts(client, signal, options = {}) {
  const allAssemblies = await readAssemblies(client, signal)
  const publishers = allAssemblies.some((assembly) => !assembly.publisherid && assembly._publisherid_value)
    ? await readAll(client, 'publishers', { $select: PUBLISHER_SELECT }, signal)
    : []
  attachPublishers(allAssemblies, publishers)

  const assemblies = filterAssemblies(allAssemblies, options)
  const scoped = assemblies.length !== allAssemblies.length
  const types = await readTypes(client, signal, scoped ? assemblies.map((assembly) => assembly.pluginassemblyid) : null)
  const steps = await readSteps(client, signal, scoped ? types.map((type) => type.plugintypeid) : null)
  const messages = await readAll(client, 'sdkmessages', { $select: 'sdkmessageid,name' }, signal)

  const messageNames = new Map()
  for (const message of messages) messageNames.set(message.sdkmessageid, message.name)

  let visual = { forms: [], resources: [], sitemaps: [] }
  if (options.includeVisual !== false) visual = await readVisualFacts(client, signal)

  const assemblyById = new Map()
  for (const assembly of assemblies) assemblyById.set(assembly.pluginassemblyid, assembly)

  const typeById = new Map()
  for (const type of types) {
    const assembly = assemblyById.get(type._pluginassemblyid_value)
    typeById.set(type.plugintypeid, {
      id: type.plugintypeid,
      name: type.typename,
      assembly: assembly?.name ?? null,
      assemblyId: type._pluginassemblyid_value ?? null,
    })
  }

  const stepsByType = new Map()
  const rawSteps = []
  for (const step of steps) {
    const type = typeById.get(step._eventhandler_value)
    if (!type) continue
    const message = messageNames.get(step._sdkmessageid_value) ?? 'unknown'
    // The filtering attributes belong to one table, and the same message/stage/
    // mode can be registered for several tables: without the table in the key
    // one step overwrote the other.
    const table = stepTable(step)
    const key = `${message}|${step.stage}|${step.mode}|${table}`
    if (!stepsByType.has(step._eventhandler_value)) stepsByType.set(step._eventhandler_value, new Set())
    stepsByType.get(step._eventhandler_value).add(key)
    rawSteps.push({
      id: step.sdkmessageprocessingstepid,
      name: step.name ?? '',
      typeId: step._eventhandler_value,
      message,
      stage: step.stage,
      mode: step.mode,
      rank: step.rank ?? null,
      table,
    })
  }

  return {
    assemblies,
    types: [...typeById.values()],
    steps: rawSteps,
    stepsByType,
    messageNames,
    ...visual,
    scope: {
      assemblies: options.assemblies ?? [],
      publishers: options.publishers ?? [],
      assemblyNames: options.assemblyNames ?? [],
    },
  }
}

/** `libraryName="..."` values in a form definition, excluding embedded refs. */
export function librariesFrom(formxml) {
  const found = new Set()
  const pattern = /libraryName="([^"]+)"/g
  let match = pattern.exec(String(formxml ?? ''))
  while (match) {
    const name = match[1]
    if (name && !name.startsWith('$webresource:')) found.add(name)
    match = pattern.exec(String(formxml ?? ''))
  }
  return found
}

/**
 * Visual-layer drift: a form that loads a script the environment does not have
 * breaks at runtime even though every metadata table looks fine.
 */
export function compareVisualContract(upstream, downstreams) {
  const findings = []
  for (const downstream of downstreams) {
    const resources = new Set(downstream.facts.resources.map((item) => String(item.name).toLowerCase()))
    const reported = new Set()
    for (const form of downstream.facts.forms) {
      for (const library of librariesFrom(form.formxml)) {
        const key = library.toLowerCase()
        if (resources.has(key) || reported.has(key)) continue
        reported.add(key)
        findings.push(finding('form-library-missing', downstream.env, library,
          t('contract.formLibraryMissing', { form: form.name, library, env: downstream.env }),
          `objecttypecode ${form.objecttypecode ?? '—'}`))
      }
    }
  }
  const upstreamSitemaps = upstream.facts.sitemaps.filter((item) => item.ismanaged !== true)
  for (const downstream of downstreams) {
    const names = new Set(downstream.facts.sitemaps.map((item) => String(item.sitemapname)))
    for (const sitemap of upstreamSitemaps) {
      if (names.has(sitemap.sitemapname)) continue
      findings.push(finding('sitemap-missing', downstream.env, sitemap.sitemapname,
        t('contract.sitemapMissing', { upstream: upstream.env, name: sitemap.sitemapname })))
    }
  }
  return findings
}

/** Normalised view: assembly name → version, type key → step keys. */
export function indexContract(facts) {
  const assemblies = new Map()
  for (const assembly of facts.assemblies) {
    const key = normalizeAssembly(assembly.name)
    const existing = assemblies.get(key)
    if (existing) {
      // Import intermediates can leave two rows with the same name; keep the
      // highest version instead of letting read order decide.
      if (compareVersion(assembly.version, existing.version) > 0) existing.version = assembly.version
      if (assembly.ismanaged !== true) existing.ismanaged = false
      if (assembly.isPlatform !== true) existing.isPlatform = false
      continue
    }
    assemblies.set(key, {
      name: assembly.name,
      version: assembly.version,
      ismanaged: assembly.ismanaged === true,
      isPlatform: assembly.isPlatform === true,
    })
  }
  const types = new Map()
  for (const type of facts.types) {
    const key = `${normalizeAssembly(type.assembly)}|${type.name}`
    const steps = facts.stepsByType.get(type.id) ?? new Set()
    const existing = types.get(key)
    if (existing) {
      // Duplicate plug-in types (left behind by an import) must not overwrite
      // each other's steps: that produced phantom "step missing" findings.
      for (const step of steps) existing.steps.add(step)
      continue
    }
    types.set(key, {
      name: type.name,
      assembly: normalizeAssembly(type.assembly),
      steps: new Set(steps),
    })
  }
  return { assemblies, types }
}

function finding(rule, env, object, message, evidence, assembly) {
  const meta = RULES.find((item) => item.id === rule)
  return {
    rule,
    severity: meta?.severity ?? 'warning',
    env,
    object,
    message,
    evidence: evidence ?? '',
    ...(assembly ? { assembly } : {}),
  }
}

/**
 * Does the downstream set contain this step? The table is part of the key, but
 * an environment whose expand was rejected reports `*`: an unknown table must
 * not turn every step into a missing one.
 */
function matchesStep(steps, key) {
  if (steps.has(key)) return true
  const parts = key.split('|')
  if (parts.length !== 4) return false
  if (parts[3] === '*') {
    const prefix = `${parts[0]}|${parts[1]}|${parts[2]}|`
    return [...steps].some((candidate) => candidate.startsWith(prefix))
  }
  parts[3] = '*'
  return steps.has(parts.join('|'))
}

/**
 * Duplicate registrations run the same handler twice. The drift rules only
 * compare upstream to downstream, so this has to be reported per environment.
 */
export function findDuplicateSteps(env, facts, options = {}) {
  const includeManaged = options.includeManaged !== false
  const includePlatform = options.includePlatform === true
  const assemblyByName = new Map(facts.assemblies.map((assembly) => [normalizeAssembly(assembly.name), assembly]))
  const typeById = new Map(facts.types.map((type) => [type.id, type]))
  const groups = new Map()
  for (const step of facts.steps ?? []) {
    const type = typeById.get(step.typeId)
    if (!type) continue
    const assembly = assemblyByName.get(normalizeAssembly(type.assembly))
    if (assembly?.isPlatform && !includePlatform) continue
    if (assembly?.ismanaged && !includeManaged) continue
    const key = [
      normalizeAssembly(type.assembly), type.name, step.message,
      step.stage, step.mode, step.rank ?? '', step.table,
    ].join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(step)
  }
  const findings = []
  for (const steps of groups.values()) {
    if (steps.length < 2) continue
    const first = steps[0]
    const type = typeById.get(first.typeId)
    const ids = steps.map((step) => step.id).slice(0, 3).join(', ')
    findings.push(finding('plugin-step-duplicate', env, `${type.name} · ${first.message}`,
      t('contract.stepDuplicate', {
        type: type.name,
        message: first.message,
        stage: first.stage,
        mode: first.mode,
        rank: first.rank ?? '—',
        count: steps.length,
      }),
      `table ${first.table}; ${ids}`, type.assembly))
  }
  return findings
}

/**
 * Compare the upstream contract with one or more downstream environments.
 * Unmanaged assemblies are the contract; managed ones come from Microsoft or a
 * managed solution. Platform assemblies are skipped by default because their
 * version drift says nothing about whether our deployment is complete.
 */
export function compareContracts(upstream, downstreams, options = {}) {
  const includeManaged = options.includeManaged !== false
  const includePlatform = options.includePlatform === true
  const skip = (assembly) => {
    if (!assembly) return false
    if (assembly.isPlatform && !includePlatform) return true
    return assembly.ismanaged && !includeManaged
  }
  const findings = []
  const rows = []
  const upstreamIndex = indexContract(upstream.facts)

  for (const downstream of downstreams) {
    const index = indexContract(downstream.facts)
    const counters = { assemblies: 0, types: 0, steps: 0 }
    rows.push({ env: downstream.env, assemblies: index.assemblies.size, types: index.types.size, steps: downstream.facts.stepsByType.size })

    for (const [key, assembly] of upstreamIndex.assemblies) {
      if (skip(assembly)) continue
      const target = index.assemblies.get(key)
      if (!target) {
        counters.assemblies += 1
        findings.push(finding('assembly-missing', downstream.env, assembly.name,
          t('contract.assemblyMissing', { upstream: upstream.env, name: assembly.name }), '', assembly.name))
        continue
      }
      if (compareVersion(target.version, assembly.version) < 0) {
        findings.push(finding('assembly-version-older', downstream.env, assembly.name,
          t('contract.assemblyOlder', { name: assembly.name, upstream: assembly.version, downstream: target.version }),
          t('contract.upstreamSnapshot', { env: upstream.env }), assembly.name))
      }
    }

    for (const [key, type] of upstreamIndex.types) {
      const source = upstreamIndex.assemblies.get(type.assembly)
      if (skip(source)) continue
      const target = index.types.get(key)
      if (!target) {
        if (!index.assemblies.has(type.assembly)) continue
        counters.types += 1
        findings.push(finding('plugin-type-missing', downstream.env, type.name,
          t('contract.typeMissing', { upstream: upstream.env, name: type.name }),
          t('contract.assemblyEvidence', { assembly: type.assembly }), type.assembly))
        continue
      }
      for (const stepKey of type.steps) {
        if (matchesStep(target.steps, stepKey)) continue
        counters.steps += 1
        const [message, stage, mode, table] = stepKey.split('|')
        const tableText = table === '*' ? t('contract.unknownTable') : table
        findings.push(finding('plugin-step-missing', downstream.env, `${type.name} · ${message}`,
          t('contract.stepMissing', { type: type.name, message, table: tableText, stage, mode }),
          t('contract.assemblyEvidence', { assembly: type.assembly }), type.assembly))
      }
    }
  }

  return { findings, rows }
}

/** Read one global option set's values, for value drift. */
export async function readOptionValues(client, name, signal) {
  const url = client.buildUrl(`GlobalOptionSetDefinitions(Name='${name.replace(/'/g, "''")}')/Microsoft.Dynamics.CRM.OptionSetMetadata`)
  const payload = await client.requestJson(url, { signal })
  const definition = payload?.OptionSet ?? payload
  const values = new Map()
  for (const option of definition?.Options ?? []) {
    const label = option?.Label?.UserLocalizedLabel?.Label ?? option?.Label?.LocalizedLabels?.[0]?.Label ?? ''
    values.set(String(option.Value), label)
  }
  return values
}

/** Compare option values between upstream and downstream for named sets. */
export async function compareOptionValues(upstreamClient, downstreamClients, names, signal) {
  const findings = []
  for (const name of names) {
    const source = await readOptionValues(upstreamClient, name, signal).catch(() => null)
    if (!source) {
      findings.push(finding('option-value-missing', '—', name, t('contract.upstreamOptionUnreadable', { name }), null))
      continue
    }
    for (const { env, client } of downstreamClients) {
      const target = await readOptionValues(client, name, signal).catch(() => null)
      if (!target) {
        findings.push(finding('option-value-missing', env, name, t('contract.optionSetMissing', { name })))
        continue
      }
      const missing = [...source.keys()].filter((value) => !target.has(value))
      const extra = [...target.keys()].filter((value) => !source.has(value))
      if (missing.length) {
        findings.push(finding('option-value-missing', env, name,
          t('contract.missingValues', { count: missing.length, values: missing.slice(0, 8).map((value) => `${value}=${source.get(value)}`).join(', '), more: missing.length > 8 ? ' …' : '' }),
          t('contract.optionCounts', { upstream: source.size, downstream: target.size })))
      }
      if (extra.length) {
        findings.push(finding('option-value-missing', env, name,
          t('contract.extraValues', { count: extra.length, values: extra.slice(0, 8).join(', '), more: extra.length > 8 ? ' …' : '' }),
          t('contract.downstreamNewer')))
      }
    }
  }
  return findings
}

/** Build clients for the environments a call targets. */
export async function openContractClients(config, envKeys, signal) {
  const clients = new Map()
  for (const key of envKeys) {
    const env = config.environments[key]
    if (!env) throw new D365Error(t('contract.unknownEnvironment', { env: key }), { hint: t('contract.available', { values: Object.keys(config.environments).join(', ') }) })
    clients.set(key, makeClient(env, config))
  }
  return clients
}

const HANDLER_TAG_PATTERN = /<Handler\b[^>]*>/gi

/**
 * Handlers a form xml points at: `{ functionName, libraryName }`.
 *
 * Each tag is parsed on its own: forms do not always write `functionName`
 * before `libraryName`, and a pattern that expects both in that order silently
 * skips those handlers.
 */
export function handlersFrom(formxml) {
  const found = []
  for (const match of String(formxml ?? '').matchAll(HANDLER_TAG_PATTERN)) {
    const tag = match[0]
    const functionName = tag.match(/\bfunctionName="([^"]+)"/i)?.[1] ?? ''
    const libraryName = tag.match(/\blibraryName="([^"]+)"/i)?.[1] ?? ''
    if (!functionName || !libraryName) continue
    found.push({ functionName, libraryName })
  }
  return found
}

async function readResourceContent(client, name, signal) {
  const url = client.buildUrl('webresourceset', {
    $select: 'content',
    $filter: `name eq '${String(name).replace(/'/g, "''")}'`,
  })
  const page = await client.requestJson(url, { signal })
  const row = page?.value?.[0]
  if (!row?.content) return null
  return Buffer.from(row.content, 'base64').toString('utf8')
}

// Publishers that belong to the platform itself. Everything else is treated as
// project code, so a fresh install works against any organization without
// knowing its publisher prefix up front.
const PLATFORM_PREFIXES = new Set([
  'adx', 'crm', 'dynamics', 'microsoft', 'msdyn', 'msft', 'system',
])

function normalizePrefix(value) {
  const prefix = String(value ?? '').trim().toLowerCase()
  if (!prefix) return ''
  if (PLATFORM_PREFIXES.has(prefix.replace(/_+$/, ''))) return ''
  return prefix.endsWith('_') ? prefix : `${prefix}_`
}

/**
 * Work out the publisher prefixes that belong to the project, instead of asking
 * the user to hard-code them. Unmanaged solutions carry the project's own
 * publishers, so their `customizationprefix` values are exactly the prefixes
 * that script libraries and schema names use.
 *
 * A real organization also holds a few unmanaged solutions from partners and
 * samples (on one project: 1525 solutions from the project publisher, then 8,
 * 6 and a handful of ones from everybody else). Judging those libraries as
 * project code produced dozens of false "function missing" findings, because
 * vendor bundles are minified and their internal names are mangled. So only
 * the dominant prefixes are kept, and `handlerPrefixes` in the config can pin
 * the list exactly when the heuristic guesses wrong.
 */
const PREFIX_SHARE = 0.2
const MAX_PREFIXES = 5

export async function detectHandlerPrefixes(client, signal) {
  let solutions = []
  try {
    solutions = await readAll(client, 'solutions', {
      $select: 'uniquename',
      $filter: 'ismanaged eq false',
      $expand: 'publisherid($select=customizationprefix)',
    }, signal)
  } catch {
    solutions = []
  }

  const counts = new Map()
  for (const row of solutions) {
    const prefix = normalizePrefix(row?.publisherid?.customizationprefix)
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }

  if (!counts.size) {
    try {
      const publishers = await readAll(client, 'publishers', {
        $select: 'customizationprefix',
      }, signal)
      for (const row of publishers) {
        const prefix = normalizePrefix(row?.customizationprefix)
        if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
      }
    } catch {
      // leave the list empty; the caller reports that nothing was checked
    }
  }

  const ranked = [...counts].sort((a, b) => b[1] - a[1])
  const top = ranked[0]?.[1] ?? 0
  const threshold = Math.max(2, Math.ceil(top * PREFIX_SHARE))
  const prefixes = new Set(ranked.filter(([, count]) => count >= threshold).map(([prefix]) => prefix))
  if (prefixes.size > MAX_PREFIXES) {
    prefixes.clear()
    for (const [prefix] of ranked.slice(0, MAX_PREFIXES)) prefixes.add(prefix)
  }

  // `new` is the prefix the customizer hands out by default; a project that
  // never created a publisher of its own still owns those libraries.
  prefixes.add('new_')
  return [...prefixes].sort()
}

/**
 * Check that every handler a form registers exists in the script it points at.
 * This needs the resource content, so it is opt-in and bounded: only the first
 * `libraryLimit` script libraries referenced by forms are downloaded.
 *
 * The check looks at *every* library the form loads, not just the handler's own
 * one: form event handlers resolve in the form's shared script scope, so
 * `PDS_UI.onSaveProduct` declared on `product.js` may well be provided by
 * `msdyn_productdeterminationservice_ui` that the same form also loads. Looking
 * only at the handler's library produced false positives for exactly that case.
 */
export async function compareHandlers(clients, downstreams, signal, options = {}) {
  // SIT alone references ~156 distinct project libraries from forms, so a low
  // budget would silently turn later forms into "unreadable" warnings.
  const limit = Number.isFinite(options.libraryLimit) ? options.libraryLimit : 400
  // Only project libraries are worth judging: system forms attach handlers that
  // the platform injects itself (`absoluteurl_onchange`, `Main_Form_onload`),
  // and those never appear in the resource the form lists.
  const prefixes = (options.prefixes ?? []).map((item) => String(item).toLowerCase())
  const isProjectLibrary = (name) => prefixes.some((prefix) => String(name).toLowerCase().startsWith(prefix))
  const findings = []
  for (const downstream of downstreams) {
    // Per environment, not shared: the same missing handler in two environments
    // is two findings, and a shared set reported it only for the first one.
    const seen = new Set()
    const client = clients.get(downstream.env)
    const contents = new Map()
    let fetched = 0
    const load = async (name) => {
      const key = name.toLowerCase()
      if (contents.has(key)) return contents.get(key)
      if (fetched >= limit) return undefined
      fetched += 1
      let content = null
      try {
        content = await readResourceContent(client, name, signal)
      } catch {
        content = null
      }
      contents.set(key, content)
      return content
    }

    for (const form of downstream.facts.forms) {
      // Judge project handlers against the project libraries the same form
      // loads. Microsoft libraries are skipped on purpose: a handler in a
      // Microsoft library is platform-provided, and pulling every MS script in
      // burns the download budget until later forms read as "unknown".
      const libraries = [...librariesFrom(form.formxml)]
        .filter((name) => name.toLowerCase().endsWith('.js'))
        .filter((name) => isProjectLibrary(name))
      if (!libraries.length) continue
      const handlers = handlersFrom(form.formxml)
        .filter((handler) => handler.libraryName.toLowerCase().endsWith('.js'))
        .filter((handler) => isProjectLibrary(handler.libraryName))
      if (!handlers.length) continue

      // Resolve each handler against its own library first: that is one download
      // per distinct project library and answers almost every case. Only when the
      // name is missing there do we widen to the other project libraries the form
      // loads — the `PDS_UI` case, where a form-level name lives in a sibling lib.
      let unknown = 0
      const reportable = []
      for (const handler of handlers) {
        const own = await load(handler.libraryName)
        if (typeof own === 'string' && handlerLooksPresent(own.toLowerCase(), handler.functionName)) continue
        reportable.push(handler)
      }
      if (!reportable.length) continue

      const haystacks = []
      for (const library of libraries) {
        const content = await load(library)
        if (typeof content === 'string') haystacks.push(content.toLowerCase())
        else unknown += 1
      }
      if (!haystacks.length) continue

      for (const handler of reportable) {
        if (haystacks.some((haystack) => handlerLooksPresent(haystack, handler.functionName))) continue
        const key = `${handler.functionName}|${handler.libraryName}`.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        findings.push(finding('handler-missing', downstream.env, handler.functionName,
          t('contract.handlerMissing', { functionName: handler.functionName }),
          unknown
            ? t('contract.handlerUnknown', { form: form.name ?? t('contract.unnamed'), total: libraries.length, unknown })
            : t('contract.handlerAbsent', { form: form.name ?? t('contract.unnamed'), total: libraries.length })))
      }
    }
  }
  return findings
}

/**
 * Lenient presence check for a handler. Scripts are often minified or define
 * members through object literals (`LearnMoreDialog.OnLoad = ...`,
 * `OnLoad:function`), so we look for the full name, the last two segments and
 * the bare member name, case-insensitively.
 */
export function handlerLooksPresent(haystack, functionName) {
  const parts = String(functionName).split('.').filter(Boolean)
  const candidates = [functionName, parts.slice(-2).join('.'), parts[parts.length - 1]]
  return candidates.some((candidate) => candidate && haystack.includes(candidate.toLowerCase()))
}

export async function writeContractReport(config, report) {
  const directory = join(dataRoot(config), 'reports')
  await mkdir(directory, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const jsonPath = join(directory, `contract-${stamp}.json`)
  await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8')
  return jsonPath
}

export function renderContractMarkdown(report) {
  const lines = []
  lines.push(t('contract.reportTitle', { upstream: report.upstream, targets: report.targets.join(', ') }))
  lines.push('')
  lines.push(t('contract.generatedAt', { at: report.generatedAt }))
  lines.push('')
  if (report.trend) {
    lines.push(t('contract.trend', { comparedTo: report.trend.comparedTo, added: report.trend.added.length, fixed: report.trend.fixed.length }))
    lines.push('')
  }
  if (report.waived) {
    lines.push(t('contract.waivedCount', { count: report.waived }))
    lines.push('')
  }
  lines.push(t('contract.environmentScale'))
  lines.push('')
  lines.push(t('contract.environmentHeader'))
  lines.push('| --- | --- | --- | --- |')
  for (const row of report.rows) lines.push(`| ${row.env} | ${row.assemblies} | ${row.types} | ${row.steps} |`)
  lines.push('')
  const bySeverity = { blocker: [], warning: [] }
  for (const item of report.findings) (bySeverity[item.severity] ?? bySeverity.warning).push(item)
  for (const [severity, titleKey] of [['blocker', 'contract.blockers'], ['warning', 'contract.warnings']]) {
    const items = bySeverity[severity]
    lines.push(t(titleKey, { count: items.length }))
    lines.push('')
    if (!items.length) lines.push(t('contract.none'))
    else for (const item of items) lines.push(t('contract.finding', { env: item.env, rule: item.rule, message: item.message, evidence: item.evidence ? ` (${item.evidence})` : '' }))
    lines.push('')
  }
  return lines.join('\n')
}
