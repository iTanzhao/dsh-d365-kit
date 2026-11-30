/**
 * Custom API planners.
 *
 * A Custom API is metadata: `customapis` plus its request parameters and
 * response properties. Creating one is a single deep insert; updating one is
 * limited by the platform — most of the definition is immutable after the first
 * save (binding, function flag, processing step type, parameter types), so an
 * update only renames, re-describes, re-points the plug-in type, or adds new
 * parameters. Everything else needs the maker portal and a new Custom API.
 *
 * The solution is part of the change, exactly like every other metadata plan:
 * the caller passes the solution the user chose, the plan shows it, and the
 * executor re-checks it before writing.
 */
import { DataverseClient } from './client.js'
import { D365Error } from './errors.js'
import { t } from './i18n.js'
import { odataString } from './resources.js'

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9][A-Za-z0-9_]*$/
const PARAMETER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/

const BINDING_TYPES = {
  global: 0,
  entity: 1,
  entitycollection: 2,
  entity_collection: 2,
}

const STEP_TYPES = {
  none: 0,
  asynconly: 1,
  async_only: 1,
  syncandasync: 2,
  sync_and_async: 2,
}

/** Request parameter and response property types, same enum on both tables. */
const PARAMETER_TYPES = {
  boolean: 0,
  datetime: 1,
  decimal: 2,
  entity: 3,
  entitycollection: 4,
  entity_collection: 4,
  entityreference: 5,
  entity_reference: 5,
  float: 6,
  integer: 7,
  money: 8,
  picklist: 9,
  string: 10,
  stringarray: 11,
  string_array: 11,
  guid: 12,
}

const API_FIELDS = [
  'customapiid',
  'uniquename',
  'name',
  'displayname',
  'description',
  'bindingtype',
  'boundentitylogicalname',
  'isfunction',
  'allowedcustomprocessingsteptype',
  'isprivate',
  'executeprivilegename',
  'plugintypeid',
  'ismanaged',
].join(',')

function bad(code, key, params, hintKey) {
  return new D365Error(t(key, params), {
    code,
    hintKey: hintKey ?? `${key}Hint`,
    hintParams: params,
  })
}

function normalized(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[_\s-]+/g, '')
}

function bindingCode(value) {
  if (value === undefined || value === null || value === '') return 0
  const code = BINDING_TYPES[normalized(value)]
  if (code === undefined) {
    throw bad('invalid-binding', 'customapi.invalidBinding', { value: String(value) })
  }
  return code
}

function stepCode(value) {
  if (value === undefined || value === null || value === '') return 0
  const code = STEP_TYPES[normalized(value)]
  if (code === undefined) {
    throw bad('invalid-step-type', 'customapi.invalidStepType', { value: String(value) })
  }
  return code
}

function typeCode(value, kind) {
  const code = PARAMETER_TYPES[normalized(value)]
  if (code === undefined) {
    throw bad('invalid-parameter-type', 'customapi.invalidParameterType', { value: String(value ?? '') })
  }
  return { code, kind }
}

function needsEntityName(type) {
  return type === 3 || type === 5
}

async function findApi(client, uniqueName, signal) {
  const { records } = await client.getPaged('customapis', {
    $select: API_FIELDS,
    $filter: `uniquename eq '${odataString(uniqueName)}'`,
  }, 1, signal)
  return records[0]
}

async function findPluginType(client, typename, signal) {
  const { records } = await client.getPaged('plugintypes', {
    $select: 'plugintypeid,typename',
    $filter: `typename eq '${odataString(typename)}'`,
  }, 1, signal)
  return records[0]
}

async function findSolution(client, uniqueName, signal) {
  const { records } = await client.getPaged('solutions', {
    $select: 'solutionid,uniquename,ismanaged',
    $expand: 'publisherid($select=customizationprefix)',
    $filter: `uniquename eq '${odataString(uniqueName)}'`,
  }, 1, signal)
  return records[0]
}

/**
 * The API name must use the publisher prefix of the solution carrying it.
 * Reading the solution here means a typo is caught while planning, not by the
 * platform after the person approved the plan.
 */
