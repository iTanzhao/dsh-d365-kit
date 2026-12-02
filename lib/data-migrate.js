/**
 * Business-data migration between two environments.
 *
 * Two phases, like metadata writes: `plan` only reads and produces a report
 * that states volume, fields, lookup resolution and write options; `execute`
 * writes, and only after a person approved the confirmation card.
 *
 * Identity rules (the product owner's decisions, in order):
 *  - mirror is the default: the source GUID becomes the target GUID;
 *  - `keepGuid: false` is allowed when asked for; then lookups that point
 *    inside the batch are remapped to the ids the target assigned;
 *  - a lookup keeps its GUID when the target has that record, otherwise the
 *    referenced record is searched by primary name — never invented;
 *  - an existing target record with the same GUID is reported and left alone
 *    unless the caller explicitly asks for `conflict: overwrite`.
 *
 * The scope is never guessed: a caller must pass `fetchXml`, `filter`, `ids`,
 * or a `since` window. The tool answers with instructions otherwise.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { D365Error } from './errors.js'
import { dataRoot } from './snapshot.js'
import { makeClient, writeArtifact } from './runtime.js'
import { getPagedWithSelectFallback } from './client.js'
import { odataString } from './resources.js'
import { t } from './i18n.js'
import {
  associate,
  collectAssociations,
  isAlreadyAssociated,
  readManyToMany,
  resolveAssociations,
  sideFor,
} from './relationships.js'

const LOOKUP_TYPES = new Set(['Lookup', 'Customer', 'Owner'])
const SIMPLE_TYPES = new Set([
  'String', 'Memo', 'Integer', 'BigInt', 'Decimal', 'Double', 'Money',
  'Boolean', 'DateTime', 'Picklist', 'State', 'Status', 'Uniqueidentifier',
  'MultiSelectPicklist',
])

/**
 * Attributes that describe bookkeeping rather than the record. `createdon` is
 * carried through `overriddencreatedon`, `modifiedon` cannot be written, and
 * the image columns are not record data.
 */
const SYSTEM_ATTRIBUTES = new Set([
  'createdby', 'createdonbehalfby', 'modifiedby', 'modifiedonbehalfby',
  'owningbusinessunit', 'owninguser', 'owningteam',
  'versionnumber', 'importsequencenumber',
  'timezoneruleversionnumber', 'utcconversiontimezonecode',
  'processid', 'stageid', 'traversedpath',
  'entityimage', 'entityimageid', 'entityimage_timestamp', 'entityimage_url',
  'createdon', 'modifiedon', 'overriddencreatedon',
])

const ID = /^[0-9A-Za-z-]{6,64}$/
const MAX_RECORDS = 5_000
/** A plan that tries to create more links than this is almost certainly wrong. */
const MAX_ASSOCIATIONS = 1_000

export function plansDir(config) {
  return join(dataRoot(config), 'data-sync', 'plans')
}

export function runsDir(config) {
  return join(dataRoot(config), 'data-sync', 'runs')
}

function planPath(config, id) {
  return ID.test(String(id ?? '')) ? join(plansDir(config), `${id}.json`) : undefined
}

function migrationLockPath(config, id) {
  return ID.test(String(id ?? '')) ? join(plansDir(config), `${id}.lock`) : undefined
}

