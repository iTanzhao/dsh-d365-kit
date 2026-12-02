/**
 * Write business records — create one row, or patch fields on one row.
 *
 * Deliberately narrow: no delete, no bulk update, no upsert by filter. Every
 * call is confirmed in the conversation first, because business data is not
 * something a plan file can stage ahead of time the way metadata can.
 */
import { randomUUID } from 'node:crypto'
import { loadConfig } from './config.js'
import { D365Error } from './errors.js'
import { allows, readPolicy } from './write-policy.js'
import { makeClient, pickEnvironments, writeArtifact } from './runtime.js'
import { resolveEntitySet, recordKey } from './tool-data.js'
import { t } from './i18n.js'
import { askSurfaceOf, askUser } from './confirm.js'
import {
  associate,
  disassociate,
  isAlreadyAssociated,
  isMissingAssociation,
  readManyToMany,
  resolveRelationship,
} from './relationships.js'
import {
  claimBatchPlan,
  readBatchPlan,
  releaseBatchPlan,
  saveBatchPlan,
  setBatchPlanStatus,
} from './batch-store.js'

const APPROVE = () => t('dataWrite.approve')
const CANCEL = () => t('dataWrite.cancel')
const CONFIRM_ID = 'd365-data-write-confirm'
const BATCH_CONFIRM_ID = 'd365-data-batch-confirm'

/** One approval covers this many rows; a bigger job must be split. */
export const MAX_BATCH = 1000
/** Past this size the platform's import is the better tool. */
export const MAX_BULK_IMPORT = 10_000

const ACTIONS = ['create', 'update', 'plan-batch', 'execute']

const definition = {
  name: 'd365_data_write',
  description: 'Create or update business records (never delete), optionally adding or removing many-to-many associations. Writes one record immediately, or plans a batch of up to 1000 records and executes it with one confirmation; above 10000 rows use Dataverse import instead. Requires data.write permission and always asks for confirmation; resolving a relationship name also needs metadata.read.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description: 'create/update writes one record now; plan-batch stages up to 1000 records; execute runs a staged batch after confirmation.',
      },
      entity: {
        type: 'string',
        description: 'Entity logical name or collection name, such as contoso_systemconfiguration. Required for create, update and plan-batch.',
      },
      id: {
        type: 'string',
        description: 'Required for update: primary-key GUID or an alternate-key literal such as contoso_code=\'001\'.',
      },
      values: {
        type: 'object',
        additionalProperties: true,
        description: 'Fields and values for one record (create/update); null clears a value. Lookups use field@odata.bind.',
      },
      records: {
        type: 'array',
        description: 'plan-batch only: up to 1000 records. Each entry has optional id (update when present, create when absent), values and optional relationships. More than 1000 must be split; above 10000 use Dataverse import.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['values'],
          properties: {
            id: {
              type: 'string',
              description: 'Primary-key GUID of an existing record to update; omit to create.',
            },
            values: {
              type: 'object',
              additionalProperties: true,
              description: 'Fields and values for this record; lookups use field@odata.bind.',
            },
            relationships: {
              type: 'array',
              description: 'Many-to-many associations applied after this record is written.',
              items: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
      onError: {
        type: 'string',
        enum: ['abort', 'continue'],
        description: 'plan-batch/execute: abort stops at the first failure (default); continue records the failure and keeps going.',
      },
      planId: {
        type: 'string',
        description: 'execute only: the batch plan id returned by plan-batch.',
      },
      rationale: {
        type: 'string',
        description: 'Why the batch is written; stored in the plan and the ledger.',
      },
      relationships: {
        type: 'array',
        description: 'Many-to-many associations to add or remove after the record itself is written. Only real N:N relationships belong here; N:1 lookups belong in values. Each entry is confirmed and reported individually.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['relationship', 'action', 'targetEntity', 'targetId'],
          properties: {
            relationship: {
              type: 'string',
              description: 'Relationship schema name (for example contoso_account_contact) or the navigation property on this record. The schema name is resolved through metadata.',
            },
            action: {
              type: 'string',
              enum: ['associate', 'disassociate'],
              description: 'associate creates the link; disassociate removes it.',
            },
            targetEntity: {
              type: 'string',
              description: 'Logical name or collection name of the record on the other side, such as contact or contacts.',
            },
            targetId: {
              type: 'string',
              description: 'Primary-key GUID of the record on the other side.',
            },
          },
        },
      },
      environment: {
        type: 'string',
        description: 'Environment key; the configured default is used when omitted.',
      },
    },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: { text: { type: 'string', description: 'Human-readable summary.' } },
    },
    render(_args, value) {
      return [{ type: 'text', text: value.text }]
    },
  },
}