async function assertPrefix(client, uniqueName, solutionName, signal) {
  if (!solutionName) return
  const solution = await findSolution(client, solutionName, signal)
  if (!solution) {
    throw bad('unknown-solution', 'customapi.solutionMissing', { name: solutionName })
  }
  if (solution.ismanaged === true) {
    throw bad('managed-solution', 'customapi.solutionManaged', { name: solutionName })
  }
  const prefix = String(solution.publisherid?.customizationprefix ?? '').trim()
  if (prefix && !uniqueName.toLowerCase().startsWith(`${prefix.toLowerCase()}_`)) {
    throw bad('customapi-prefix-mismatch', 'customapi.prefixMismatch', {
      name: uniqueName,
      prefix,
      solution: solutionName,
    })
  }
}

function validateParameter(spec, index, apiName, kind) {
  const uniqueName = String(spec?.uniqueName ?? '').trim()
  if (!PARAMETER_NAME_PATTERN.test(uniqueName)) {
    throw bad('invalid-parameter-name', 'customapi.invalidParameterName', {
      name: uniqueName || `#${index + 1}`,
      kind,
    })
  }
  const { code } = typeCode(spec?.type, kind)
  const entity = String(spec?.entity ?? '').trim()
  if (needsEntityName(code) && !entity) {
    throw bad('parameter-entity-required', 'customapi.parameterEntityRequired', {
      name: uniqueName,
      type: spec?.type,
    })
  }
  if (!needsEntityName(code) && entity) {
    throw bad('parameter-entity-unexpected', 'customapi.parameterEntityUnexpected', {
      name: uniqueName,
      type: spec?.type,
    })
  }
  return {
    uniqueName,
    name: `${apiName}.${uniqueName}`,
    displayName: String(spec?.displayName ?? spec?.name ?? uniqueName).trim() || uniqueName,
    description: String(spec?.description ?? '').trim() || undefined,
    type: code,
    optional: kind === 'input' && spec?.optional === true,
    entity: entity || undefined,
  }
}

function validateParameterList(list, apiName, kind) {
  if (list === undefined) return []
  if (!Array.isArray(list)) {
    throw bad('invalid-parameter-list', 'customapi.invalidParameterList', { kind })
  }
  const seen = new Set()
  return list.map((spec, index) => {
    const parameter = validateParameter(spec, index, apiName, kind)
    const key = parameter.uniqueName.toLowerCase()
    if (seen.has(key)) {
      throw bad('duplicate-parameter', 'customapi.duplicateParameter', {
        name: parameter.uniqueName,
        kind,
      })
    }
    seen.add(key)
    return parameter
  })
}

function childBody(parameter, kind) {
  const body = {
    uniquename: parameter.uniqueName,
    name: parameter.name,
    displayname: parameter.displayName,
    type: parameter.type,
  }
  if (parameter.description) body.description = parameter.description
  if (kind === 'input') body.isoptional = parameter.optional
  if (parameter.entity) body.logicalentityname = parameter.entity
  return body
}

/**
 * Build a "create a Custom API" plan.
 * @param request - `{ customApi, solutionUniqueName?, requestedBy?, rationale? }`
 */