export async function claimMigrationPlan(config, id) {
  const path = migrationLockPath(config, id)
  if (!path) throw new D365Error(`Invalid data plan id: ${id}`, { code: 'bad-plan-id' })
  await mkdir(plansDir(config), { recursive: true })
  let handle
  try {
    handle = await open(path, 'wx')
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new D365Error(`Plan ${id} is already executing`, {
        code: 'plan-busy',
        hint: 'Another window is executing this plan. Refresh after it finishes.',
      })
    }
    throw error
  }
  try {
    await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`, 'utf8')
  } finally {
    await handle.close()
  }
  return path
}

export async function releaseMigrationPlan(config, id) {
  const path = migrationLockPath(config, id)
  if (path) await rm(path, { force: true }).catch(() => {})
}

export async function migrationPlanIsLocked(config, id) {
  const path = migrationLockPath(config, id)
  if (!path) return false
  try {
    await readFile(path, 'utf8')
    return true
  } catch {
    return false
  }
}

export async function saveMigrationPlan(config, plan) {
  const record = {
    ...plan,
    id: plan.id ?? randomUUID().slice(0, 12),
    createdAt: new Date().toISOString(),
    status: 'pending',
  }
  const dir = plansDir(config)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return record
}

export async function readMigrationPlan(config, id) {
  const path = planPath(config, id)
  if (!path) return undefined
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

export async function deleteMigrationPlan(config, id) {
  const path = planPath(config, id)
  if (!path) return false
  try {
    await rm(path)
    return true
  } catch {
    return false
  }
}

export async function listMigrationPlans(config) {
  const dir = plansDir(config)
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const plans = []
  for (const name of names.filter((item) => item.endsWith('.json'))) {
    const plan = await readMigrationPlan(config, name.replace(/\.json$/, ''))
    if (plan) plans.push(plan)
  }
  return plans.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

export async function setMigrationPlanStatus(config, id, status, extra = {}, expectedStatus) {
  const plan = await readMigrationPlan(config, id)
  if (!plan) return undefined
  if (expectedStatus && (plan.status ?? 'pending') !== expectedStatus) {
    throw new D365Error(`Plan ${id} is no longer ${expectedStatus}`, {
      code: 'plan-not-pending',
      hint: 'Refresh the plan list and create a new plan before executing.',
    })
  }
  const next = { ...plan, ...extra, status, updatedAt: new Date().toISOString() }
  await writeFile(planPath(config, id), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

export async function readMigrationRuns(config, limit = 20) {
  const dir = runsDir(config)
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const runs = []
  for (const name of names.filter((item) => item.endsWith('.json')).sort().reverse().slice(0, limit)) {
    try {
      runs.push(JSON.parse(await readFile(join(dir, name), 'utf8')))
    } catch {
      // A half-written run file is skipped rather than failing the listing.
    }
  }
  return runs
}

// ---------------------------------------------------------------- metadata --

/** Chunk an array; OData `or` chains and request bodies both need a bound. */
function chunk(items, size) {
  const out = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

function envOf(config, key, label) {
  const env = config.environments[key]
  if (!env) {
    const available = Object.keys(config.environments).join(', ')
    throw new D365Error(t('sync.envMissing', { label, key: key || t('sync.notSpecified') }), {
      code: 'unknown-environment',
      hint: t('sync.available', { available }),
    })
  }
  return env
}

function normalizeOrgUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/, '').toLowerCase()
}

function environmentChanged(key) {
  return new D365Error(`Environment ${key} no longer points to the planned organization`, {
    code: 'environment-changed',
    hint: 'Create and review a new plan before executing.',
  })
}

/**
 * Read one entity's set name, primary id and primary name attribute.
 *
 * Accepts either the logical name (`account`) or the set name (`accounts`),
 * because both spellings appear in user requests.
 */
export async function readEntityInfo(client, entity, signal) {
  const candidate = String(entity ?? '').trim()
  if (!candidate) throw new D365Error(t('sync.entityRequired'), { code: 'missing-entity' })
  const select = 'LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute'

  const attempts = [
    `LogicalName eq '${odataString(candidate)}' or EntitySetName eq '${odataString(candidate)}'`,
    `LogicalName eq '${odataString(candidate)}'`,
  ]
  for (const filter of attempts) {
    try {
      // `EntityDefinitions` rejects $top; asking without it keeps this to one
      // request per attempt.
      const page = await getPagedWithSelectFallback(client, 'EntityDefinitions', { __noTop: true, $select: select, $filter: filter }, 2, signal)
      const row = page?.page?.records?.[0]
      if (row) {
        return {
          logical: row.LogicalName,
          set: row.EntitySetName ?? `${row.LogicalName}s`,
          idField: row.PrimaryIdAttribute ?? `${row.LogicalName}id`,
          nameField: row.PrimaryNameAttribute,
        }
      }
    } catch (error) {
      // A rejected filter shape is worth one narrower retry; a 401 or a timeout
      // is not, and must surface as itself.
      if (error?.status !== 400) throw error
    }
  }
  throw new D365Error(t('sync.entityMissing', { entity: candidate }), {
    code: 'unknown-entity',
    hint: t('sync.entityMissingHint'),
  })
}

/** Read the attribute catalogue; `$top` is rejected by this endpoint. */
async function readAttributes(client, logical, signal) {
  const page = await getPagedWithSelectFallback(client, `EntityDefinitions(LogicalName='${odataString(logical)}')/Attributes`, {
    __noTop: true,
    $select: 'LogicalName,AttributeType,IsValidForCreate,IsValidForUpdate,IsValidForRead',
  }, Infinity, signal)
  const targets = await readLookupTargets(client, logical, signal)
  const navigation = await readNavigationNames(client, logical, signal)
  return (page?.page?.records ?? []).map((row) => ({
    name: row.LogicalName,
    type: row.AttributeType,
    writable: row.IsValidForCreate !== false,
    updatable: row.IsValidForUpdate === true,
    lookup: LOOKUP_TYPES.has(row.AttributeType),
    targets: targets.get(row.LogicalName) ?? [],
    navigation: navigation.get(String(row.LogicalName).toLowerCase()) ?? null,
  }))
}

/**
 * The name a lookup is bound by is the *navigation property* name, which is not
 * always the attribute's logical name: a custom relationship can keep
 * `contoso_approverid` as the column while the navigation property is
 * `contoso_ApproverId`. Binding the logical name then fails with 0x80048d19
 * ("An undeclared property ... which only has property annotations in the
 * payload"). One cast request per entity maps logical name -> navigation name.
 */
async function readNavigationNames(client, logical, signal) {
  const map = new Map()
  try {
    const page = await getPagedWithSelectFallback(
      client,
      'RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata',
      {
        __noTop: true,
        $select: 'ReferencingAttribute,ReferencingEntityNavigationPropertyName',
        $filter: `ReferencingEntity eq '${odataString(logical)}'`,
      },
      Infinity,
      signal,
    )
    for (const row of page?.page?.records ?? []) {
      const attribute = String(row.ReferencingAttribute ?? '').toLowerCase()
      const navigation = row.ReferencingEntityNavigationPropertyName
      if (attribute && navigation) map.set(attribute, String(navigation))
    }
  } catch (error) {
    // Relationship metadata can be gated on some orgs; without it the logical
    // name is still the common case, so this stays a soft failure.
    if (error?.status === 401 || error?.status === 403) throw error
  }
  return map
}

/**
 * Lookup targets live on `LookupAttributeMetadata`, not on the base
 * `AttributeMetadata` the collection returns: selecting `Targets` there fails
 * with 0x80060888 ("Could not find a property named 'Targets'"). One cast
 * request per entity gets the whole map, so each lookup knows which table(s) it
 * may point at.
 */
async function readLookupTargets(client, logical, signal) {
  const map = new Map()
  try {
    const page = await getPagedWithSelectFallback(
      client,
      `EntityDefinitions(LogicalName='${odataString(logical)}')/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata`,
      { __noTop: true, $select: 'LogicalName,Targets' },
      Infinity,
      signal,
    )
    for (const row of page?.page?.records ?? []) {
      if (row.LogicalName && Array.isArray(row.Targets) && row.Targets.length) map.set(row.LogicalName, row.Targets)
    }
  } catch (error) {
    // A shape this org will not serve is not fatal: lookups still resolve by
    // GUID, and the polymorphic case says so instead of guessing a table.
    if (error?.status === 401 || error?.status === 403) throw error
  }
  return map
}

/**
 * Which source columns travel. Explicit `fields` win; otherwise every writable
 * simple or lookup column except bookkeeping.
 */
export function chooseFields(attributes, options = {}) {
  const byName = new Map(attributes.map((attribute) => [attribute.name, attribute]))
  const requested = Array.isArray(options.fields) ? options.fields.map((item) => String(item).trim()).filter(Boolean) : []

  if (requested.length) {
    const unknown = requested.filter((name) => !byName.has(name))
    if (unknown.length) {
      throw new D365Error(t('sync.fieldsMissing', { fields: unknown.join(', ') }), {
        code: 'unknown-attribute',
        hint: t('sync.fieldsMissingHint', { entity: options.entity ?? t('sync.thisTable') }),
      })
    }
    const blocked = requested.filter((name) => {
      const attribute = byName.get(name)
      return !attribute.writable || SYSTEM_ATTRIBUTES.has(name) || name === 'ownerid'
    })
    if (blocked.length) {
      throw new D365Error(t('sync.fieldsReadonly', { fields: blocked.join(', ') }), {
        code: 'readonly-attribute',
        hint: t('sync.fieldsReadonlyHint'),
      })
    }
    // includeState governs statecode/statuscode for the default field set, so an
    // explicit list must obey it too: otherwise the plan shows them, the preview
    // promises them, and buildBody strips them at write time.
    const explicit = options.includeState === true
      ? requested
      : requested.filter((name) => name !== 'statecode' && name !== 'statuscode')
    return explicit.map((name) => toPlanField(byName.get(name)))
  }

  const includeState = options.includeState === true
  return attributes
    .filter((attribute) => {
      if (SYSTEM_ATTRIBUTES.has(attribute.name)) return false
      if (attribute.name === 'ownerid') return false
      if (attribute.name === 'statecode' || attribute.name === 'statuscode') return includeState
      if (!attribute.writable) return false
      return SIMPLE_TYPES.has(attribute.type) || LOOKUP_TYPES.has(attribute.type)
    })
    .map(toPlanField)
}

function toPlanField(attribute) {
  return {
    name: attribute.name,
    type: attribute.type,
    lookup: LOOKUP_TYPES.has(attribute.type),
    targets: attribute.targets ?? [],
    navigation: attribute.navigation ?? attribute.name,
    navigationKnown: Boolean(attribute.navigation),
  }
}

// ------------------------------------------------------------------- scope --

/**
 * Parse a `since` timestamp.
 *
 * An ISO string without an offset is a wall-clock reading: `new Date` would
 * interpret it as UTC, which shifts the window by the local offset. Build the
 * local instant explicitly instead; a string with `Z` or `±hh:mm` keeps its
 * exact meaning.
 * @returns `{ date, local }` — `local` is true when the value had no offset.
 */
function parseSince(value) {
  const text = String(value).trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(text)
  if (!match) return { date: new Date(text), local: false }
  const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1).map((part) => (part === undefined ? 0 : Number(part)))
  const millisecond = Math.floor(Number(`0.${match[7] ?? '0'}`) * 1000)
  const date = new Date(year, month - 1, day, hour, minute, second, millisecond)
  // A field like 2026-13-45 rolls over instead of failing, so check it round-trips.
  const valid = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    && date.getHours() === hour && date.getMinutes() === minute && date.getSeconds() === second
  return { date: valid ? date : new Date(Number.NaN), local: true }
}

/**
 * Turn the caller's scope into one OData filter, defaulting to the whole table.
 *
 * "Sync today's accounts" is a date window on createdon, "the ones I fixed" is
 * a filter, and a hand-written fetchXml is already exact. With no condition at
 * all the whole table is the documented default; the plan reports the volume so
 * a big table gets a recommendation to narrow it rather than a silent guess.
 */
export function describeScope(options = {}) {
  const fetchXml = typeof options.fetchXml === 'string' ? options.fetchXml.trim() : ''
  const filter = typeof options.filter === 'string' ? options.filter.trim() : ''
  const ids = Array.isArray(options.ids) ? options.ids.map((item) => String(item).trim()).filter(Boolean) : []
  const since = options.since === undefined || options.since === null || options.since === '' ? '' : String(options.since).trim()
  const mode = options.mode ?? 'new'

  if (fetchXml) {
    const entity = /<entity[^>]*\bname\s*=\s*["']([^"']+)["']/i.exec(fetchXml)?.[1]
    return { kind: 'fetchXml', fetchXml, filter: '', ids: [], since: '', mode, description: `fetchXml${entity ? ` (${entity})` : ''}` }
  }
  if (ids.length) {
    return { kind: 'ids', fetchXml: '', filter: '', ids, since: '', mode, description: `${ids.length} specified GUID(s)` }
  }
  if (since) {
    const parsed = parseSince(since)
    const date = parsed.date
    if (Number.isNaN(date.getTime())) {
      throw new D365Error(t('sync.badSince', { since }), {
        code: 'bad-since',
        hint: t('sync.badSinceHint'),
      })
    }
    const field = mode === 'modified' ? 'modifiedon' : 'createdon'
    const iso = date.toISOString()
    const composed = filter ? `(${filter}) and ${field} ge ${iso}` : `${field} ge ${iso}`
    const localNote = parsed.local ? ' (since has no time zone; interpreted as local time)' : ''
    return {
      kind: 'filter',
      fetchXml: '',
      filter: composed,
      ids: [],
      since: iso,
      mode,
      sinceLocal: parsed.local || undefined,
      description: `${field} ge ${iso}${localNote}${filter ? ` and ${filter}` : ''}`,
    }
  }
  if (filter) {
    return { kind: 'filter', fetchXml: '', filter, ids: [], since: '', mode, description: filter }
  }
  if (mode === 'all') {
    // "Everything" is a scope the caller can state on purpose; the record cap
    // then decides how much of it the plan actually covers, and the plan says so.
    return {
      kind: 'all',
      fetchXml: '',
      filter: '',
      ids: [],
      since: '',
      mode,
      description: 'All records (no time condition; limited by maxRecords)',
    }
  }
  // No condition at all: the documented default is the whole table. The plan
  // then reports the real volume and suggests a narrower scope when it is big,
  // instead of refusing or silently guessing what "today's" means.
  return {
    kind: 'all',
    fetchXml: '',
    filter: '',
    ids: [],
    since: '',
    mode: 'all',
    implicit: true,
    description: 'All records (no condition supplied; defaults to the full table; limited by maxRecords)',
  }
}

/**
 * Make a caller's fetchXml sufficient for a migration plan.
 *
 * The plan needs the primary key on every row to build the id map, but a fetch
 * that lists columns often leaves it out; the root entity therefore gets it
 * added when missing. `select` is the union of the fetch's own attributes so the
 * plan reports what was actually read instead of dropping the information.
 * @returns `{ fetchXml, select }`; `select` is undefined when the fetch asks for
 * every column (`<all-attributes/>`), because that union is not enumerable here.
 */
export function prepareFetchXml(fetchXml, idField) {
  // Attributes inside a <link-entity> belong to the joined table, not to the row.
  const root = fetchXml.replace(/<link-entity\b[\s\S]*?<\/link-entity>/gi, '')
  const attributes = []
  for (const match of root.matchAll(/<attribute\b[^>]*\bname\s*=\s*["']([^"']+)["']/gi)) attributes.push(match[1])
  if (/<all-attributes\s*\/?>/i.test(root)) return { fetchXml, select: undefined }
  const field = String(idField)
  if (attributes.some((name) => name.toLowerCase() === field.toLowerCase())) {
    return { fetchXml, select: [...new Set(attributes)].join(',') }
  }
  // Match an opening root tag only: a self-closing `<entity .../>` cannot take
  // children, so injecting into it would produce invalid fetchXml.
  const patched = fetchXml.replace(/(<entity\b[^>]*(?<!\/)>)/i, (tag) => `${tag}<attribute name="${field}"/>`)
  // No root <entity> means the fetch is malformed; leave it untouched so the id
  // guard reports the row instead of pretending the fetch was repaired.
  if (patched === fetchXml) return { fetchXml, select: [...new Set(attributes)].join(',') }
  return { fetchXml: patched, select: [...new Set([...attributes, field])].join(',') }
}

/** Read the source rows for one scope. @returns `{ rows, hasMore }`. */
async function readRows(client, info, scope, fields, maxRecords, signal) {
  const lookupSelect = fields.filter((field) => field.lookup).map((field) => `_${field.name}_value`)
  const plainSelect = fields.filter((field) => !field.lookup).map((field) => field.name)
  const select = [...new Set([
    info.idField,
    ...plainSelect,
    ...lookupSelect,
    'createdon',
    'statecode',
    'statuscode',
    '_ownerid_value',
  ])].join(',')

  if (scope.kind === 'fetchXml') {
    // A fetch that omits the primary key yields rows without an id, which used to
    // become `String(undefined)` and then `accountid eq undefined` (400) or a
    // collapsed id map. Ask for the key explicitly and report the columns read.
    const prepared = prepareFetchXml(scope.fetchXml, info.idField)
    const page = await client.getPaged(info.set, { fetchXml: prepared.fetchXml }, maxRecords, signal)
    return { rows: page.records ?? [], hasMore: page.hasMore, select: prepared.select }
  }

  if (scope.kind === 'ids') {
    const rows = []
    let hasMore = false
    for (const group of chunk(scope.ids, 20)) {
      if (rows.length >= maxRecords) {
        // The id list itself is longer than the read cap: say so instead of
        // reporting a complete read.
        hasMore = true
        break
      }
      const filter = group.map((id) => `${info.idField} eq ${/^[0-9a-f-]{36}$/i.test(id) ? id : `'${odataString(id)}'`}`).join(' or ')
      const page = await client.getPaged(info.set, { $select: select, $filter: `(${filter})` }, maxRecords, signal)
      rows.push(...page.records.slice(0, maxRecords - rows.length))
      if (rows.length >= maxRecords && scope.ids.length > rows.length) hasMore = true
    }
    return { rows, hasMore, select }
  }

  const params = { $select: select, $orderby: `${info.idField} asc` }
  if (scope.filter) params.$filter = scope.filter
  const page = await client.getPaged(info.set, params, maxRecords, signal)
  return { rows: page.records, hasMore: page.hasMore, select }
}

// ------------------------------------------------------- lookup resolution --

function singleKeyed(client, path, params, signal) {
  return client.requestJson(client.buildUrl(path, params), { signal })
}

async function tryKeyed(client, path, params, signal) {
  try {
    return await singleKeyed(client, path, params, signal)
  } catch (error) {
    if (error?.status === 404) return undefined
    throw error
  }
}

/**
 * The primary-name attribute of a referenced entity, resolved per environment
 * (a customised set name differs between orgs).
 */
async function entityInfoFor(client, logical, cache, signal) {
  const key = String(logical).toLowerCase()
  if (cache.entities.has(key)) return cache.entities.get(key)
  const info = await readEntityInfo(client, logical, signal).catch(() => null)
  cache.entities.set(key, info)
  return info
}

/** Names for a set of ids, chunked; missing rows are simply absent. */
async function readNames(client, info, field, ids, signal) {
  const names = new Map()
  if (!info?.nameField) return names
  for (const group of chunk(ids, 20)) {
    const filter = group.map((id) => `${info.idField} eq ${id}`).join(' or ')
    const page = await client.getPaged(info.set, { $select: `${info.idField},${info.nameField}`, $filter: `(${filter})` }, group.length + 1, signal)
    for (const row of page.records ?? []) names.set(String(row[info.idField]).toLowerCase(), row[info.nameField])
  }
  return names
}

/** Which of these ids already exist in the target. */
async function existingIds(client, info, ids, signal) {
  const found = new Set()
  for (const group of chunk(ids, 20)) {
    const filter = group.map((id) => `${info.idField} eq ${id}`).join(' or ')
    const page = await client.getPaged(info.set, { $select: info.idField, $filter: `(${filter})` }, group.length + 1, signal)
    for (const row of page.records ?? []) found.add(String(row[info.idField]).toLowerCase())
  }
  return found
}

/** Exact primary-name match in the target; `>=2` hits are ambiguous, not a match. */
async function findByName(client, info, name, signal) {
  if (!info?.nameField || name === undefined || name === null || String(name).trim() === '') return { matches: [] }
  const page = await client.getPaged(info.set, {
    $select: `${info.idField},${info.nameField}`,
    $filter: `${info.nameField} eq '${odataString(String(name))}'`,
  }, 3, signal)
  return { matches: page.records ?? [] }
}

/**
 * Which entity actually holds each id in the source.
 *
 * `customerid` and `ownerid` point at more than one table, and matching a
 * contact's name against accounts because the account lookup happened to be
 * tried first would silently attach the wrong record. The owning table is
 * therefore read from the source, not guessed from the attribute's Targets.
 */
async function typeOfIds(client, candidates, ids, signal) {
  const found = new Map()
  const pending = () => ids.filter((id) => !found.has(id.toLowerCase()))
  for (const logical of candidates) {
    if (!pending().length) break
    const info = await readEntityInfo(client, logical, signal).catch(() => null)
    if (!info) continue
    for (const group of chunk(pending(), 20)) {
      const filter = group.map((id) => `${info.idField} eq ${id}`).join(' or ')
      const page = await client.getPaged(info.set, { $select: info.idField, $filter: `(${filter})` }, group.length + 1, signal)
      for (const row of page.records ?? []) found.set(String(row[info.idField]).toLowerCase(), logical)
    }
  }
  return found
}

/**
 * Resolve every lookup value of every row against the target.
 *
 * Resolution order is fixed: same GUID, then a row this same plan creates
 * (deferred), then primary-name match, then missing. A deferred reference is
 * not missing: the record it points at has no target id yet, and execution
 * resolves it through the id map once that record has been written.
 * Nothing is written here; the plan only records what would happen.
 */
async function resolveLookups(sourceClient, targetClient, sourceCache, targetCache, rows, fields, options, signal, planIndex) {
  const lookups = fields.filter((field) => field.lookup)
  /** key `${rowId}|${attribute}` -> resolution, plus `*|attr|id` for the shared lookups */
  const results = new Map()
  const summary = []
  // Lookups can point at a record the same plan writes: the same table (the
  // single-entity case) or another table of a parent/child plan. Both are
  // deferred until execution; only `planIndex` knows about the second kind.
  const batchLogical = String(sourceCache.info.logical).toLowerCase()
  const batchIds = new Set(rows.map((row) => String(row[sourceCache.info.idField]).toLowerCase()))

  for (const field of lookups) {
    const values = new Map()
    for (const row of rows) {
      const value = row[`_${field.name}_value`]
      if (value) values.set(String(row[sourceCache.info.idField]), String(value))
    }
    const entry = {
      attribute: field.name,
      navigation: field.navigation,
      targets: field.targets,
      filled: values.size,
      sameGuid: 0,
      byName: 0,
      inBatch: 0,
      missing: 0,
      ambiguous: 0,
      empty: rows.length - values.size,
      missingSamples: [],
    }
    if (!values.size) {
      summary.push(entry)
      continue
    }

    const distinct = [...new Set(values.values())]
    const single = field.targets.length === 1 ? field.targets[0] : null
    const types = single
      ? new Map(distinct.map((id) => [id.toLowerCase(), single]))
      : await typeOfIds(sourceClient, field.targets, distinct, signal)

    // Group by the table that owns the value, so each id is resolved once.
    const groups = new Map()
    for (const id of distinct) {
      const logical = types.get(id.toLowerCase())
      if (!logical) {
        const reason = field.targets.length
          ? 'The source environment could not find the referenced record (it may have been deleted)'
          : 'Metadata did not identify the lookup target table, so the target table cannot be determined'
        results.set(`*|${field.name}|${id}`, { how: 'missing', sourceId: id, reason })
        continue
      }
      if (!groups.has(logical)) groups.set(logical, [])
      groups.get(logical).push(id)
    }

    for (const [logical, ids] of groups) {
      const sourceInfo = await entityInfoFor(sourceClient, logical, sourceCache, signal)
      const targetInfo = await entityInfoFor(targetClient, logical, targetCache, signal)
      if (!sourceInfo || !targetInfo) {
        for (const id of ids) {
          results.set(`*|${field.name}|${id}`, { how: 'missing', sourceId: id, reason: `The target environment does not contain table ${logical}` })
        }
        continue
      }

      const names = options.resolveLookups === false ? new Map() : await readNames(sourceClient, sourceInfo, sourceInfo.idField, ids, signal)
      const present = await existingIds(targetClient, targetInfo, ids, signal)

      for (const id of ids) {
        if (present.has(id.toLowerCase())) {
          // Same GUID in both orgs: a mirror-copy can carry the value as-is.
          results.set(`*|${field.name}|${id}`, { how: 'same-guid', targetId: id, targetSet: targetInfo.set, sourceId: id, name: names.get(id.toLowerCase()) })
          continue
        }
        // The value points at a row this same plan creates: it has no target id
        // yet, so it is deferred, not missing. Execution binds it through the id
        // map after that record is written; onMissingLookup only decides what to
        // do if it is still unresolved by then.
        const indexed = planIndex?.get(id.toLowerCase())
        if (indexed || (String(logical).toLowerCase() === batchLogical && batchIds.has(id.toLowerCase()))) {
          results.set(`*|${field.name}|${id}`, {
            how: 'deferred',
            sourceId: id,
            targetId: options.keepGuid ? id : undefined,
            targetSet: targetInfo.set,
            targetLogical: indexed?.logical ? String(indexed.logical) : String(logical),
            name: names.get(id.toLowerCase()),
          })
          continue
        }
        const name = names.get(id.toLowerCase())
        if (!name || options.resolveLookups === false) {
          results.set(`*|${field.name}|${id}`, {
            how: 'missing',
            sourceId: id,
            name,
            reason: options.resolveLookups === false ? 'Lookup name resolution was disabled for this run (includeLookups=false)' : 'The source environment could not read the referenced name',
          })
          continue
        }
        const found = await findByName(targetClient, targetInfo, name, signal)
        if (found.matches.length === 1) {
          results.set(`*|${field.name}|${id}`, {
            how: 'by-name',
            targetId: String(found.matches[0][targetInfo.idField]),
            targetSet: targetInfo.set,
            sourceId: id,
            name,
          })
        } else if (found.matches.length > 1) {
          results.set(`*|${field.name}|${id}`, { how: 'ambiguous', sourceId: id, name, reason: `The target has ${found.matches.length} ${logical} rows with the same name` })
        } else {
          results.set(`*|${field.name}|${id}`, { how: 'missing', sourceId: id, name, reason: `No matching ${logical} was found in the target by name` })
        }
      }
    }

    for (const row of rows) {
      const rowId = String(row[sourceCache.info.idField])
      const value = values.get(rowId)
      if (!value) {
        results.set(`${rowId}|${field.name}`, { how: 'empty' })
        continue
      }
      const resolution = results.get(`*|${field.name}|${value}`) ?? { how: 'missing', sourceId: value, reason: 'Could not resolve' }
      results.set(`${rowId}|${field.name}`, resolution)
      if (resolution.how === 'same-guid') entry.sameGuid += 1
      else if (resolution.how === 'by-name') entry.byName += 1
      else if (resolution.how === 'deferred') entry.inBatch += 1
      else if (resolution.how === 'ambiguous') {
        entry.ambiguous += 1
        if (entry.missingSamples.length < 5) entry.missingSamples.push({ sourceId: value, name: resolution.name, reason: resolution.reason })
      } else if (resolution.how === 'missing') {
        entry.missing += 1
        if (entry.missingSamples.length < 5) entry.missingSamples.push({ sourceId: value, name: resolution.name, reason: resolution.reason })
      }
    }
    summary.push(entry)
  }

  return { results, summary }
}

// ------------------------------------------------------------------ owners --

/**
 * How to find the same owner in the target.
 *
 * The owner's own table decides what can be compared: a user carries a domain
 * name (and a login address), a team carries a name. An email address is only
 * ever matched against the email column — putting it into `name eq '<email>'`
 * for a team never matches, which is what `ownerMode: 'map'` used to do.
 * @param {'user'|'team'} kind
 * @param {object} record — the source owner row
 * @returns `{ set, idField, key, filters }`; an empty `key` means there is nothing to match on.
 */
export function ownerLookup(kind, record) {
  const text = (value) => (value === undefined || value === null ? '' : String(value).trim())
  if (kind === 'team') {
    const name = text(record?.name)
    const email = text(record?.emailaddress)
    const filters = []
    if (name) filters.push(`name eq '${odataString(name)}'`)
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) filters.push(`emailaddress eq '${odataString(email)}'`)
    return { set: 'teams', idField: 'teamid', key: name || email, filters }
  }
  const key = text(record?.domainname) || text(record?.internalemailaddress)
  return {
    set: 'systemusers',
    idField: 'systemuserid',
    key,
    filters: key ? [`domainname eq '${odataString(key)}' or internalemailaddress eq '${odataString(key)}'`] : [],
  }
}

/** Who owned the record in the source, and who should own it in the target. */
async function resolveOwners(sourceClient, targetClient, rows, options, signal) {
  const ownerIds = [...new Set(rows.map((row) => row._ownerid_value).filter(Boolean).map(String))]
  const map = new Map()
  let mapped = 0
  let fallback = 0

  for (const id of ownerIds) {
    const user = await tryKeyed(sourceClient, `systemusers(${id})`, { $select: 'domainname,internalemailaddress,fullname' }, signal)
    const team = user ? undefined : await tryKeyed(sourceClient, `teams(${id})`, { $select: 'name,emailaddress' }, signal)
    if (!user && !team) {
      map.set(id, { how: 'unknown', sourceId: id })
      continue
    }
    if (options.ownerMode === 'keep') {
      map.set(id, { how: 'keep', sourceId: id, targetId: id, set: user ? 'systemusers' : 'teams' })
      continue
    }
    if (options.ownerMode === 'caller') {
      map.set(id, { how: 'caller', sourceId: id })
      fallback += 1
      continue
    }
    const lookup = ownerLookup(user ? 'user' : 'team', user ?? team)
    const hits = new Map()
    for (const filter of lookup.filters) {
      const page = await targetClient.getPaged(lookup.set, { $select: lookup.idField, $filter: filter }, 3, signal)
      for (const row of page.records ?? []) hits.set(String(row[lookup.idField]).toLowerCase(), row)
      if (hits.size > 1) break
    }
    if (hits.size === 1) {
      const hit = [...hits.values()][0]
      map.set(id, { how: 'mapped', sourceId: id, targetId: hit[lookup.idField], set: lookup.set, key: lookup.key })
      mapped += 1
    } else if (hits.size > 1) {
      map.set(id, { how: 'ambiguous', sourceId: id, key: lookup.key || id, matches: hits.size })
      fallback += 1
    } else {
      map.set(id, { how: 'fallback', sourceId: id, key: lookup.key || id })
      fallback += 1
    }
  }

  return { map, distinct: ownerIds.length, mapped, fallback }
}

// -------------------------------------------------------------------- plan --

function numberArg(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

/**
 * Child tables that must never be swept into a plan implicitly: they are
 * bookkeeping/queue tables whose rows are not "the record's children" in any
 * sense a person would recognise, and `activityparty` alone can outnumber the
 * parent by orders of magnitude.
 */
const CHILD_SKIP_ENTITIES = new Set([
  'activityparty', 'principalobjectaccess', 'duplicaterecord', 'bulkoperationlog',
  'importentitylogging', 'importjob', 'workflowlog', 'audit', 'plugintracelog',
  'sdkmessageprocessingstepimage', 'syncerror', 'asyncoperation', 'processsession',
])
const CHILD_SKIP_ATTRIBUTES = new Set(['ownerid', 'owninguser', 'owningteam', 'owningbusinessunit'])

/** 1:N relationships where `logical` is the referenced (parent) side. */
async function childRelationships(client, logical, signal) {
  const page = await client.getPaged(
    `EntityDefinitions(LogicalName='${odataString(logical)}')/OneToManyRelationships`,
    { $select: 'SchemaName,ReferencingEntity,ReferencingAttribute,ReferencingEntityNavigationPropertyName' },
    500,
    signal,
  )
  const seen = new Set()
  const relations = []
  for (const row of page.records ?? []) {
    const entity = String(row.ReferencingEntity ?? '').trim()
    const attribute = String(row.ReferencingAttribute ?? '').trim()
    if (!entity || !attribute) continue
    const lower = entity.toLowerCase()
    if (lower === logical.toLowerCase()) continue
    if (CHILD_SKIP_ENTITIES.has(lower)) continue
    if (CHILD_SKIP_ATTRIBUTES.has(attribute.toLowerCase())) continue
    const key = `${lower}|${attribute.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    relations.push({
      entity,
      attribute,
      navigation: row.ReferencingEntityNavigationPropertyName ?? attribute,
    })
  }
  return relations
}