function clip(value, max = 120) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return 'null'
  return text.length > max ? `${text.slice(0, max)}… (${t('dataWrite.characters', { count: text.length })})` : text
}

function describeValues(values) {
  const entries = Object.entries(values ?? {})
  if (!entries.length) return t('dataWrite.noFields')
  const lines = entries.slice(0, 20).map(([key, value]) => `  ${key} = ${clip(value)}`)
  if (entries.length > 20) lines.push(`  … ${t('dataWrite.moreFields', { count: entries.length - 20 })}`)
  return lines.join('\n')
}

function describeConfirmation(envKey, set, action, id, values) {
  const lines = [t('dataWrite.environment', { env: envKey }), t('dataWrite.target', { set }), t('dataWrite.operation', { operation: action === 'create' ? t('dataWrite.createOne') : t('dataWrite.updateOne', { id }) })]
  lines.push(t('dataWrite.fields'))
  lines.push(describeValues(values))
  lines.push(t('dataWrite.immediateNote'))
  return lines.join('\n')
}

function checkValues(values) {
  const entries = Object.entries(values ?? {})
  if (!entries.length) throw new D365Error(t('dataWrite.valuesRequired'), { hint: t('dataWrite.valuesHint') })
  for (const [key] of entries) {
    if (key.startsWith('@')) {
      throw new D365Error(t('dataWrite.annotation', { key }), { code: 'invalid-field' })
    }
  }
  return entries.length
}

const MAX_RELATIONSHIPS = 50
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

/** Validate the association requests before anything is written. */
function checkRelationships(entries) {
  if (entries === undefined) return []
  if (!Array.isArray(entries)) {
    throw new D365Error(t('dataWrite.relationshipList'), { code: 'invalid-relationship' })
  }
  if (entries.length > MAX_RELATIONSHIPS) {
    throw new D365Error(t('dataWrite.relationshipTooMany', { max: MAX_RELATIONSHIPS, count: entries.length }), {
      code: 'relationship-limit',
    })
  }
  return entries.map((entry) => {
    const relationship = String(entry?.relationship ?? '').trim()
    const action = String(entry?.action ?? '').trim()
    const targetEntity = String(entry?.targetEntity ?? '').trim()
    const targetId = String(entry?.targetId ?? '').trim()
    if (!relationship || !targetEntity) {
      throw new D365Error(t('dataWrite.relationshipMissing'), { code: 'invalid-relationship' })
    }
    if (action !== 'associate' && action !== 'disassociate') {
      throw new D365Error(t('dataWrite.relationshipAction', { action }), { code: 'invalid-relationship' })
    }
    if (!GUID.test(targetId)) {
      throw new D365Error(t('dataWrite.relationshipId', { id: targetId }), {
        code: 'bad-id',
        hint: t('dataWrite.relationshipIdHint'),
      })
    }
    return { relationship, action, targetEntity, targetId }
  })
}

function describeRelationships(entries) {
  if (!entries.length) return []
  const lines = [t('dataWrite.relationshipHeading')]
  for (const entry of entries) {
    lines.push(`  ${entry.action} ${entry.relationship} → ${entry.targetEntity}(${entry.targetId})`)
  }
  return lines
}

/**
 * Apply the association requests after the record exists.
 *
 * The record is already written at this point, so a failed `$ref` cannot be
 * rolled back here; it is reported with the record id instead of pretending the
 * whole call failed. Duplicate associate / missing disassociate are skips.
 */
