/**
 * Classic workflow, action and business-rule planning.
 *
 * Only three things are supported here, on purpose:
 * - rename / re-describe a workflow definition, and only while it is unmanaged
 *   and not activated (Dataverse refuses edits on an active definition);
 * - activate or deactivate it by patching the `type=2` activation row;
 * - invoke a custom action, unbound or bound to one record.
 *
 * The definition XAML, scope and mode are never touched: those are designer
 * territory, and a structurally different workflow is not something this tool
 * can validate.
 */
import { DataverseClient } from './client.js'
import { D365Error } from './errors.js'
import { t } from './i18n.js'
import { buildInvokeRequest } from './tool-invoke.js'

const WORKFLOW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFINITION_FIELDS = 'workflowid,name,description,statecode,statuscode,category,primaryentity,type,ismanaged,uniquename'
const ACTIVATION_FIELDS = 'workflowid,statecode,statuscode,type,ismanaged'
/** Definition, dialog, business rule and action; BPF (4) and cloud flow (5) are out of scope. */
const EDITABLE_CATEGORIES = new Set([0, 1, 2, 3])
const MAX_NAME = 100

function safe(value) {
  return String(value ?? '').replace(/'/g, "''")
}

function environment(config, envKey) {
  const env = config.environments?.[envKey]
  if (!env) {
    throw new D365Error(t('writeActions.unknownEnvironment', { env: envKey }), { code: 'unknown-environment' })
  }
  return env
}

/** Find one definition by name or id; a name that matches twice is an error. */
async function findDefinition(client, request, signal) {
  const id = String(request?.workflowId ?? '').trim()
  const name = String(request?.workflow ?? '').trim()
  let filter
  if (id) {
    if (!WORKFLOW_ID.test(id)) {
      throw new D365Error(t('workflow.badId', { id }), {
        code: 'workflow-bad-id',
        hint: t('workflow.badIdHint'),
      })
    }
    filter = `workflowid eq ${id}`
  } else if (name) {
    filter = `type eq 1 and name eq '${safe(name)}'`
  } else {
    throw new D365Error(t('workflow.missingWorkflow'), {
      code: 'workflow-missing',
      hint: t('workflow.missingWorkflowHint'),
    })
  }

  const body = await client.requestJson(client.buildUrl('workflows', {
    $select: DEFINITION_FIELDS,
    $filter: filter,
    $top: 5,
  }), { signal })
  const rows = body?.value ?? []
  if (!rows.length) {
    throw new D365Error(t('workflow.notFound', { name: name || id }), {
      code: 'workflow-not-found',
      hint: t('workflow.notFoundHint'),
    })
  }
  if (rows.length > 1) {
    throw new D365Error(t('workflow.ambiguous', { name }), {
      code: 'workflow-ambiguous',
      hint: t('workflow.ambiguousHint'),
    })
  }
  const definition = rows[0]
  if (!EDITABLE_CATEGORIES.has(Number(definition.category))) {
    throw new D365Error(t('workflow.unsupportedCategory', { category: definition.category }), {
      code: 'workflow-unsupported-category',
      hint: t('workflow.unsupportedCategoryHint'),
    })
  }
  return definition
}

/** The activation row is the row whose state actually says active or draft. */
async function findActivation(client, definitionId, signal) {
  const body = await client.requestJson(client.buildUrl('workflows', {
    $select: ACTIVATION_FIELDS,
    $filter: `type eq 2 and _parentworkflowid_value eq ${definitionId}`,
    $top: 2,
  }), { signal })
  return (body?.value ?? [])[0]
}

function planBase(env, kind, capability, title, target, operations, extra = {}) {
  return {
    kind,
    capability,
    title,
    envKey: env.key,
    envUrl: env.url,
    target,
    operations,
    skipped: [],
    requestedBy: extra.requestedBy ?? 'agent',
    rationale: extra.rationale ?? '',
    ...(extra.requiredCapabilities ? { requiredCapabilities: extra.requiredCapabilities } : {}),
  }
}

function assertUnmanaged(definition) {
  if (definition.ismanaged === true) {
    throw new D365Error(t('workflow.requiredUnmanaged', { name: definition.name }), {
      code: 'workflow-unmanaged-required',
      hint: t('workflow.requiredUnmanagedHint'),
    })
  }
}

/** Rename / re-describe a workflow definition. */
export async function planWorkflowUpdate(config, envKey, request, signal) {
  const env = environment(config, envKey)
  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
  const definition = await findDefinition(client, request, signal)
  assertUnmanaged(definition)

  const activation = await findActivation(client, definition.workflowid, signal)
  if (Number(activation?.statecode) === 1) {
    throw new D365Error(t('workflow.requiredDraft', { name: definition.name }), {
      code: 'workflow-not-draft',
      hint: t('workflow.requiredDraftHint'),
    })
  }

  const changes = {}
  if (request?.name !== undefined) {
    const name = String(request.name).trim()
    if (!name) {
      throw new D365Error(t('workflow.nameRequired'), {
        code: 'workflow-name-required',
        hint: t('workflow.nameRequiredHint'),
      })
    }
    if (name.length > MAX_NAME) {
      throw new D365Error(t('workflow.nameTooLong', { max: MAX_NAME }), {
        code: 'workflow-name-too-long',
        hint: t('workflow.nameTooLongHint', { max: MAX_NAME }),
      })
    }
    if (name !== definition.name) changes.name = name
  }
  if (request?.description !== undefined) {
    const description = String(request.description)
    if (description !== (definition.description ?? '')) changes.description = description
  }

  if (!Object.keys(changes).length) {
    return planBase(env, 'workflow.update', 'workflow.write',
      t('workflow.updateTitle', { name: definition.name }), definition.name, [], request)
  }

  const operations = [{
    type: 'UpdateWorkflow',
    workflowId: definition.workflowid,
    changes,
    summary: t('workflow.updateSummary', { name: changes.name ?? definition.name }),
  }]
  return planBase(env, 'workflow.update', 'workflow.write',
    t('workflow.updateTitle', { name: changes.name ?? definition.name }), definition.name, operations, request)
}

/** Activate or deactivate by moving the activation row between 1/2 and 0/1. */
export async function planWorkflowSetState(config, envKey, request, signal) {
  const env = environment(config, envKey)
  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
  const definition = await findDefinition(client, request, signal)

  const state = String(request?.state ?? '').trim().toLowerCase()
  if (state !== 'active' && state !== 'inactive') {
    throw new D365Error(t('workflow.invalidState', { state: request?.state ?? '' }), {
      code: 'workflow-invalid-state',
      hint: t('workflow.invalidStateHint'),
    })
  }

  const activation = await findActivation(client, definition.workflowid, signal)
  if (!activation) {
    throw new D365Error(t('workflow.activationMissing', { name: definition.name }), {
      code: 'workflow-activation-missing',
      hint: t('workflow.activationMissingHint'),
    })
  }

  const target = state === 'active'
    ? { statecode: 1, statuscode: 2 }
    : { statecode: 0, statuscode: 1 }
  const planned = planBase(env, 'workflow.setstate', 'workflow.write',
    t(state === 'active' ? 'workflow.activateTitle' : 'workflow.deactivateTitle', { name: definition.name }),
    definition.name, [], request)

  if (Number(activation.statecode) === target.statecode) {
    planned.skipped = [{ name: definition.name, reason: t(state === 'active' ? 'workflow.alreadyActive' : 'workflow.alreadyInactive') }]
    return planned
  }

  planned.operations = [{
    type: 'SetWorkflowState',
    workflowId: activation.workflowid,
    statecode: target.statecode,
    statuscode: target.statuscode,
    summary: t(state === 'active' ? 'workflow.activateSummary' : 'workflow.deactivateSummary', { name: definition.name }),
  }]
  return planned
}

/** Invoke a custom action once; the same path rules as `d365_invoke`. */
export async function planWorkflowInvokeAction(config, envKey, request, signal) {
  const env = environment(config, envKey)
  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })

  const action = String(request?.actionName ?? '').trim()
  if (!action) {
    throw new D365Error(t('workflow.missingAction'), {
      code: 'action-missing',
      hint: t('workflow.missingActionHint'),
    })
  }

  const body = await client.requestJson(client.buildUrl('workflows', {
    $select: 'workflowid,name,uniquename,type,category,statecode,statuscode',
    $filter: `type eq 1 and category eq 3 and uniquename eq '${safe(action)}'`,
    $top: 2,
  }), { signal })
  const rows = body?.value ?? []
  if (!rows.length) {
    throw new D365Error(t('workflow.actionNotFound', { action }), {
      code: 'action-not-found',
      hint: t('workflow.actionNotFoundHint'),
    })
  }

  // Reuses the client-side validation of `d365_invoke`: one message segment,
  // bound calls need a GUID, and a POST body must be a plain object.
  const invoke = buildInvokeRequest({
    message: action,
    method: 'POST',
    entity: request?.entity,
    id: request?.recordId,
    parameters: request?.parameters,
  })
  const targetLabel = request?.entity
    ? `${request.entity}(${String(request.recordId ?? '').trim()})`
    : t('workflow.unbound')

  const operations = [{
    type: 'InvokeAction',
    actionName: action,
    path: invoke.path,
    body: invoke.body ?? {},
    summary: t('workflow.invokeSummary', { action, target: targetLabel }),
  }]

  return planBase(env, 'workflow.invoke', 'message.invoke',
    t('workflow.invokeTitle', { action }), action, operations, {
      ...request,
      requiredCapabilities: ['message.invoke', 'data.write'],
    })
}