/** How many rows in `info.set` point at one of `parentIds` through `attribute`. */
async function countRelated(client, info, attribute, parentIds, signal) {
  let total = 0
  for (const group of chunk(parentIds, 10)) {
    const filter = group.map((id) => `_${attribute}_value eq ${id}`).join(' or ')
    try {
      const page = await client.getPaged(info.set, { __noTop: true, $apply: `filter(${filter})/aggregate($count as count)` }, 2, signal)
      total += Number(page.records?.[0]?.count ?? 0)
    } catch (error) {
      // `$apply` is not served by every org/query shape; a capped read is an
      // honest lower bound (and still enough to decide whether to ask).
      if (error?.status !== 400 && error?.code !== 'bad-request' && error?.code !== 'invalid-filter') throw error
      const page = await client.getPaged(info.set, { $select: info.idField, $filter: `(${filter})` }, 500, signal)
      total += (page.records ?? []).length
    }
  }
  return total
}

/**
 * Level-one child tables that hold rows for the selected parents. Detection is
 * deliberately one level deep: deeper levels are only explored after the user
 * says the children come too, and the walk stops as soon as a level is empty.
 */
export async function detectChildCandidates(sourceClient, targetClient, logical, parentIds, signal) {
  if (!parentIds.length) return []
  const candidates = []
  for (const relation of await childRelationships(sourceClient, logical, signal)) {
    let info
    try {
      info = await readEntityInfo(sourceClient, relation.entity, signal)
    } catch {
      continue
    }
    try {
      await readEntityInfo(targetClient, relation.entity, signal)
    } catch {
      continue // the target does not carry the table; nothing can be migrated there
    }
    const count = await countRelated(sourceClient, info, relation.attribute, parentIds, signal)
    if (count > 0) candidates.push({ ...relation, logical: info.logical, count })
  }
  return candidates.sort((a, b) => b.count - a.count)
}