async function applyRelationships(client, env, source, sourceId, entries, exec) {
  if (!entries.length) return []
  if (!sourceId) {
    throw new D365Error(t('dataWrite.relationshipNoId'), { code: 'relationship-no-id' })
  }
  const entityLogical = source.logical ?? source.set
  const relationships = await readManyToMany(client, entityLogical, exec.signal)
  const results = []
  for (const entry of entries) {
    const resolved = resolveRelationship(relationships, entityLogical, entry.relationship)
    const target = await resolveEntitySet(client, entry.targetEntity, exec.signal)
    try {
      if (entry.action === 'associate') {
        await associate(client, env.url, source.set, sourceId, resolved.navigation, target.set, entry.targetId, exec.signal)
        results.push({ ...entry, navigation: resolved.navigation, status: 'associated' })
      } else {
        await disassociate(client, env.url, source.set, sourceId, resolved.navigation, target.set, entry.targetId, exec.signal)
        results.push({ ...entry, navigation: resolved.navigation, status: 'disassociated' })
      }
    } catch (error) {
      if (isAlreadyAssociated(error) || isMissingAssociation(error)) {
        results.push({ ...entry, navigation: resolved.navigation, status: 'skipped', note: String(error?.message ?? error) })
      } else {
        results.push({ ...entry, navigation: resolved.navigation, status: 'failed', error: String(error?.message ?? error) })
      }
    }
  }
  return results
}

/**
 * Validate a batch before anything is staged.
 *
 * The size limits are part of the contract: one approval covers at most
 * {@link MAX_BATCH} rows, and a job past {@link MAX_BULK_IMPORT} should use the
 * platform's import rather than a thousand-row loop over the Web API.
 */
export function validateBatch(records) {
  if (!Array.isArray(records) || !records.length) {
    throw new D365Error(t('dataWrite.batchRecordsRequired'), {
      code: 'batch-empty',
      hint: t('dataWrite.batchRecordsRequiredHint'),
    })
  }
  if (records.length > MAX_BULK_IMPORT) {
    throw new D365Error(t('dataWrite.batchBulkImport', { count: records.length, max: MAX_BULK_IMPORT }), {
      code: 'batch-bulk-import',
      hint: t('dataWrite.batchBulkImportHint', { max: MAX_BATCH }),
    })
  }
  if (records.length > MAX_BATCH) {
    throw new D365Error(t('dataWrite.batchTooLarge', { count: records.length, max: MAX_BATCH }), {
      code: 'batch-too-large',
      hint: t('dataWrite.batchTooLargeHint', { max: MAX_BATCH }),
    })
  }
  return records.map((record, index) => {
    const values = record?.values
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
      throw new D365Error(t('dataWrite.batchRecordValues', { index: index + 1 }), {
        code: 'batch-record-invalid',
        hint: t('dataWrite.batchRecordValuesHint'),
      })
    }
    let relationships
    try {
      checkValues(values)
      relationships = checkRelationships(record.relationships)
    } catch (error) {
      throw new D365Error(t('dataWrite.batchRecordInvalid', { index: index + 1, message: error.message }), {
        code: 'batch-record-invalid',
        hint: error.hint,
      })
    }
    if (!relationships) relationships = []
    const rawId = String(record?.id ?? '').trim()
    return {
      id: rawId ? recordKey(rawId) : undefined,
      action: rawId ? 'update' : 'create',
      values,
      relationships,
    }
  })
}

/** Which of these update ids exist; missing ones are skipped at execute. */
async function existingRecords(client, set, idField, ids, signal) {
  const present = new Set()
  const wanted = [...new Set(ids.map((id) => id.toLowerCase()))]
  for (let index = 0; index < wanted.length; index += 20) {
    const group = wanted.slice(index, index + 20)
    const filter = group.map((id) => `${idField} eq ${id}`).join(' or ')
    const { records = [] } = await client.getPaged(set, {
      $select: idField,
      $filter: filter,
      __noTop: true,
    }, group.length, signal)
    for (const row of records) present.add(String(row?.[idField] ?? '').toLowerCase())
  }
  return present
}