export async function planCustomApiCreate(config, envKey, request, signal) {
  const env = config.environments[envKey]
  if (!env) throw new D365Error(t('writeActions.unknownEnvironment', { env: envKey }), { code: 'unknown-environment' })

  const spec = request?.customApi
  if (!spec || typeof spec !== 'object') {
    throw bad('customapi-required', 'customapi.required', {})
  }

  const uniqueName = String(spec.uniqueName ?? '').trim()
  if (!uniqueName) {
    throw bad('customapi-name-required', 'customapi.nameRequired', {})
  }
  if (uniqueName.length > 128 || !NAME_PATTERN.test(uniqueName)) {
    throw bad('invalid-customapi-name', 'customapi.invalidName', { name: uniqueName })
  }

  const binding = bindingCode(spec.bindingType)
  const boundEntity = String(spec.boundEntity ?? '').trim()
  if (binding !== 0 && !boundEntity) {
    throw bad('bound-entity-required', 'customapi.boundEntityRequired', { name: uniqueName })
  }
  if (binding === 0 && boundEntity) {
    throw bad('bound-entity-unexpected', 'customapi.boundEntityUnexpected', { name: uniqueName })
  }

  const step = stepCode(spec.allowedStepType)
  const inputs = validateParameterList(spec.inputs, uniqueName, 'input')
  const outputs = validateParameterList(spec.outputs, uniqueName, 'output')

  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
  await assertPrefix(client, uniqueName, request?.solutionUniqueName, signal)

  if (await findApi(client, uniqueName, signal)) {
    throw bad('customapi-exists', 'customapi.exists', { name: uniqueName, env: env.key })
  }

  let pluginType
  const pluginTypeName = String(spec.pluginType ?? '').trim()
  if (pluginTypeName) {
    pluginType = await findPluginType(client, pluginTypeName, signal)
    if (!pluginType) {
      throw bad('unknown-plugintype', 'customapi.pluginUnknown', {
        name: pluginTypeName,
        env: env.key,
      })
    }
  }

  const body = {
    uniquename: uniqueName,
    name: uniqueName,
    displayname: String(spec.displayName ?? uniqueName).trim() || uniqueName,
    bindingtype: binding,
    isfunction: spec.isFunction === true,
    allowedcustomprocessingsteptype: step,
    isprivate: spec.isPrivate === true,
  }
  if (String(spec.description ?? '').trim()) body.description = String(spec.description).trim()
  if (boundEntity) body.boundentitylogicalname = boundEntity
  if (String(spec.executePrivilege ?? '').trim()) body.executeprivilegename = String(spec.executePrivilege).trim()
  if (pluginType) body['plugintypeid@odata.bind'] = `/plugintypes(${pluginType.plugintypeid})`
  if (inputs.length) body.CustomAPIRequestParameters = inputs.map((parameter) => childBody(parameter, 'input'))
  if (outputs.length) body.CustomAPIResponseProperties = outputs.map((parameter) => childBody(parameter, 'output'))

  return {
    kind: 'customapi.create',
    capability: 'customapi.create',
    title: t('customapi.createTitle', { env: env.key, name: uniqueName }),
    envKey: env.key,
    envUrl: env.url,
    solutionTarget: request?.solutionUniqueName,
    target: uniqueName,
    operations: [{
      type: 'CreateCustomAPI',
      uniqueName,
      body,
      summary: t('customapi.createSummary', {
        name: uniqueName,
        inputs: inputs.length,
        outputs: outputs.length,
      }),
    }],
    skipped: [],
    requestedBy: request?.requestedBy ?? 'agent',
    rationale: request?.rationale ?? '',
  }
}

async function currentParameters(client, set, idField, apiId, signal) {
  const { records } = await client.getPaged(set, {
    $select: `${idField},uniquename,name,displayname,description,type,isoptional,logicalentityname`,
    $filter: `_customapiid_value eq ${apiId}`,
  }, 500, signal)
  return records
}

/**
 * Fill an update parameter from the saved row when the caller only wants to
 * re-describe it: type, binding and optionality stay as they are unless the
 * caller explicitly asks for a change (which is then refused below).
 */
function mergeUpdateParameter(spec, existing, apiName, kind, index) {
  const uniqueName = String(spec?.uniqueName ?? '').trim()
  if (!PARAMETER_NAME_PATTERN.test(uniqueName)) {
    throw bad('invalid-parameter-name', 'customapi.invalidParameterName', {
      name: uniqueName || `#${index + 1}`,
      kind,
    })
  }
  const type = spec?.type === undefined && existing
    ? existing.type
    : typeCode(spec?.type, kind).code
  const entity = spec?.entity === undefined
    ? String(existing?.logicalentityname ?? '').trim() || undefined
    : String(spec.entity).trim() || undefined
  if (needsEntityName(type) && !entity) {
    throw bad('parameter-entity-required', 'customapi.parameterEntityRequired', {
      name: uniqueName,
      type: spec?.type ?? type,
    })
  }
  if (!needsEntityName(type) && entity) {
    throw bad('parameter-entity-unexpected', 'customapi.parameterEntityUnexpected', {
      name: uniqueName,
      type: spec?.type ?? type,
    })
  }
  return {
    uniqueName,
    name: `${apiName}.${uniqueName}`,
    displayName: String(spec?.displayName ?? existing?.displayname ?? uniqueName).trim() || uniqueName,
    description: spec?.description === undefined
      ? (existing?.description ?? undefined)
      : String(spec.description).trim() || undefined,
    type,
    optional: spec?.optional === undefined ? existing?.isoptional === true : spec?.optional === true,
    entity,
  }
}