/** Read the child rows that reference any of `parentIds`, up to `limit`. */
async function readChildRows(client, info, attribute, parentIds, fields, limit, signal) {
  const select = new Set(fields.map((field) => field.name))
  select.add(info.idField)
  if (info.nameField) select.add(info.nameField)
  const rows = []
  const seen = new Set()
  for (const group of chunk(parentIds, 10)) {
    if (rows.length >= limit) break
    const filter = group.map((id) => `_${attribute}_value eq ${id}`).join(' or ')
    const page = await client.getPaged(info.set, {
      $select: [...select].join(','),
      $filter: `(${filter})`,
    }, limit - rows.length, signal)
    for (const row of page.records ?? []) {
      const id = String(row[info.idField]).toLowerCase()
      if (seen.has(id)) continue
      seen.add(id)
      rows.push(row)
      if (rows.length >= limit) break
    }
  }
  return rows
}

/**
 * Add child tables to an existing plan, walking parents → children until the
 * requested depth or the first empty level. Only level one is filtered by the
 * user's selection; descendants follow their parent when it is included.
 */
/**
 * Many-to-many links a plan could carry.
 *
 * Counting links costs one navigation read per record because the intersect
 * table has no entity set; the scan is bounded and the plan says when it was a
 * sample. Nothing is added to the plan until the user answers the question.
 */
export async function detectRelationshipCandidates(sourceClient, targetClient, info, ids, signal) {
  const manyToMany = await readManyToMany(sourceClient, info.logical, signal)
  const candidates = []
  for (const relationship of manyToMany) {
    const side = sideFor(relationship, info.logical)
    if (!side) continue
    let targetInfo
    try {
      targetInfo = await readEntityInfo(targetClient, side.targetLogical, signal)
    } catch {
      // The other side does not exist in the target; an association cannot be
      // created there, so it is not offered rather than offered and failing.
      continue
    }
    const { associations, truncated } = await collectAssociations(
      sourceClient, info.set, info.idField, side, targetInfo, ids, MAX_ASSOCIATIONS, signal,
    )
    if (!associations.length) continue
    candidates.push({
      relationship: relationship.SchemaName,
      navigation: side.navigation,
      entity: info.logical,
      targetEntity: targetInfo.logical,
      targetSet: targetInfo.set,
      targetIdField: targetInfo.idField,
      targetNameField: targetInfo.nameField ?? null,
      count: associations.length,
      truncated,
    })
  }
  return candidates
}

/**
 * After the user said yes: read the links, resolve each linked record in the
 * target by GUID or exact name, and store the result in the plan.
 *
 * The linked records themselves are not created here — a relationship is not a
 * reason to migrate a third table behind the user's back.
 */
export async function attachRelationships(config, plan, maxAssociations = MAX_ASSOCIATIONS, signal) {
  const sourceEnv = envOf(config, plan.source.key, 'Source')
  const targetEnv = envOf(config, plan.target.key, 'Target')
  const sourceClient = makeClient(sourceEnv, config)
  const targetClient = makeClient(targetEnv, config)
  const parents = [{
    entity: plan.source.entity,
    set: plan.source.set,
    idField: plan.idField,
    nameField: plan.fields?.find((field) => field.name === plan.idField)?.name,
    records: plan.records,
  }]
  for (const child of plan.children?.entities ?? []) {
    parents.push({
      entity: child.entity,
      set: child.set,
      idField: child.idField,
      records: child.records,
      nameField: child.fields?.find((field) => field.name === child.idField)?.name,
    })
  }

  const entities = []
  let total = 0
  for (const parent of parents) {
    const info = { logical: parent.entity, set: parent.set, idField: parent.idField, nameField: parent.nameField }
    const manyToMany = await readManyToMany(sourceClient, parent.entity, signal)
    const ids = parent.records.map((record) => record.id)
    for (const relationship of manyToMany) {
      const side = sideFor(relationship, parent.entity)
      if (!side) continue
      let targetInfo
      try {
        targetInfo = await readEntityInfo(targetClient, side.targetLogical, signal)
      } catch {
        continue
      }
      const remaining = Math.max(1, maxAssociations - total)
      const { associations, truncated } = await collectAssociations(
        sourceClient, parent.set, parent.idField, side, targetInfo, ids, remaining, signal,
      )
      if (!associations.length) continue
      const resolved = await resolveAssociations(targetClient, targetInfo.set, targetInfo, associations, signal)
      total += resolved.length
      if (total > maxAssociations) {
        throw new D365Error(t('sync.relationships.limit', { max: maxAssociations }), {
          code: 'relationship-limit',
          hint: t('sync.relationships.limitHint'),
        })
      }
      entities.push({
        entity: parent.entity,
        set: parent.set,
        relationship: relationship.SchemaName,
        navigation: side.navigation,
        targetEntity: targetInfo.logical,
        targetSet: targetInfo.set,
        targetIdField: targetInfo.idField,
        associations: resolved,
        truncated,
        counts: {
          planned: resolved.length,
          resolved: resolved.filter((item) => item.targetId).length,
          missing: resolved.filter((item) => !item.targetId).length,
        },
      })
    }
  }

  plan.relationships = {
    decision: 'included',
    candidates: plan.relationships?.candidates ?? [],
    entities,
    counts: {
      associations: total,
      resolved: entities.reduce((sum, entry) => sum + entry.counts.resolved, 0),
      missing: entities.reduce((sum, entry) => sum + entry.counts.missing, 0),
    },
  }
  return plan.relationships
}

/**
 * Create the planned links after every record of the run exists.
 *
 * A failed association cannot roll back a written record, so it is counted and
 * listed; the run is marked partial instead of pretending success.
 */