function batchCounts(records) {
  return records.reduce((counts, record) => {
    if (record.missing) counts.missing += 1
    else if (record.action === 'update') counts.update += 1
    else counts.create += 1
    counts.total += 1
    return counts
  }, { create: 0, update: 0, missing: 0, total: 0 })
}

function previewRecords(records, limit = 3) {
  const lines = []
  for (const record of records.slice(0, limit)) {
    const fields = Object.entries(record.values)
      .slice(0, 5)
      .map(([key, value]) => `${key}=${clip(value, 60)}`)
      .join(', ')
    const head = record.action === 'create' ? `+ ${t('dataWrite.createOne')}` : `~ ${record.id}`
    lines.push(`  ${head}: ${fields}${record.missing ? ` (${t('dataWrite.batchMissingTag')})` : ''}`)
  }
  if (records.length > limit) lines.push(`  … ${t('dataWrite.moreFields', { count: records.length - limit })}`)
  return lines.join('\n')
}

function renderBatchPlan(plan) {
  const counts = plan.counts
  const lines = [t('dataWrite.batchPlanHeading', { env: plan.envKey, set: plan.set })]
  lines.push(t('dataWrite.batchPlanCounts', {
    create: counts.create,
    update: counts.update,
    missing: counts.missing,
    total: counts.total,
  }))
  if (counts.missing) lines.push(t('dataWrite.batchPlanMissing', { count: counts.missing }))
  lines.push(t('dataWrite.batchPlanOnError', { mode: plan.onError }))
  lines.push('')
  lines.push(previewRecords(plan.records))
  lines.push('')
  lines.push(t('dataWrite.batchPlanInstruction', { id: plan.id }))
  lines.push(t('dataWrite.batchPlanNoWrite'))
  return lines.join('\n')
}

function renderBatchConfirmation(plan) {
  const counts = plan.counts
  const lines = [t('dataWrite.batchConfirmRoute', { env: plan.envKey, set: plan.set })]
  lines.push(t('dataWrite.batchPlanCounts', {
    create: counts.create,
    update: counts.update,
    missing: counts.missing,
    total: counts.total,
  }))
  lines.push(t('dataWrite.batchPlanOnError', { mode: plan.onError }))
  lines.push(previewRecords(plan.records))
  lines.push('')
  lines.push(t('dataWrite.batchConfirmWarning'))
  return lines.join('\n')
}

function createdIdOf(record, resolved) {
  const entry = Object.entries(record ?? {})
    .find(([key, value]) => typeof value === 'string' && (key === resolved.idField || /^\w*id$/i.test(key)))
  return entry?.[1]
}

async function planBatch(ctx, args, config, env, exec) {
  const entity = String(args.entity ?? '').trim()
  if (!entity) {
    throw new D365Error(t('dataWrite.batchEntityRequired'), {
      code: 'missing-entity',
      hint: t('dataWrite.batchEntityRequiredHint'),
    })
  }
  const records = validateBatch(args.records)
  const onError = args.onError === 'continue' ? 'continue' : 'abort'
  const client = makeClient(env, config)
  const resolved = await resolveEntitySet(client, entity, exec?.signal)
  const policy = await readPolicy(config.configFile)
  const updates = records.filter((record) => record.action === 'update')
  if (updates.length && !allows(policy, env.key, 'data.read')) {
    throw new D365Error(t('dataWrite.batchReadForbidden', { env: env.key }), {
      code: 'data-read-forbidden',
      permission: { environment: env.key, capability: 'data.read' },
      hint: t('dataWrite.batchReadForbiddenHint', { env: env.key }),
    })
  }
  const present = updates.length
    ? await existingRecords(client, resolved.set, resolved.idField, updates.map((record) => record.id), exec?.signal)
    : new Set()
  const staged = records.map((record) => ({
    ...record,
    missing: record.action === 'update' && !present.has(String(record.id).toLowerCase()),
  }))
  const plan = await saveBatchPlan(config, {
    kind: 'data-batch',
    envKey: env.key,
    envUrl: env.url,
    entity,
    set: resolved.set,
    idField: resolved.idField,
    records: staged,
    counts: batchCounts(staged),
    onError,
    rationale: args.rationale,
  })
  return { text: renderBatchPlan(plan) }
}

