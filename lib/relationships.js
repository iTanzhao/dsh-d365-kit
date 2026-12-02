/**
 * Many-to-many associations.
 *
 * A many-to-many link is not a column on either record: it lives behind the
 * relationship's navigation property, and the Web API changes it with `$ref`
 * calls. This module reads the relationship metadata, walks the links a record
 * already has, resolves them against the target environment by GUID or exact
 * name, and performs the associate calls.
 *
 * Only real many-to-many relationships belong here. A many-to-one lookup is a
 * column and is written with `@odata.bind`; mixing the two would let a caller
 * create an association they did not ask for.
 */
import { D365Error } from './errors.js'
import { t } from './i18n.js'

/** Stop scanning parents after this many; the plan says it was truncated. */
export const RELATIONSHIP_SCAN_LIMIT = 100

/** OData string literal escaping for a single quote. */
function quoted(value) {
  return String(value ?? '').replace(/'/g, "''")
}

function lower(value) {
  return String(value ?? '').toLowerCase()
}

/**
 * Every many-to-many relationship that touches `logical`.
 *
 * This is a metadata read: it needs `metadata.read`, and it is what turns a
 * schema name such as `contoso_account_contact` into the navigation property a
 * `$ref` call has to use.
 */
export async function readManyToMany(client, logical, signal) {
  const { records = [] } = await client.getPaged(
    `EntityDefinitions(LogicalName='${quoted(logical)}')/ManyToManyRelationships`,
    {
      $select: 'SchemaName,Entity1LogicalName,Entity2LogicalName,Entity1NavigationPropertyName,Entity2NavigationPropertyName,IntersectEntityName',
    },
    500,
    signal,
  )
  return records
}

/** The navigation property on `logical` that points at the other side. */
export function sideFor(relationship, logical) {
  const key = lower(logical)
  if (lower(relationship.Entity1LogicalName) === key) {
    return {
      navigation: relationship.Entity1NavigationPropertyName,
      targetLogical: relationship.Entity2LogicalName,
      targetNavigation: relationship.Entity2NavigationPropertyName,
    }
  }
  if (lower(relationship.Entity2LogicalName) === key) {
    return {
      navigation: relationship.Entity2NavigationPropertyName,
      targetLogical: relationship.Entity1LogicalName,
      targetNavigation: relationship.Entity1NavigationPropertyName,
    }
  }
  return undefined
}

/**
 * Resolve a user-supplied relationship name (schema name or navigation
 * property) into the navigation property on the source record.
 *
 * A name that does not resolve is an error, never a guess: `POST …/$ref` with
 * an invented navigation property fails at write time, after the record itself
 * has already been written.
 */
export function resolveRelationship(relationships, logical, name) {
  const wanted = lower(name).trim()
  if (!wanted) {
    throw new D365Error(t('relationships.nameRequired'), {
      code: 'relationship-required',
      hint: t('relationships.nameRequiredHint'),
    })
  }
  for (const relationship of relationships) {
    const side = sideFor(relationship, logical)
    if (!side) continue
    if (lower(relationship.SchemaName) === wanted || lower(side.navigation) === wanted) {
      return {
        schemaName: relationship.SchemaName,
        navigation: side.navigation,
        targetLogical: side.targetLogical,
      }
    }
  }
  throw new D365Error(t('relationships.notFound', { relationship: name, entity: logical }), {
    code: 'relationship-not-found',
    hint: t('relationships.notFoundHint', { entity: logical }),
  })
}

/**
 * Read the links held by `ids`, one navigation read per record.
 *
 * The intersect table is not exposed as an entity set, so there is no single
 * query for "all links of these 40 records"; the reads are bounded by
 * `RELATIONSHIP_SCAN_LIMIT` and the caller reports when that bound was hit.
 */
export async function collectAssociations(sourceClient, sourceSet, sourceIdField, side, targetInfo, ids, limit, signal) {
  const associations = []
  const scanned = ids.slice(0, RELATIONSHIP_SCAN_LIMIT)
  for (const id of scanned) {
    const select = [targetInfo.idField, targetInfo.nameField].filter(Boolean).join(',')
    const { records = [] } = await sourceClient.getPaged(
      `${sourceSet}(${id})/${side.navigation}`,
      { $select: select, __noTop: true },
      Math.max(1, limit - associations.length),
      signal,
    )
    for (const row of records) {
      const targetSourceId = row?.[targetInfo.idField]
      if (!targetSourceId) continue
      associations.push({
        sourceId: String(id),
        targetSourceId: String(targetSourceId),
        targetName: targetInfo.nameField ? row?.[targetInfo.nameField] ?? null : null,
      })
      if (associations.length >= limit) break
    }
    if (associations.length >= limit) break
  }
  return { associations, scanned: scanned.length, truncated: ids.length > scanned.length || associations.length >= limit }
}

/** The set of target GUIDs that already exist, batched to keep URLs sane. */
async function existingIds(client, set, idField, ids, signal) {
  const present = new Set()
  const wanted = [...new Set(ids.map((id) => lower(id)))]
  for (let index = 0; index < wanted.length; index += 20) {
    const group = wanted.slice(index, index + 20)
    const filter = group.map((id) => `${idField} eq ${id}`).join(' or ')
    const { records = [] } = await client.getPaged(set, {
      $select: idField,
      $filter: filter,
      __noTop: true,
    }, group.length, signal)
    for (const row of records) present.add(lower(row?.[idField]))
  }
  return present
}

async function findByExactName(client, set, idField, nameField, name, signal) {
  if (!nameField || !name) return undefined
  const { records = [] } = await client.getPaged(set, {
    $select: `${idField},${nameField}`,
    $filter: `${nameField} eq '${quoted(name)}'`,
    __noTop: true,
  }, 2, signal)
  if (records.length !== 1) return undefined
  return records[0]?.[idField]
}

/**
 * Map every linked record to a target row: same GUID first, exact unique name
 * second. Anything unresolved stays in the plan instead of being dropped.
 */
export async function resolveAssociations(targetClient, targetSet, targetInfo, associations, signal) {
  const byGuid = await existingIds(targetClient, targetSet, targetInfo.idField, associations.map((item) => item.targetSourceId), signal)
  const resolved = []
  for (const association of associations) {
    if (byGuid.has(lower(association.targetSourceId))) {
      resolved.push({ ...association, targetId: association.targetSourceId, how: 'same-guid' })
      continue
    }
    const byName = await findByExactName(targetClient, targetSet, targetInfo.idField, targetInfo.nameField, association.targetName, signal)
    resolved.push(byName
      ? { ...association, targetId: String(byName), how: 'by-name' }
      : { ...association, targetId: null, how: 'missing' })
  }
  return resolved
}

/** Absolute URL of a record, as `$ref` expects. */
function recordUrl(envUrl, set, id) {
  return `${String(envUrl).replace(/\/+$/, '')}/api/data/v9.2/${set}(${id})`
}

/**
 * Associate one pair. `@odata.id` travels as an absolute URL because that is
 * what the Web API resolves when the two records live under different sets.
 */
export async function associate(client, envUrl, sourceSet, sourceId, navigation, targetSet, targetId, signal) {
  return client.postJson(`${sourceSet}(${sourceId})/${navigation}/$ref`, {
    '@odata.id': recordUrl(envUrl, targetSet, targetId),
  }, signal, 'data.write')
}

/** Remove one pair. `$id` names the record on the other side of the link. */
export async function disassociate(client, envUrl, sourceSet, sourceId, navigation, targetSet, targetId, signal) {
  const reference = recordUrl(envUrl, targetSet, targetId)
  return client.sendJson(
    `${sourceSet}(${sourceId})/${navigation}/$ref?$id=${encodeURIComponent(reference)}`,
    { method: 'DELETE' },
    signal,
  )
}

/** A link that already exists is a skip, not a failed run. */
export function isAlreadyAssociated(error) {
  if (error?.status !== 400) return false
  const text = String(error?.message ?? '') + ' ' + String(error?.body ?? '')
  return /already exists|duplicate|already associated|\u5df2\u5b58\u5728/i.test(text)
}

/** Removing a link that is not there is a skip, not a failed run. */
export function isMissingAssociation(error) {
  return error?.status === 404
}

export function relationshipLabel(entry) {
  return `${entry.sourceEntity}.${entry.navigation} → ${entry.targetEntity}`
}