export async function associateRelationships(targetClient, targetEnv, plan, idMap, options, signal) {
  const entries = plan.relationships?.entities ?? []
  const result = { counts: { planned: 0, associated: 0, skipped: 0, failed: 0 }, failures: [], entities: [] }
  if (!entries.length) return result
  const map = (id) => idMap.get(String(id).toLowerCase())

  for (const entry of entries) {
    const perEntry = { relationship: entry.relationship, entity: entry.entity, targetEntity: entry.targetEntity, counts: { planned: entry.associations.length, associated: 0, skipped: 0, failed: 0 } }
    for (const association of entry.associations) {
      result.counts.planned += 1
      const sourceId = map(association.sourceId)
      if (!sourceId || !association.targetId) {
        result.counts.skipped += 1
        perEntry.counts.skipped += 1
        continue
      }
      try {
        await associate(targetClient, targetEnv.url, entry.set, sourceId, entry.navigation, entry.targetSet, association.targetId, signal)
        result.counts.associated += 1
        perEntry.counts.associated += 1
      } catch (error) {
        if (isAlreadyAssociated(error)) {
          result.counts.skipped += 1
          perEntry.counts.skipped += 1
          continue
        }
        result.counts.failed += 1
        perEntry.counts.failed += 1
        result.failures.push({
          relationship: entry.relationship,
          entity: entry.entity,
          sourceId: association.sourceId,
          targetId: association.targetId,
          error: String(error?.message ?? error),
        })
      }
    }
    result.entities.push(perEntry)
  }
  return result
}

/**
 * After the user said yes: read the links, resolve each linked record in the
 * target by GUID or exact name, and store the result in the plan.
 *
 * The linked records themselves are not created here — a relationship is not a
 * reason to migrate a third table behind the user's back.
 */
export async function appendChildPlans(config, plan, selection, args = {}, signal) {
  const sourceEnv = envOf(config, plan.source.key, 'Source')
  const targetEnv = envOf(config, plan.target.key, 'Target')
  const sourceClient = makeClient(sourceEnv, config)
  const targetClient = makeClient(targetEnv, config)
  const options = plan.options
  const maxDepth = numberArg(args.childDepth, 5, 1, 5)
  const maxChildRecords = numberArg(args.maxChildRecords, 1_000, 1, MAX_RECORDS)
  const sourceCache = { entities: new Map() }
  const targetCache = { entities: new Map() }
  const planIndex = new Map(plan.records.map((record) => [
    record.id.toLowerCase(),
    { logical: plan.source.entity, set: plan.source.set },
  ]))
  const seen = new Set(plan.records.map((record) => `${plan.source.entity}|${record.id.toLowerCase()}`))
  const entities = []
  const summaries = []
  const allow = Array.isArray(selection) ? selection.map((name) => String(name).toLowerCase()) : null
  let frontier = [{ logical: plan.source.entity, ids: plan.records.map((record) => record.id) }]
  let depth = 0
  let total = 0

  while (frontier.length && depth < maxDepth) {
    depth += 1
    const next = []
    for (const parent of frontier) {
      for (const relation of await childRelationships(sourceClient, parent.logical, signal)) {
        if (allow && depth === 1 && !allow.includes(relation.entity.toLowerCase())) continue
        const info = await entityInfoFor(sourceClient, relation.entity, sourceCache, signal).catch(() => null)
        if (!info) continue
        const count = await countRelated(sourceClient, info, relation.attribute, parent.ids, signal)
        if (!count) continue
        if (total + count > maxChildRecords) {
          throw new D365Error(t('sync.children.limit', { limit: maxChildRecords, entity: info.logical }), {
            code: 'child-record-limit',
            hint: t('sync.children.limitHint', { limit: maxChildRecords }),
          })
        }
        const attributes = await readAttributes(sourceClient, info.logical, signal)
        const fields = chooseFields(attributes, { includeState: options.includeState, entity: info.logical })
        const rows = await readChildRows(sourceClient, info, relation.attribute, parent.ids, fields, count, signal)
        const fresh = rows.filter((row) => !seen.has(`${info.logical}|${String(row[info.idField]).toLowerCase()}`))
        for (const row of fresh) seen.add(`${info.logical}|${String(row[info.idField]).toLowerCase()}`)
        if (!fresh.length) continue
        total += fresh.length
        const targetInfo = await entityInfoFor(targetClient, info.logical, targetCache, signal).catch(() => null)
        if (!targetInfo) continue
        const ids = fresh.map((row) => String(row[info.idField]))
        const existing = options.keepGuid ? await existingIds(targetClient, targetInfo, ids, signal) : new Set()
        const { results, summary } = await resolveLookups(
          sourceClient, targetClient, { info, entities: sourceCache.entities },
          { info: targetInfo, entities: targetCache.entities }, fresh, fields, options, signal, planIndex,
        )
        for (const entry of summary) summaries.push({ ...entry, entity: info.logical })
        const owners = await resolveOwners(sourceClient, targetClient, fresh, options, signal)
        const records = recordsFromRows(fresh, info, fields, results, owners, existing, options)
        for (const record of records) planIndex.set(record.id.toLowerCase(), { logical: info.logical, set: info.set })
        entities.push({
          entity: info.logical,
          set: targetInfo.set,
          idField: info.idField,
          fields,
          records,
          parent: { entity: parent.logical, attribute: relation.attribute, navigation: relation.navigation },
          depth,
        })
        next.push({ logical: info.logical, ids })
      }
    }
    frontier = next
  }

  if (!entities.length) {
    plan.children = { ...plan.children, decision: 'excluded', depth: 0, entities: [], rows: 0 }
    return plan
  }
  plan.children = {
    decision: 'included',
    depth,
    entities,
    candidates: plan.children?.candidates ?? [],
    rows: total,
    tables: entities.length,
  }
  plan.lookupSummary = [...plan.lookupSummary, ...summaries]
  plan.counts.children = {
    tables: entities.length,
    rows: total,
    create: entities.reduce((sum, entity) => sum + entity.records.filter((record) => record.action === 'create').length, 0),
    conflict: entities.reduce((sum, entity) => sum + entity.records.filter((record) => record.action === 'conflict').length, 0),
  }
  plan.counts.read += total
  return plan
}

/** Turn source rows into plan records, with every lookup resolution attached. */
function recordsFromRows(rows, sourceInfo, fields, results, owners, existing, options) {
  return rows.map((row) => {
    const id = String(row[sourceInfo.idField])
    const values = {}
    const lookups = []
    for (const field of fields) {
      if (field.lookup) {
        const resolution = results.get(`${id}|${field.name}`) ?? { how: 'empty' }
        lookups.push({ attribute: field.name, navigation: field.navigation, ...resolution })
        if (resolution.how === 'same-guid' || resolution.how === 'by-name') values[field.name] = resolution.targetId
        else if (resolution.how === 'empty') values[field.name] = null
        // A deferred reference has no target id yet: leave the value out and let
        // execution bind it once the referenced record exists. Writing null here
        // would make the record look complete and hide the dependency.
        else if (resolution.how !== 'deferred' && options.onMissingLookup === 'null') values[field.name] = null
        continue
      }
      if (row[field.name] !== undefined) values[field.name] = row[field.name]
    }
    const owner = row._ownerid_value ? owners.map.get(String(row._ownerid_value)) : undefined
    return {
      id,
      action: existing.has(id.toLowerCase()) ? 'conflict' : 'create',
      name: sourceInfo.nameField ? row[sourceInfo.nameField] : undefined,
      createdon: row.createdon,
      statecode: row.statecode,
      statuscode: row.statuscode,
      values,
      lookups,
      owner,
      // Whether a record has an unresolved reference is a property of the
      // record, not of the policy: the `fail` guard later counts these, and
      // making it policy-dependent meant `fail` could never see them.
      blocked: lookups.some((lookup) => lookup.how === 'missing' || lookup.how === 'ambiguous'),
    }
  })
}

/**
 * Build a migration plan. Reads both environments; writes nothing.
 */