function mergeParameterList(list, index, apiName, kind) {
  if (list === undefined) return []
  if (!Array.isArray(list)) {
    throw bad('invalid-parameter-list', 'customapi.invalidParameterList', { kind })
  }
  const seen = new Set()
  return list.map((spec, position) => {
    const key = String(spec?.uniqueName ?? '').trim().toLowerCase()
    const merged = mergeUpdateParameter(spec, index.get(key), apiName, kind, position)
    if (seen.has(key)) {
      throw bad('duplicate-parameter', 'customapi.duplicateParameter', {
        name: merged.uniqueName,
        kind,
      })
    }
    seen.add(key)
    return merged
  })
}

function parameterChanges(desired, current, kind) {
  const existing = current.get(desired.uniqueName.toLowerCase())
  if (!existing) return childBody(desired, kind)
  if (existing.type !== desired.type) {
    throw bad('customapi-parameter-immutable', 'customapi.parameterImmutableField', {
      name: desired.uniqueName,
      field: 'type',
    })
  }
  if (kind === 'input' && existing.isoptional !== desired.optional) {
    throw bad('customapi-parameter-immutable', 'customapi.parameterImmutableField', {
      name: desired.uniqueName,
      field: 'isoptional',
    })
  }
  if ((existing.logicalentityname ?? '') !== (desired.entity ?? '')) {
    throw bad('customapi-parameter-immutable', 'customapi.parameterImmutableField', {
      name: desired.uniqueName,
      field: 'logicalentityname',
    })
  }
  const changes = {}
  const displayName = desired.displayName
  if (displayName && displayName !== String(existing.displayname ?? '')) changes.displayname = displayName
  const description = desired.description ?? ''
  if (description !== String(existing.description ?? '')) changes.description = description
  return Object.keys(changes).length ? changes : undefined
}

/**
 * Build an "update an existing Custom API" plan.
 *
 * The platform refuses changes to the binding, the function flag, the allowed
 * processing step type and parameter types once saved. Those are checked here
 * and refused with a pointer to the maker portal, rather than sending a PATCH
 * Dataverse will reject with a raw error.
 * @param request - `{ customApi, solutionUniqueName?, requestedBy?, rationale? }`
 */
