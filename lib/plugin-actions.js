/**
 * Updating an existing plug-in assembly's binary.
 *
 * This is deliberately narrower than plug-in registration: the DLL bytes are
 * replaced, and the plug-in types, steps and images that are already registered
 * stay exactly as they are. Registration itself still belongs to the Plug-in
 * Registration Tool or the deployment pipeline, because a half-registered
 * assembly (DLL without steps) is worse than a clear refusal.
 *
 * The plan carries the base64 content so what the person approves is exactly
 * what is sent; the execution path never re-reads the file from disk.
 */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { D365Error } from './errors.js'
import { t } from './i18n.js'

/** Dataverse rejects larger plug-in assemblies; fail before reading a huge file. */
export const MAX_ASSEMBLY_BYTES = 16 * 1024 * 1024

const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}\.\d{1,4}$/
const COUNT_LIMIT = 5000
const STEP_BATCH = 8

function bad(code, key, params = {}, hintKey) {
  return new D365Error(t(key, params), {
    code,
    i18nKey: key,
    i18nParams: params,
    hintKey: hintKey ?? `${key}Hint`,
    hintParams: params,
  })
}

function metaValue(row, name) {
  return row?.[name] ?? row?.[name.toLowerCase()]
}

function escapeOData(value) {
  return String(value).replace(/'/g, "''")
}

/** A DLL is a PE file: the first two bytes are the DOS "MZ" signature. */
function looksLikePe(buffer) {
  return buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a
}

async function readDll(dllPath) {
  const path = String(dllPath ?? '').trim()
  if (!path) throw bad('dll-required', 'plugin.dllRequired')

  let info
  try {
    info = await stat(path)
  } catch {
    throw bad('dll-missing', 'plugin.dllMissing', { path })
  }
  if (!info.isFile()) throw bad('dll-not-file', 'plugin.dllNotFile', { path })
  if (info.size === 0) throw bad('dll-empty', 'plugin.dllEmpty', { path })
  if (info.size > MAX_ASSEMBLY_BYTES) {
    throw bad('dll-too-large', 'plugin.dllTooLarge', { path, size: info.size, max: MAX_ASSEMBLY_BYTES })
  }

  const buffer = await readFile(path)
  if (!looksLikePe(buffer)) throw bad('dll-not-pe', 'plugin.dllNotPe', { path })

  return {
    path,
    size: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    content: buffer.toString('base64'),
  }
}

/** Find the one assembly the plan may update. Missing is a refusal, not a create. */
export async function findAssembly(client, name, signal) {
  const { records = [] } = await client.getPaged('pluginassemblies', {
    $select: 'pluginassemblyid,name,version,ismanaged,isolationmode,sourcetype',
    $filter: `name eq '${escapeOData(name)}'`,
    __noTop: true,
  }, 2, signal)

  if (!records.length) throw bad('assembly-not-found', 'plugin.assemblyMissing', { name })
  if (records.length > 1) throw bad('assembly-ambiguous', 'plugin.assemblyAmbiguous', { name })

  const assembly = records[0]
  if (metaValue(assembly, 'ismanaged') === true) {
    throw bad('assembly-managed', 'plugin.assemblyManaged', { name })
  }
  return assembly
}

/**
 * Count the registrations that point at the assembly. Read-only: the numbers are
 * shown before and after the update to prove the binary swap touched nothing.
 */
export async function countAssemblyParts(client, assemblyId, signal) {
  const { records: types = [] } = await client.getPaged('plugintypes', {
    $select: 'plugintypeid',
    $filter: `_pluginassemblyid_value eq ${assemblyId}`,
    __noTop: true,
  }, COUNT_LIMIT, signal)

  let steps = 0
  for (let index = 0; index < types.length; index += STEP_BATCH) {
    const batch = types.slice(index, index + STEP_BATCH).map((type) => `_eventhandler_value eq ${type.plugintypeid}`)
    const { records = [] } = await client.getPaged('sdkmessageprocessingsteps', {
      $select: 'sdkmessageprocessingstepid',
      $filter: batch.join(' or '),
      __noTop: true,
    }, COUNT_LIMIT, signal)
    steps += records.length
  }

  return { types: types.length, steps }
}

/**
 * Plan replacing an existing assembly's content.
 *
 * @param config - normalized config (environments, timeoutMs, workspace).
 * @param envKey - target environment key.
 * @param request - `{ assembly, dllPath, version?, requestedBy?, rationale? }`.
 * @param signal - abort signal.
 */
export async function planPluginAssemblyUpdate(config, envKey, request, signal) {
  const env = config.environments?.[envKey]
  if (!env) {
    throw new D365Error(t('writeActions.unknownEnvironment', { env: envKey }), { code: 'unknown-environment' })
  }

  const name = String(request?.assembly ?? '').trim()
  if (!name) throw bad('assembly-required', 'plugin.assemblyRequired')

  let version
  if (request?.version !== undefined && String(request.version).trim() !== '') {
    version = String(request.version).trim()
    if (!VERSION_PATTERN.test(version)) throw bad('invalid-version', 'plugin.invalidVersion', { version })
  }

  const dll = await readDll(request?.dllPath)
  const { DataverseClient } = await import('./client.js')
  const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
  const assembly = await findAssembly(client, name, signal)
  const counts = await countAssemblyParts(client, assembly.pluginassemblyid, signal)
  const fromVersion = String(assembly.version ?? '')

  const direction = version ? `${fromVersion || '?'} → ${version}` : fromVersion
  return {
    kind: 'plugin.assembly.update',
    capability: 'plugin.write',
    title: t('plugin.updateTitle', { name, environment: envKey }),
    envKey,
    envUrl: env.url,
    target: name,
    counts,
    operations: [{
      type: 'UpdatePluginAssembly',
      assemblyId: assembly.pluginassemblyid,
      name,
      fromVersion,
      version,
      content: dll.content,
      sha256: dll.sha256,
      size: dll.size,
      path: dll.path,
      summary: t('plugin.updateSummary', { size: dll.size, hash: dll.sha256.slice(0, 16) }),
      versionLabel: direction,
    }],
    skipped: [],
    requestedBy: request?.requestedBy ?? 'agent',
    rationale: request?.rationale ?? '',
  }
}