export async function buildPlan(config, args = {}, signal) {
  const sourceKey = String(args.source ?? '').trim()
  const targetKey = String(args.target ?? '').trim()
  if (!sourceKey || !targetKey) {
    throw new D365Error(t('sync.sourceTargetRequired'), {
      code: 'missing-environment',
      hint: t('sync.sourceTargetRequiredHint', { available: Object.keys(config.environments).join(', ') }),
    })
  }
  if (sourceKey === targetKey) {
    throw new D365Error(t('sync.sameEnvironment'), { code: 'same-environment', hint: t('sync.sameEnvironmentHint') })
  }
  const sourceEnv = envOf(config, sourceKey, 'Source')
  const targetEnv = envOf(config, targetKey, 'Target')
  const sourceClient = makeClient(sourceEnv, config)
  const targetClient = makeClient(targetEnv, config)

  const scope = describeScope(args)
  const maxRecords = numberArg(args.maxRecords, 500, 1, MAX_RECORDS)
  const options = {
    keepGuid: true,
    resolveLookups: args.includeLookups !== false,
    ownerMode: ['map', 'keep', 'caller'].includes(args.ownerMode) ? args.ownerMode : 'map',
    conflict: ['report', 'skip', 'overwrite'].includes(args.conflict) ? args.conflict : 'report',
    onMissingLookup: ['report', 'null', 'fail'].includes(args.onMissingLookup) ? args.onMissingLookup : 'report',
    bypassPlugins: args.bypassPlugins !== false,
    preserveCreatedOn: args.preserveCreatedOn !== false,
    suppressDuplicateDetection: args.suppressDuplicateDetection !== false,
    includeState: args.includeState === true,
    concurrency: numberArg(args.concurrency, 4, 1, 8),
    batchSize: numberArg(args.batchSize, 50, 10, 500),
  }

  const sourceCache = { info: await readEntityInfo(sourceClient, args.entity, signal), entities: new Map() }
  const targetCache = { info: await readEntityInfo(targetClient, args.entity, signal), entities: new Map() }
  sourceCache.info.attributes = await readAttributes(sourceClient, sourceCache.info.logical, signal)

  const fields = chooseFields(sourceCache.info.attributes, {
    fields: args.fields,
    includeState: options.includeState,
    entity: sourceCache.info.logical,
  })
  if (!fields.length) {
    throw new D365Error(t('sync.noFields'), { code: 'no-fields', hint: t('sync.noFieldsHint') })
  }

  // Keeping the source GUID is not a separate toggle to guess at: it follows the
  // field list. A field list that carries the primary key mirrors the record
  // (same GUID); one that leaves it out lets the target assign a new id, and the
  // references inside the batch are remapped. An explicit keepGuid still wins.
  const explicitKeepGuid = typeof args.keepGuid === 'boolean' ? args.keepGuid : undefined
  const carriesId = fields.some((field) => field.name === sourceCache.info.idField)
  options.keepGuid = explicitKeepGuid ?? carriesId
  options.keepGuidBecause = explicitKeepGuid !== undefined
    ? 'explicit'
    : carriesId ? 'id-in-fields' : 'no-id-in-fields'

  const { rows, hasMore, select } = await readRows(sourceClient, sourceCache.info, scope, fields, maxRecords, signal)
  // Without an id nothing downstream can key the row: it would turn into
  // `String(undefined)`, then into `id eq undefined` in a filter and a collapsed
  // id map. Say which row failed instead of emitting "undefined".
  const idField = sourceCache.info.idField
  const idless = rows.find((row) => row?.[idField] === undefined || row?.[idField] === null || String(row?.[idField]).trim() === '')
  if (idless) {
    const label = sourceCache.info.nameField ? idless[sourceCache.info.nameField] : undefined
    throw new D365Error(t('sync.missingId', { idField, record: label === undefined ? '' : ` (${t('sync.record')}: ${label})` }), {
      code: 'missing-id',
      hint: t('sync.missingIdHint', { idField }),
    })
  }
  // `hasMore` is reported, never silently dropped: the cap is a guard rail, and
  // the plan says how much it read so a truncated scope cannot look complete.
  const warnings = []
  if (scope.implicit) {
    warnings.push(t('sync.implicitAllWarning', {
      rows: rows.length,
      limit: hasMore ? t('sync.limitReachedMoreRemain') : '',
    }))
  }
  if (hasMore) {
    warnings.push(t('sync.truncatedWarning', { rows: rows.length, maxRecords }))
  }
  // A lookup is bound through its navigation property name; if relationship
  // metadata did not answer, the logical name is only a guess, and the failure
  // would otherwise show up at write time as 0x80048d19 "undeclared property".
  const unknownNavigation = fields.filter((field) => field.lookup && !field.navigationKnown)
  if (unknownNavigation.length) {
    const sample = unknownNavigation.slice(0, 5).map((field) => field.name).join(', ')
    warnings.push(t('sync.navigationWarning', {
      count: unknownNavigation.length,
      sample,
      more: unknownNavigation.length > 5 ? t('sync.etc') : '',
    }))
  }
  const ids = rows.map((row) => String(row[sourceCache.info.idField]))
  // Every record this plan writes is addressable as a deferred lookup target.
  // That is what lets a child row bind to its parent (and the reverse) without
  // guessing a name, and it works across entities, not only inside one table.
  const planIndex = new Map(ids.map((id) => [id.toLowerCase(), { logical: sourceCache.info.logical, set: sourceCache.info.set }]))
  const existing = options.keepGuid ? await existingIds(targetClient, targetCache.info, ids, signal) : new Set()
  const { results, summary: lookupSummary } = await resolveLookups(
    sourceClient, targetClient, sourceCache, targetCache, rows, fields, options, signal, planIndex,
  )
  const owners = await resolveOwners(sourceClient, targetClient, rows, options, signal)
  const records = recordsFromRows(rows, sourceCache.info, fields, results, owners, existing, options)

  const conflicts = records.filter((record) => record.action === 'conflict').length
  const blocked = records.filter((record) => record.blocked).length
  // Split the blocked rows by what they would otherwise have done, so a caller
  // can subtract them from the matching bucket instead of guessing.
  const blockedCreate = records.filter((record) => record.blocked && record.action === 'create').length
  const blockedConflict = blocked - blockedCreate
  const missing = lookupSummary.reduce((sum, entry) => sum + entry.missing + entry.ambiguous, 0)

  // Children are detected even when the caller did not ask for them: migrating
  // only the rows in scope and saying nothing is the failure this change
  // removes. Nothing is added to the plan until the user answers the question.
  const childrenExcluded = args.includeChildren === false || args.includeChildren === 'exclude'
  const candidates = childrenExcluded
    ? []
    : await detectChildCandidates(sourceClient, targetClient, sourceCache.info.logical, ids, signal)

  // Many-to-many links are offered the same way as children: detected up
  // front, never added silently, and never written before the user answers.
  const relationshipsExcluded = args.includeRelationships === false || args.includeRelationships === 'exclude'
  const relationshipCandidates = relationshipsExcluded
    ? []
    : await detectRelationshipCandidates(sourceClient, targetClient, sourceCache.info, ids, signal)

  return {
    kind: 'data-sync',
    source: { key: sourceKey, url: sourceEnv.url, entity: sourceCache.info.logical, set: sourceCache.info.set },
    target: { key: targetKey, url: targetEnv.url, entity: targetCache.info.logical, set: targetCache.info.set },
    scope: { ...scope, description: scope.description, select },
    options,
    fields,
    idField: sourceCache.info.idField,
    limits: { maxRecords, read: rows.length, hasMore },
    warnings,
    lookupSummary,
    owners: { distinct: owners.distinct, mapped: owners.mapped, fallback: owners.fallback },
    children: { depth: 0, decision: childrenExcluded ? 'excluded' : (candidates.length ? 'pending' : 'none'), candidates },
    relationships: {
      decision: relationshipsExcluded ? 'excluded' : (relationshipCandidates.length ? 'pending' : 'none'),
      candidates: relationshipCandidates,
      entities: [],
      counts: { associations: 0 },
    },
    counts: {
      read: rows.length,
      create: records.filter((record) => record.action === 'create').length,
      conflict: conflicts,
      blocked,
      blockedCreate,
      blockedConflict,
      missingLookups: missing,
    },
    records,
  }
}

// ----------------------------------------------------------------- execute --

/** Run `worker` over `items` with a bounded number of in-flight requests. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let index = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index
      index += 1
      results[current] = await worker(items[current], current)
    }
  })
  await Promise.all(runners)
  return results
}

/** Which lookups point at another record in the same batch (deferred or same GUID). */
function dependencyOrder(records) {
  const bySource = new Map(records.map((record) => [record.id.toLowerCase(), record]))
  const edges = new Map()
  for (const record of records) {
    const needs = new Set()
    for (const lookup of record.lookups) {
      if (lookup.how !== 'same-guid' && lookup.how !== 'deferred') continue
      const sourceId = String(lookup.sourceId).toLowerCase()
      if (bySource.has(sourceId)) needs.add(sourceId)
    }
    edges.set(record.id.toLowerCase(), needs)
  }
  const ordered = []
  const temporary = new Set()
  const permanent = new Set()
  const visit = (id) => {
    if (permanent.has(id)) return
    if (temporary.has(id)) return // cycle: broken by deferring the lookup, handled later
    temporary.add(id)
    for (const dependency of edges.get(id) ?? []) visit(dependency)
    temporary.delete(id)
    permanent.add(id)
    ordered.push(bySource.get(id))
  }
  for (const record of records) visit(record.id.toLowerCase())
  return ordered
}

function writeHeaders(options) {
  const headers = { Prefer: 'return=representation' }
  if (options.suppressDuplicateDetection) headers['MSCRM.SuppressDuplicateDetection'] = 'true'
  if (options.bypassPlugins) headers['MSCRM.BypassCustomPluginExecution'] = 'true'
  return headers
}

/**
 * Point a lookup at a record.
 *
 * Dataverse's Web API treats a lookup as a navigation property, not a column: a
 * bare GUID (`"contoso_bg": "<guid>"`) is rejected with 0x80048d19 "a 'PrimitiveValue'
 * node with non-null value was found ... a 'PrimitiveValue' node with null value
 * was expected". The value has to travel as `"contoso_bg@odata.bind": "/set(id)"`.
 *
 * The annotation is keyed by the navigation property name, which only usually
 * equals the attribute's logical name — see `readNavigationNames`.
 */
function bindLookup(body, lookup, set, id) {
  const attribute = lookup?.attribute
  const navigation = lookup?.navigation || attribute
  if (attribute) delete body[attribute]
  if (navigation && navigation !== attribute) delete body[navigation]
  if (!navigation) return false
  delete body[`${navigation}@odata.bind`]
  if (!set) return false
  body[`${navigation}@odata.bind`] = `/${set}(${id})`
  return true
}

function buildBody(record, info, options) {
  const body = { ...record.values }
  // The primary key only travels through the keepGuid decision: a source GUID
  // left in `values` would make the target reject the create (or worse, collide
  // with a record copied earlier).
  delete body[info.idField]
  if (options.keepGuid) body[info.idField] = record.id
  if (options.preserveCreatedOn && record.createdon) body.overriddencreatedon = record.createdon
  if (options.includeState === false) {
    delete body.statecode
    delete body.statuscode
  }
  // A null lookup stays a literal null (the API accepts that for a navigation
  // property); a resolved one becomes an @odata.bind annotation.
  for (const lookup of record.lookups ?? []) {
    const value = body[lookup.attribute]
    if ((lookup.how === 'missing' || lookup.how === 'ambiguous') && options.onMissingLookup === 'null') {
      delete body[`${lookup.navigation ?? lookup.attribute}@odata.bind`]
      body[lookup.attribute] = null
    } else if (value !== null && value !== undefined) {
      bindLookup(body, lookup, lookup.targetSet, value)
    }
  }
  const owner = record.owner
  if (owner && options.ownerMode !== 'caller') {
    if (owner.how === 'mapped' || owner.how === 'keep') {
      bindLookup(body, { attribute: 'ownerid', navigation: 'ownerid' }, owner.set ?? 'systemusers', owner.targetId)
    }
  }
  return body
}

/**
 * Execute an approved plan.
 *
 * `hooks.onRecord` is called after each record settles so a caller can record
 * progress; the run file is the durable copy.
 */