export async function planCustomApiUpdate(config, envKey, request, signal) {
  const env = config.environments[envKey]
  if (!env) throw new D365Error(t('writeActions.unknownEnvironment', { env: envKey }), { code: 'unknown-environment' })

  const spec = request?.customApi
  if (!spec || typeof spec !== 'object' || !String(spec.uniqueName ?? '').trim()) {
    throw bad('customapi-missing', 'customapi.missing', {})
  }

  const uniqueName = String(spec.uniqueName).trim()
  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
  const current = await findApi(client, uniqueName, signal)
  if (!current) {
    throw bad('customapi-not-found', 'customapi.notFound', { name: uniqueName, env: env.key })
  }
  if (current.ismanaged === true) {
    throw bad('customapi-managed', 'customapi.managed', { name: uniqueName })
  }

  await assertPrefix(client, uniqueName, request?.solutionUniqueName, signal)

  for (const [field, provided] of [
    ['bindingtype', spec.bindingType],
    ['isfunction', spec.isFunction],
    ['allowedcustomprocessingsteptype', spec.allowedStepType],
  ]) {
    if (provided === undefined) continue
    const wanted = field === 'bindingtype'
      ? bindingCode(provided)
      : field === 'isfunction' ? (provided === true ? 1 : 0) : stepCode(provided)
    const actual = field === 'isfunction' ? (current.isfunction ? 1 : 0) : current[field]
    if (wanted !== actual) {
      throw bad('customapi-immutable-field', 'customapi.immutableField', { name: uniqueName, field })
    }
  }
  const boundEntity = String(spec.boundEntity ?? '').trim()
  if (boundEntity && boundEntity !== String(current.boundentitylogicalname ?? '')) {
    throw bad('customapi-immutable-field', 'customapi.immutableField', { name: uniqueName, field: 'boundentitylogicalname' })
  }

  const body = {}
  const displayName = String(spec.displayName ?? '').trim()
  if (displayName && displayName !== String(current.displayname ?? '')) body.displayname = displayName
  if (spec.description !== undefined && String(spec.description).trim() !== String(current.description ?? '')) {
    body.description = String(spec.description).trim()
  }
  if (spec.isPrivate !== undefined && (spec.isPrivate === true) !== (current.isprivate === true)) {
    body.isprivate = spec.isPrivate === true
  }
  if (spec.executePrivilege !== undefined) {
    const privilege = String(spec.executePrivilege).trim()
    if (privilege !== String(current.executeprivilegename ?? '')) {
      body.executeprivilegename = privilege || null
    }
  }

  let pluginTypeId
  const pluginTypeName = String(spec.pluginType ?? '').trim()
  if (spec.pluginType !== undefined) {
    if (pluginTypeName) {
      const pluginType = await findPluginType(client, pluginTypeName, signal)
      if (!pluginType) {
        throw bad('unknown-plugintype', 'customapi.pluginUnknown', {
          name: pluginTypeName,
          env: env.key,
        })
      }
      pluginTypeId = pluginType.plugintypeid
      if (pluginTypeId !== current.plugintypeid) {
        body['plugintypeid@odata.bind'] = `/plugintypes(${pluginTypeId})`
      }
    } else if (current.plugintypeid) {
      body.plugintypeid = null
    }
  }

  const [currentInputs, currentOutputs] = await Promise.all([
    currentParameters(client, 'customapirequestparameters', 'customapirequestparameterid', current.customapiid, signal),
    currentParameters(client, 'customapiresponseproperties', 'customapiresponsepropertyid', current.customapiid, signal),
  ])
  const inputIndex = new Map(currentInputs.map((row) => [String(row.uniquename).toLowerCase(), row]))
  const outputIndex = new Map(currentOutputs.map((row) => [String(row.uniquename).toLowerCase(), row]))
  const inputs = mergeParameterList(spec.inputs, inputIndex, uniqueName, 'input')
  const outputs = mergeParameterList(spec.outputs, outputIndex, uniqueName, 'output')

  const operations = []
  if (Object.keys(body).length) {
    operations.push({
      type: 'UpdateCustomAPI',
      customApiId: current.customapiid,
      body,
      summary: t('customapi.updateSummary', {
        name: uniqueName,
        fields: Object.keys(body).join(', '),
      }),
    })
  }

  for (const [kind, desired, index, set] of [
    ['input', inputs, inputIndex, 'customapirequestparameters'],
    ['output', outputs, outputIndex, 'customapiresponseproperties'],
  ]) {
    for (const parameter of desired) {
      const existing = index.get(parameter.uniqueName.toLowerCase())
      if (!existing) {
        operations.push({
          type: kind === 'input' ? 'CreateCustomAPIRequestParameter' : 'CreateCustomAPIResponseProperty',
          customApiId: current.customapiid,
          set,
          body: childBody(parameter, kind),
          summary: t(kind === 'input' ? 'customapi.addInputSummary' : 'customapi.addOutputSummary', {
            name: parameter.uniqueName,
            api: uniqueName,
          }),
        })
        continue
      }
      const changes = parameterChanges(parameter, index, kind)
      if (!changes) continue
      operations.push({
        type: kind === 'input' ? 'UpdateCustomAPIRequestParameter' : 'UpdateCustomAPIResponseProperty',
        customApiId: current.customapiid,
        set,
        recordId: existing[kind === 'input' ? 'customapirequestparameterid' : 'customapiresponsepropertyid'],
        body: changes,
        summary: t(kind === 'input' ? 'customapi.updateInputSummary' : 'customapi.updateOutputSummary', {
          name: parameter.uniqueName,
          api: uniqueName,
        }),
      })
    }
  }

  return {
    kind: 'customapi.update',
    capability: 'customapi.update',
    title: t('customapi.updateTitle', { env: env.key, name: uniqueName }),
    envKey: env.key,
    envUrl: env.url,
    solutionTarget: request?.solutionUniqueName,
    target: uniqueName,
    operations,
    skipped: [],
    requestedBy: request?.requestedBy ?? 'agent',
    rationale: request?.rationale ?? '',
  }
}