async function executeBatch(ctx, args, config, env, exec) {
  const id = String(args.planId ?? '').trim()
  if (!id) {
    throw new D365Error(t('dataWrite.batchPlanIdRequired'), { hint: t('dataWrite.batchPlanIdRequiredHint') })
  }
  const plan = await readBatchPlan(config, id)
  if (!plan || plan.kind !== 'data-batch') {
    throw new D365Error(t('dataWrite.batchNotFound', { id }), { code: 'batch-not-found' })
  }
  if ((plan.status ?? 'pending') !== 'pending') {
    throw new D365Error(t('dataWrite.batchNotPending', { id, status: plan.status }), {
      code: 'batch-not-pending',
      hint: t('dataWrite.batchNotPendingHint'),
    })
  }
  if (String(env.url).replace(/\/$/, '') !== String(plan.envUrl).replace(/\/$/, '')) {
    throw new D365Error(t('dataWrite.batchEnvironmentChanged'), {
      code: 'environment-changed',
      hint: t('dataWrite.batchEnvironmentChangedHint'),
    })
  }
  const policy = await readPolicy(config.configFile)
  if (!allows(policy, env.key, 'data.write')) {
    throw new D365Error(t('dataWrite.forbidden', { env: env.key }), {
      code: 'data-write-forbidden',
      permission: { environment: env.key, capability: 'data.write' },
      hint: t('dataWrite.forbiddenHint', { env: env.key }),
    })
  }
  const surface = askSurfaceOf(ctx)
  if (!surface) {
    throw new D365Error(t('dataWrite.noConfirmation'), {
      code: 'approval-required',
      hint: t('dataWrite.confirmRequired'),
    })
  }
  if (!exec?.agent) {
    throw new D365Error(t('dataWrite.interactiveRequired'), { hint: t('dataWrite.interactiveHint') })
  }
  const counts = plan.counts ?? batchCounts(plan.records)
  const answer = await askUser(ctx, {
    questions: [{
      id: BATCH_CONFIRM_ID,
      header: t('dataWrite.batchConfirmHeader', { env: env.key }),
      question: t('dataWrite.batchConfirmQuestion', { count: counts.total, set: plan.set }),
      detail: renderBatchConfirmation({ ...plan, counts }),
      options: [
        { label: APPROVE(), description: t('dataWrite.approveHint') },
        { label: CANCEL(), description: t('dataWrite.cancelHint') },
      ],
    }],
    agent: exec.agent,
    ...(exec.signal ? { signal: exec.signal } : {}),
    wait: { callId: exec.callId },
  })
  const chosen = answer?.answers?.find((item) => item.id === BATCH_CONFIRM_ID)?.selected?.[0]
  if (chosen !== APPROVE()) return { text: t('dataWrite.batchCanceled', { id, total: counts.total }) }

  const onError = args.onError === 'continue' || args.onError === 'abort' ? args.onError : plan.onError
  await claimBatchPlan(config, id)
  try {
    await setBatchPlanStatus(config, id, 'running')
    const client = makeClient(env, config)
    const resolved = { set: plan.set, idField: plan.idField, logical: plan.entity }
    const outcomes = []
    for (const [index, record] of plan.records.entries()) {
      if (record.missing) {
        outcomes.push({ index, id: record.id, action: 'update', status: 'missing' })
        continue
      }
      let sourceId = record.id
      try {
        if (record.action === 'create') {
          const created = await client.sendJson(resolved.set, {
            method: 'POST',
            body: record.values,
            headers: { Prefer: 'return=representation' },
          }, exec.signal)
          sourceId = createdIdOf(created, resolved)
        } else {
          await client.sendJson(`${resolved.set}(${record.id})`, {
            method: 'PATCH',
            body: record.values,
            headers: { 'If-Match': '*' },
          }, exec.signal)
        }
        const links = await applyRelationships(client, env, resolved, sourceId, record.relationships ?? [], exec)
        const failedLinks = links.filter((item) => item.status === 'failed')
        outcomes.push({
          index,
          id: sourceId ?? record.id,
          action: record.action,
          status: failedLinks.length ? 'partial' : 'written',
          ...(failedLinks.length ? { error: failedLinks.map((item) => `${item.relationship}: ${item.error}`).join('; ') } : {}),
        })
      } catch (error) {
        outcomes.push({
          index,
          id: sourceId ?? record.id,
          action: record.action,
          status: 'failed',
          error: String(error?.message ?? error),
        })
        if (onError === 'abort') break
      }
    }

    const resultCounts = outcomes.reduce((sum, item) => {
      sum[item.status] = (sum[item.status] ?? 0) + 1
      return sum
    }, { written: 0, partial: 0, failed: 0, missing: 0 })
    const artifact = {
      kind: 'data-batch',
      at: new Date().toISOString(),
      planId: id,
      envKey: env.key,
      entitySet: plan.set,
      onError,
      counts: resultCounts,
      records: outcomes.map((item) => ({
        index: item.index,
        id: item.id,
        action: item.action,
        status: item.status,
        fields: plan.records[item.index]?.values ? Object.keys(plan.records[item.index].values) : [],
        ...(item.error ? { error: item.error } : {}),
      })),
    }
    const path = await writeArtifact(config, `data-batch-${randomUUID().slice(0, 8)}`, artifact)
    await setBatchPlanStatus(config, id, 'done', { result: resultCounts, artifact: path })
    const failedRecords = outcomes.filter((item) => item.status === 'failed')
    const failureLines = failedRecords.slice(0, 5)
      .map((item) => `- ${item.id ?? `#${item.index + 1}`}: ${item.error}`)
      .join('\n')
    const text = [
      t('dataWrite.batchDone', {
        env: env.key,
        set: plan.set,
        written: resultCounts.written ?? 0,
        partial: resultCounts.partial ?? 0,
        failed: resultCounts.failed ?? 0,
        missing: resultCounts.missing ?? 0,
        total: plan.records.length,
      }),
      failureLines,
      t('dataWrite.audit', { path }),
    ].filter(Boolean).join('\n')
    return { text }
  } finally {
    await releaseBatchPlan(config, id)
  }
}

export function register(ctx, state) {
  return ctx.tools.register({
    ...definition,
    async execute(args, exec) {
      const action = String(args.action ?? '')
      if (!ACTIONS.includes(action)) {
        throw new D365Error(t('dataWrite.badAction', { action }), { hint: t('dataWrite.allowed', { values: ACTIONS.join(' / ') }) })
      }
      const config = await loadConfig(state.rawConfig)
      const targets = pickEnvironments(config, {
        environment: args.environment,
        environments: args.environments,
        allEnvironments: args.allEnvironments,
      })
      if (targets.length !== 1) {
        throw new D365Error(t('dataWrite.oneEnvironment'), {
          hint: t('dataWrite.oneEnvironmentHint', { count: targets.length, values: targets.map((item) => item.key).join(', ') }),
        })
      }
      const env = targets[0]
      const envKey = env.key

      // A batch stages a plan first; `execute` carries its own permission check
      // and confirmation. Neither path writes before the card is approved.
      if (action === 'plan-batch') return planBatch(ctx, args, config, env, exec)
      if (action === 'execute') return executeBatch(ctx, args, config, env, exec)

      const policy = await readPolicy(config.configFile)
      if (!allows(policy, envKey, 'data.write')) {
        throw new D365Error(t('dataWrite.forbidden', { env: envKey }), {
          code: 'data-write-forbidden',
          permission: { environment: envKey, capability: 'data.write' },
          hint: t('dataWrite.forbiddenHint', { env: envKey }),
        })
      }

      const values = args.values && typeof args.values === 'object' ? args.values : {}
      const fieldCount = checkValues(values)
      const relationships = checkRelationships(args.relationships)
      const client = makeClient(env, config)
      const resolved = await resolveEntitySet(client, args.entity, exec?.signal)
      const rawId = String(args.id ?? '').trim()
      if (action === 'update' && !rawId) {
        throw new D365Error(t('dataWrite.updateId'), { hint: t('dataWrite.updateIdHint') })
      }
      // The id becomes a path segment (`set(id)`), so it is validated rather
      // than trusted: `/`, `?`, `&` or `..` would address a different set.
      const id = action === 'update' ? recordKey(rawId) : ''

      const userQuestions = askSurfaceOf(ctx)
      if (!userQuestions) {
        throw new D365Error(t('dataWrite.noConfirmation'), {
          code: 'approval-required',
          hint: t('dataWrite.confirmRequired'),
        })
      }
      if (!exec?.agent) {
        throw new D365Error(t('dataWrite.interactiveRequired'), { hint: t('dataWrite.interactiveHint') })
      }

      const answer = await askUser(ctx, {
        questions: [{
          id: CONFIRM_ID,
          header: t('dataWrite.confirmHeader', { env: envKey }),
          question: action === 'create'
            ? t('dataWrite.confirmCreate', { env: envKey, set: resolved.set })
            : t('dataWrite.confirmUpdate', { env: envKey, set: resolved.set, id }),
          detail: [describeConfirmation(envKey, resolved.set, action, id, values), ...describeRelationships(relationships)].join('\n'),
          options: [
            { label: APPROVE(), description: t('dataWrite.approveHint') },
            { label: CANCEL(), description: t('dataWrite.cancelHint') },
          ],
        }],
        agent: exec.agent,
        ...(exec.signal ? { signal: exec.signal } : {}),
        wait: { callId: exec.callId },
      })
      const chosen = answer?.answers?.find((item) => item.id === CONFIRM_ID)?.selected?.[0]
      if (chosen !== APPROVE()) return { text: t('dataWrite.canceled', { env: envKey, set: resolved.set }) }

      let createdId
      if (action === 'create') {
        const record = await client.sendJson(resolved.set, {
          method: 'POST',
          body: values,
          headers: { Prefer: 'return=representation' },
        }, exec.signal)
        const entry = Object.entries(record ?? {})
          .find(([key, value]) => typeof value === 'string' && (key === resolved.idField || /^\w*id$/i.test(key)))
        createdId = entry?.[1]
      } else {
        await client.sendJson(`${resolved.set}(${id})`, {
          method: 'PATCH',
          body: values,
          headers: { 'If-Match': '*' },
        }, exec.signal)
      }

      // The record exists now; the association calls happen after it so a
      // lookup-shaped guess cannot create an N:N link the record never had.
      const sourceId = action === 'create' ? createdId : id
      const relationshipResults = await applyRelationships(client, env, resolved, sourceId, relationships, exec)

      const artifact = {
        kind: 'data-write',
        at: new Date().toISOString(),
        envKey,
        entitySet: resolved.set,
        action,
        id: createdId ?? (action === 'update' ? id : undefined),
        fields: Object.keys(values),
        relationships: relationshipResults,
      }
      const path = await writeArtifact(config, `data-write-${randomUUID().slice(0, 8)}`, artifact)
      const failed = relationshipResults.filter((item) => item.status === 'failed')
      if (failed.length) {
        const details = failed.map((item) => `${item.relationship} → ${item.targetEntity}(${item.targetId}): ${item.error}`).join('; ')
        throw new D365Error(t('dataWrite.relationshipPartial', {
          failed: failed.length,
          total: relationshipResults.length,
          id: sourceId ?? '',
        }), {
          code: 'relationship-partial',
          hint: t('dataWrite.relationshipPartialHint', { details, path }),
        })
      }
      const target = action === 'create'
        ? t('dataWrite.created', { env: envKey, set: resolved.set, id: createdId ? ` (id ${createdId})` : '', count: fieldCount })
        : t('dataWrite.updated', { env: envKey, set: resolved.set, id, count: fieldCount })
      const skipped = relationshipResults.filter((item) => item.status === 'skipped').length
      const relationLine = relationshipResults.length
        ? `\n${t('dataWrite.relationshipsDone', { count: relationshipResults.length - skipped, skipped })}`
        : ''
      return { text: `${target}${relationLine}\n\n${t('dataWrite.audit', { path })}` }
    },
  })
}