export async function executeMigration(config, plan, options = {}, signal, hooks = {}) {
  const planOptions = { ...plan.options, ...options }
  // A plan whose child question was never answered must not run: writing only
  // the parent rows is the silent half-migration this change exists to stop.
  if (plan.children?.decision === 'pending') {
    throw new D365Error(t('sync.children.undecided'), {
      code: 'children-undecided',
      hint: t('sync.children.undecidedHint'),
    })
  }
  if (plan.relationships?.decision === 'pending') {
    throw new D365Error(t('sync.relationships.undecided'), {
      code: 'relationships-undecided',
      hint: t('sync.relationships.undecidedHint'),
    })
  }
  if (plan.children?.entities?.length) return executeMigrationTree(config, plan, options, signal, hooks)
  const targetEnv = envOf(config, plan.target.key, 'Target')
  const sourceEnv = envOf(config, plan.source.key, 'Source')
  if (normalizeOrgUrl(sourceEnv.url) !== normalizeOrgUrl(plan.source.url)) throw environmentChanged(plan.source.key)
  if (normalizeOrgUrl(targetEnv.url) !== normalizeOrgUrl(plan.target.url)) throw environmentChanged(plan.target.key)
  // `targetClient` lets a test drive the write path without an org behind it.
  const targetClient = hooks.targetClient ?? makeClient(targetEnv, config)
  const targetInfo = await readEntityInfo(targetClient, plan.target.entity, signal)

  // A plan written before navigation names were resolved would bind lookups by
  // their logical name — the exact failure 0x80048d19 this change fixes. Make
  // the user re-preview instead of repeating it silently.
  const staleFields = (plan.fields ?? []).filter((field) => field.lookup && !field.navigation)
  if (staleFields.length) {
    throw new D365Error(t('sync.stalePlan'), {
      code: 'stale-plan',
      hint: t('sync.stalePlanHint'),
    })
  }
  if (planOptions.onMissingLookup === 'fail') {
    const blocked = plan.records.filter((record) => record.blocked)
    if (blocked.length) {
      throw new D365Error(t('sync.missingLookups', { count: blocked.length }), {
        code: 'missing-lookup',
        hint: t('sync.missingLookupsHint'),
      })
    }
    // An association whose target record does not exist cannot be created, and
    // under `fail` the run must stop before writing anything rather than write
    // the records and then discover the links are impossible.
    const unresolvedAssociations = (plan.relationships?.entities ?? [])
      .flatMap((entry) => entry.associations.filter((item) => !item.targetId))
    if (unresolvedAssociations.length) {
      throw new D365Error(t('sync.relationships.missing', { count: unresolvedAssociations.length }), {
        code: 'relationship-target-missing',
        hint: t('sync.relationships.missingHint'),
      })
    }
  }

  const runId = `run-${plan.id}-${randomUUID().slice(0, 6)}`
  const runFile = join(runsDir(config), `${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)
  await mkdir(runsDir(config), { recursive: true })

  let writable = plan.records.filter((record) => {
    if (record.action === 'conflict' && planOptions.conflict !== 'overwrite') return false
    if (record.blocked && planOptions.onMissingLookup === 'report') return false
    return true
  })
  // A deferred reference points at another plan row. If that row will neither be
  // written in this run nor already exist in the target (a conflict record is
  // already there), the reference can never be backfilled. With `report` the
  // dependent row is skipped too; with `fail` the run aborts before writing
  // anything; `null` leaves the lookup empty on purpose.
  const planById = new Map(plan.records.map((record) => [record.id.toLowerCase(), record]))
  if (planOptions.onMissingLookup !== 'null') {
    const writableIds = new Set(writable.map((record) => record.id.toLowerCase()))
    let lostReferences = 0
    let pruned = true
    while (pruned) {
      pruned = false
      writable = writable.filter((record) => {
        const lost = record.lookups.some((lookup) => {
          if (lookup.how !== 'deferred') return false
          const target = planById.get(String(lookup.sourceId).toLowerCase())
          return !target || !(target.action === 'conflict' || writableIds.has(target.id.toLowerCase()))
        })
        if (!lost) return true
        writableIds.delete(record.id.toLowerCase())
        lostReferences += 1
        pruned = true
        return false
      })
    }
    if (lostReferences && planOptions.onMissingLookup === 'fail') {
      throw new D365Error(t('sync.lostReferences', { count: lostReferences }), {
        code: 'missing-lookup',
        hint: t('sync.lostReferencesHint'),
      })
    }
  }
  const skipped = plan.records.length - writable.length

  // Records inside the batch may reference one written later, so order by the
  // dependency graph; a cycle is broken by the second PATCH pass. Deferred
  // references count as edges just like same-GUID ones.
  const ordered = dependencyOrder(writable)
  const idMap = new Map()
  const createdIds = new Set()
  const orderedIds = new Set(ordered.map((record) => record.id.toLowerCase()))
  const hasBatchDependencies = ordered.some((record) => record.lookups.some((lookup) =>
    ['same-guid', 'deferred'].includes(lookup.how) && orderedIds.has(String(lookup.sourceId).toLowerCase())))

  const results = await mapLimit(ordered, hasBatchDependencies ? 1 : planOptions.concurrency ?? 4, async (record) => {
    const body = buildBody(record, targetInfo, planOptions)
    // A lookup whose target record does not exist yet is sent later, in a second
    // PATCH pass, once that record does.
    const deferred = []
    for (const lookup of record.lookups) {
      const sourceKey = String(lookup.sourceId).toLowerCase()
      if (lookup.how === 'deferred') {
        // A plan row that is a conflict already exists in the target, even when
        // this run keeps it as-is, so the reference can point at it right away.
        const exists = planById.get(sourceKey)?.action === 'conflict'
        const targetId = exists
          ? (lookup.targetId ?? lookup.sourceId)
          : planOptions.keepGuid
            ? (createdIds.has(sourceKey) ? (lookup.targetId ?? lookup.sourceId) : undefined)
            : idMap.get(sourceKey)
        if (targetId) {
          bindLookup(body, lookup, lookup.targetSet, targetId)
        } else {
          delete body[lookup.attribute]
          delete body[`${lookup.navigation ?? lookup.attribute}@odata.bind`]
          deferred.push(lookup.attribute)
        }
        continue
      }
      if (lookup.how !== 'same-guid' || planOptions.keepGuid) continue
      // Without GUIDs the batch member gets a new id; a same-GUID hit that is not
      // in the batch already points at the record the binding needs, which
      // buildBody has bound. Only the batch case needs a remap.
      if (!planById.has(sourceKey)) continue
      const mapped = idMap.get(sourceKey)
      if (mapped) {
        bindLookup(body, lookup, lookup.targetSet, mapped)
      } else {
        delete body[lookup.attribute]
        delete body[`${lookup.navigation ?? lookup.attribute}@odata.bind`]
        deferred.push(lookup.attribute)
      }
    }
    try {
      if (record.action === 'conflict') {
        await targetClient.sendJson(`${targetInfo.set}(${record.id})`, {
          method: 'PATCH',
          body,
          headers: { ...writeHeaders(planOptions), 'If-Match': '*' },
        }, signal)
        // The record was already there (that is why it is a conflict), so other
        // rows of this batch may bind to it right away.
        idMap.set(record.id.toLowerCase(), record.id)
        createdIds.add(record.id.toLowerCase())
        return { id: record.id, action: 'updated', deferred }
      }
      const created = await targetClient.sendJson(targetInfo.set, {
        method: 'POST',
        body,
        headers: writeHeaders(planOptions),
      }, signal)
      const newId = created?.[targetInfo.idField] ?? record.id
      idMap.set(record.id.toLowerCase(), String(newId))
      createdIds.add(record.id.toLowerCase())
      return { id: record.id, targetId: String(newId), action: 'created', deferred, values: body }
    } catch (error) {
      return { id: record.id, action: 'failed', error: String(error?.message ?? error), code: error?.code, status: error?.status }
    }
  })

  // Second pass: lookups that pointed at records created later in this run.
  const deferredRecords = ordered
    .map((record, index) => ({ record, result: results[index] }))
    .filter((entry) => entry.result?.action !== 'failed' && entry.result?.deferred?.length)
  for (const entry of deferredRecords) {
    const body = {}
    const unresolved = []
    for (const attribute of entry.result.deferred) {
      const lookup = entry.record.lookups.find((item) => item.attribute === attribute)
      if (!lookup) continue
      const sourceKey = String(lookup.sourceId).toLowerCase()
      const targetId = lookup.how === 'same-guid'
        ? idMap.get(sourceKey)
        : planById.get(sourceKey)?.action === 'conflict'
          ? (lookup.targetId ?? lookup.sourceId)
          : planOptions.keepGuid
            ? (createdIds.has(sourceKey) ? (lookup.targetId ?? lookup.sourceId) : undefined)
            : idMap.get(sourceKey)
      if (targetId) {
        bindLookup(body, lookup, lookup.targetSet, targetId)
      } else if (planOptions.onMissingLookup === 'null') {
        delete body[`${lookup.navigation ?? lookup.attribute}@odata.bind`]
        body[lookup.attribute] = null
      } else {
        unresolved.push(lookup)
      }
    }
    // Writing a record with only half of its references bound would look right
    // and be wrong. Under `report`/`fail` the row is counted as failed instead;
    // under `null` the unresolved ones stay empty and the rest are patched.
    if (unresolved.length && planOptions.onMissingLookup !== 'null') {
      entry.result.action = 'failed'
      entry.result.error = `References could not be backfilled (${unresolved.map((lookup) => lookup.attribute).join(', ')}): referenced records were not written in this run`
      continue
    }
    if (!Object.keys(body).length) continue
    try {
      await targetClient.sendJson(`${targetInfo.set}(${entry.result.targetId ?? entry.record.id})`, {
        method: 'PATCH',
        body,
        headers: { ...writeHeaders(planOptions), 'If-Match': '*' },
      }, signal)
    } catch (error) {
      // A failed back-reference write must not be swallowed: the record exists
      // but points at nothing, which is exactly the state the caller asked to
      // avoid. Count it as a failed row instead.
      entry.result.action = 'failed'
      entry.result.error = `Reference backfill failed: ${String(error?.message ?? error)}`
      entry.result.code = error?.code
      entry.result.status = error?.status
    }
  }

  // Links are created last: a record that failed to write must not get an
  // association, and a failed `$ref` cannot un-write the record.
  const relationshipRun = await associateRelationships(targetClient, targetEnv, plan, idMap, planOptions, signal)

  const created = results.filter((item) => item.action === 'created')
  const updated = results.filter((item) => item.action === 'updated')
  const failed = results.filter((item) => item.action === 'failed')
  const run = {
    kind: 'data-sync-run',
    runId,
    planId: plan.id,
    at: new Date().toISOString(),
    source: plan.source,
    target: plan.target,
    options: planOptions,
    counts: {
      planned: plan.records.length,
      written: created.length + updated.length,
      skipped,
      failed: failed.length,
      associations: relationshipRun.counts,
    },
    created: created.map((item) => ({ sourceId: item.id, targetId: item.targetId })),
    updated: updated.map((item) => item.id),
    failures: failed,
    relationships: relationshipRun,
    skippedRecords: plan.records
      .filter((record) => !writable.includes(record))
      .map((record) => ({
        id: record.id,
        reason: record.action === 'conflict'
          ? 'Target already has the same GUID; skipped under conflict=report'
          : record.blocked
            ? 'Reference is missing; skipped under onMissingLookup=report'
            : 'Referenced record was not written in this run; skipped under onMissingLookup=report',
      })),
  }
  await writeFile(runFile, `${JSON.stringify(run, null, 2)}\n`, 'utf8')
  hooks.onRecord?.(run)
  run.file = runFile
  return run
}

/**
 * A child record whose parent was written earlier in this run now points at a
 * real target row. Turn those deferred references into direct bindings before
 * the child plan executes; otherwise the second PATCH pass has nothing to bind.
 */
async function refreshDeferred(plan, idMap, targetClient, targetCache, options, signal) {
  const pending = new Map()
  for (const record of plan.records) {
    for (const lookup of record.lookups) {
      if (lookup.how !== 'deferred') continue
      const key = String(lookup.sourceId).toLowerCase()
      const mapped = idMap.get(key)
      if (mapped) {
        lookup.how = 'same-guid'
        lookup.targetId = mapped
        record.values[lookup.attribute] = mapped
        continue
      }
      if (!options.keepGuid || !lookup.targetLogical) continue
      if (!pending.has(lookup.targetLogical)) pending.set(lookup.targetLogical, new Set())
      pending.get(lookup.targetLogical).add(String(lookup.sourceId))
    }
  }
  const present = new Map()
  for (const [logical, ids] of pending) {
    const info = await entityInfoFor(targetClient, logical, targetCache, signal).catch(() => null)
    if (!info) continue
    present.set(logical, await existingIds(targetClient, info, [...ids], signal))
  }
  for (const record of plan.records) {
    for (const lookup of record.lookups) {
      if (lookup.how !== 'deferred' || !lookup.targetLogical) continue
      if (present.get(lookup.targetLogical)?.has(String(lookup.sourceId).toLowerCase())) {
        lookup.how = 'same-guid'
        lookup.targetId = String(lookup.sourceId)
        record.values[lookup.attribute] = lookup.targetId
      }
    }
    record.blocked = record.lookups.some((lookup) => lookup.how === 'missing' || lookup.how === 'ambiguous')
  }
}

/**
 * Run a parent/child plan: the root first, then every child table in
 * parent-before-child order, reusing the source ids written so far so a child
 * can bind its parent even when the target assigns new ids.
 */
async function executeMigrationTree(config, plan, options, signal, hooks) {
  const targetEnv = envOf(config, plan.target.key, 'Target')
  const targetClient = hooks.targetClient ?? makeClient(targetEnv, config)
  const targetCache = { entities: new Map() }
  const executed = []
  const idMap = new Map()
  const absorb = (run) => {
    for (const item of run.created ?? []) idMap.set(String(item.sourceId).toLowerCase(), String(item.targetId))
    for (const id of run.updated ?? []) idMap.set(String(id).toLowerCase(), String(id))
  }

  // The root run must not create links on its own: the child records do not
  // exist yet, and links that point at them would fail. They are created once,
  // after every table of the tree has been written.
  const rootPlan = {
    ...plan,
    children: { ...plan.children, entities: [] },
    relationships: { ...(plan.relationships ?? {}), entities: [] },
  }
  const rootRun = await executeMigration(config, rootPlan, options, signal, hooks)
  absorb(rootRun)
  executed.push({ entity: plan.target.entity, run: rootRun })

  for (const entity of plan.children.entities) {
    const sub = {
      ...rootPlan,
      target: { ...plan.target, entity: entity.entity, set: entity.set },
      fields: entity.fields,
      records: entity.records,
      idField: entity.idField,
    }
    await refreshDeferred(sub, idMap, targetClient, targetCache, plan.options, signal)
    const run = await executeMigration(config, sub, options, signal, hooks)
    absorb(run)
    executed.push({ entity: entity.entity, run })
  }

  const relationships = await associateRelationships(targetClient, targetEnv, plan, idMap, plan.options, signal)

  const counts = executed.reduce((sum, item) => ({
    planned: sum.planned + (item.run.counts?.planned ?? 0),
    written: sum.written + (item.run.counts?.written ?? 0),
    skipped: sum.skipped + (item.run.counts?.skipped ?? 0),
    failed: sum.failed + (item.run.counts?.failed ?? 0),
  }), { planned: 0, written: 0, skipped: 0, failed: 0 })

  return {
    ...rootRun,
    counts: { ...counts, associations: relationships.counts },
    relationships,
    created: executed.flatMap((item) => (item.run.created ?? []).map((created) => ({ ...created, entity: item.entity }))),
    updated: executed.flatMap((item) => (item.run.updated ?? []).map((id) => ({ id, entity: item.entity }))),
    failures: executed.flatMap((item) => (item.run.failures ?? []).map((failure) => ({ ...failure, entity: item.entity }))),
    skippedRecords: executed.flatMap((item) => (item.run.skippedRecords ?? []).map((record) => ({ ...record, entity: item.entity }))),
    entities: executed.map((item) => ({
      entity: item.entity,
      planned: item.run.counts?.planned ?? 0,
      written: item.run.counts?.written ?? 0,
      failed: item.run.counts?.failed ?? 0,
    })),
  }
}

/** Write the plan itself as an artifact, so the full record list survives. */
export async function writePlanArtifact(config, plan) {
  return writeArtifact(config, `data-sync-${plan.source.key}-${plan.target.key}`, plan)
}

/* ------------------------------------------------------------------------ *
 * Update mode: change fields on many existing records in one environment.
 *
 * The 377-row case is the reason this exists. `d365_data_write` is
 * deliberately one record at a time, and 377 confirmation cards is not a
 * workflow. This reuses the migration plan/confirm/run shape but never
 * creates records: every id must already exist, and a missing one is
 * reported instead of turned into an upsert.
 * ------------------------------------------------------------------------ */

const MAX_UPDATE_RECORDS = 1000

/**
 * Build a bulk-update plan for one environment.
 *
 * Only scalar columns are accepted in v1: a lookup value in a PATCH needs the
 * same navigation-property resolution the migration engine does, and doing it
 * half-way would produce writes that look right in the plan and fail on the
 * wire. Lookups point at `d365_data_write` for now.
 */
export async function buildUpdatePlan(config, args = {}, signal) {
  const envKey = String(args.environment ?? '').trim()
  if (!envKey) {
    throw new D365Error(t('update.environmentRequired'), {
      code: 'missing-environment',
      hint: t('update.environmentRequiredHint'),
    })
  }
  const target = config.environments[envKey]
  if (!target) {
    throw new D365Error(t('update.environmentMissing', { environment: envKey }), {
      code: 'unknown-environment',
      hint: t('sync.available', { available: Object.keys(config.environments).join(', ') }),
    })
  }
  const entity = String(args.entity ?? '').trim()
  if (!entity) throw new D365Error(t('update.entityRequired'), { code: 'missing-entity' })

  const ids = [...new Set((args.ids ?? []).map((id) => String(id).trim()).filter(Boolean))]
  if (!ids.length) {
    throw new D365Error(t('update.idsRequired'), {
      code: 'ids-required',
      hint: t('update.idsRequiredHint'),
    })
  }
  if (ids.length > MAX_UPDATE_RECORDS) {
    throw new D365Error(t('update.tooMany', { max: MAX_UPDATE_RECORDS, count: ids.length }), {
      code: 'too-many-records',
      hint: t('update.tooManyHint'),
    })
  }
  const badId = ids.find((id) => !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id))
  if (badId) throw new D365Error(t('update.invalidGuid', { id: badId }), { code: 'bad-id' })

  const rawValues = args.values && typeof args.values === 'object' ? args.values : {}
  const columns = Object.keys(rawValues)
  if (!columns.length) throw new D365Error(t('update.valuesRequired'), { code: 'missing-values' })

  const client = makeClient(target, config)
  const info = await readEntityInfo(client, entity, signal)
  const attributes = await readAttributes(client, info.logical, signal)
  const byName = new Map(attributes.map((attribute) => [attribute.name.toLowerCase(), attribute]))

  const fields = []
  const normalized = {}
  for (const column of columns) {
    const attribute = byName.get(column.toLowerCase())
    if (!attribute) {
      throw new D365Error(t('update.fieldMissing', { entity: info.logical, field: column }), {
        code: 'unknown-attribute',
        hint: t('update.fieldMissingHint'),
      })
    }
    if (!attribute.updatable) {
      throw new D365Error(t('update.fieldReadonly', { field: column }), { code: 'readonly-attribute', hint: t('update.fieldReadonlyHint') })
    }
    if (attribute.lookup) {
      throw new D365Error(t('update.lookupUnsupported', { field: column }), {
        code: 'lookup-unsupported',
        hint: t('update.lookupUnsupportedHint'),
      })
    }
    fields.push({ name: attribute.name, type: attribute.type })
    // Key the write by the canonical logical name. Dataverse is not
    // case-sensitive, but the plan's own preview and run record look values up
    // by `fields[].name`, so a payload spelled differently would print
    // `undefined` and send a key the plan never showed.
    normalized[attribute.name] = rawValues[column]
  }
  const values = normalized

  // Read what the records look like now: the plan must show before → after,
  // not just the value the caller wants to write.
  const names = await readNames(client, info, info.nameField, ids, signal).catch(() => new Map())
  const existing = new Set()
  const before = []
  for (const group of chunk(ids, 20)) {
    const filter = group.map((id) => `${info.idField} eq ${id}`).join(' or ')
    const page = await client.getPaged(info.set, {
      $select: [info.idField, info.nameField, ...fields.map((field) => field.name)].filter(Boolean).join(','),
      $filter: `(${filter})`,
    }, group.length + 1, signal)
    for (const row of page.records ?? []) {
      const id = String(row[info.idField]).toLowerCase()
      existing.add(id)
      before.push({
        id,
        name: row[info.nameField ?? ''] ?? names.get(id) ?? null,
        current: Object.fromEntries(fields.map((field) => [field.name, row[field.name] ?? null])),
      })
    }
  }

  const missing = ids.filter((id) => !existing.has(id.toLowerCase()))
  const plan = {
    kind: 'data-update',
    capability: 'data.write',
    environment: envKey,
    url: target.url,
    entity: info.logical,
    set: info.set,
    idField: info.idField,
    fields,
    values,
    ids,
    before,
    missing,
    options: {
      bypassPlugins: args.bypassPlugins !== false,
      suppressDuplicateDetection: args.suppressDuplicateDetection !== false,
      concurrency: Number.isFinite(args.concurrency) ? Math.max(1, Math.min(8, Number(args.concurrency))) : 4,
    },
    counts: { planned: ids.length, existing: existing.size, missing: missing.length },
    rationale: args.rationale,
    createdAt: new Date().toISOString(),
    status: 'pending',
  }
  plan.id = `${Date.now().toString(36)}-${randomUUID().slice(0, 5)}`
  return plan
}

/** Apply a bulk-update plan, one PATCH per record, bounded concurrency. */
export async function executeUpdate(config, plan, options = {}, signal, hooks = {}) {
  const target = config.environments[plan.environment]
  if (!target) throw new D365Error(t('update.environmentMissing', { environment: plan.environment }), { code: 'unknown-environment' })
  if (normalizeOrgUrl(target.url) !== normalizeOrgUrl(plan.url)) throw environmentChanged(plan.environment)
  const client = hooks.targetClient ?? makeClient(target, config)
  const planOptions = { ...plan.options, ...options }
  const runId = `run-${plan.id}-${randomUUID().slice(0, 6)}`
  const runFile = join(runsDir(config), `${new Date().toISOString().replace(/[:.]/g, '-')}-${runId}.json`)

  const applicable = plan.before.map((row) => row.id)
  const results = await mapLimit(applicable, planOptions.concurrency ?? 4, async (id) => {
    const body = { ...plan.values }
    try {
      await client.sendJson(`${plan.set}(${id})`, {
        method: 'PATCH',
        body,
        headers: { ...writeHeaders(planOptions), 'If-Match': '*' },
      }, signal)
      return { id, ok: true }
    } catch (error) {
      return { id, ok: false, error: String(error?.message ?? error) }
    }
  })

  const updated = results.filter((item) => item.ok)
  const failed = results.filter((item) => !item.ok)
  const run = {
    kind: 'data-update-run',
    runId,
    planId: plan.id,
    at: new Date().toISOString(),
    environment: plan.environment,
    entity: plan.entity,
    values: plan.values,
    options: planOptions,
    counts: { planned: plan.ids.length, applied: applicable.length, updated: updated.length, failed: failed.length, missing: plan.missing.length },
    updated: updated.map((item) => item.id),
    failures: failed,
    missing: plan.missing,
  }
  // The very first bulk update would otherwise PATCH every record and then fail
  // to write its own run file, leaving the plan marked failed with no record.
  await mkdir(runsDir(config), { recursive: true })
  await writeFile(runFile, `${JSON.stringify(run, null, 2)}\n`, 'utf8')
  hooks.onRecord?.(run)
  run.file = runFile
  return run
}
