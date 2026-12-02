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

const APPROVE = () => t('dataWrite.approve')
const CANCEL = () => t('dataWrite.cancel')
const CONFIRM_ID = 'd365-data-write-confirm'

const ACTIONS = ['create', 'update']

const definition = {
  name: 'd365_data_write',
  description: 'Create or update one business record (never delete), optionally adding or removing many-to-many associations. Requires data.write permission and always asks for confirmation; resolving a relationship name also needs metadata.read. Use d365_data_sync plan-update for bulk changes and d365_metadata_write for metadata.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'entity', 'values'],
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description: 'create adds one record; update changes an existing record by id.',
      },
      entity: {
        type: 'string',
        description: 'Entity logical name or collection name, such as contoso_systemconfiguration.',
      },
      id: {
        type: 'string',
        description: 'Required for update: primary-key GUID or an alternate-key literal such as contoso_code=\'001\'.',
      },
      values: {
        type: 'object',
        additionalProperties: true,
        description: 'Fields and values to write using logical names; null clears a value. Lookups use field@odata.bind.',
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
