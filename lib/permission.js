/**
 * Permission-first handling for every D365 interaction.
 *
 * The policy file is enforced in `lib/client.js` before an access token is
 * acquired (and again by the tools that plan writes). This module is the other
 * half of that contract: once a request is refused, the model must be told
 * plainly that a person has to grant the capability, and that there is no
 * supported shortcut. Without that, a refusal reads like a transient failure and
 * the tempting next step is to fetch a token or call the Web API by hand.
 *
 * Two entry points matter here:
 *   - `permissionDenialReport()` renders the block a tool result shows.
 *   - `directAccessReason()` backs the tool guard that refuses shell/script/web
 *     calls aimed at Dataverse or the Entra token endpoint.
 */
import { t } from './i18n.js'

/** Codes `lib/client.js` (or an earlier gate) uses when a grant is missing. */
const DENIED_CODES = new Set([
  'metadata-read-forbidden',
  'data-read-forbidden',
  'data-write-forbidden',
  'capability-forbidden',
  'role-admin-forbidden',
  'message-invoke-forbidden',
  'not-allowed',
])

/** Codes that already imply a capability when the error did not name one. */
const CAPABILITY_BY_CODE = new Map([
  ['metadata-read-forbidden', 'metadata.read'],
  ['data-read-forbidden', 'data.read'],
  ['data-write-forbidden', 'data.write'],
  ['role-admin-forbidden', 'role.admin'],
  ['message-invoke-forbidden', 'message.invoke'],
])

/**
 * Tools that can reach the network or start a process. The guard only inspects
 * these names, so reading a log that happens to quote a Dataverse URL is still
 * allowed; running it is not.
 */
const DIRECT_ACCESS_TOOLS = new Set([
  'bash',
  'node',
  'python',
  'pwsh',
  'run_code',
  'shell',
  'subprocess',
  'terminal',
  'web_fetch',
])

const TOKEN_TARGET = /login\.microsoftonline\.com|login\.windows\.net|Get-AzAccessToken|az\s+account\s+get-access-token/i
const DATA_TARGET = /(?:[a-z0-9-]+\.)+crm\d*\.dynamics\.com|dynamics\.com\/api\/data/i

/**
 * @returns true when `error` says a capability was not granted, as opposed to a
 *   network, decode, validation, or Dataverse failure.
 */
export function isPermissionDenied(error) {
  if (!error || typeof error !== 'object') return false
  if (error.permission && typeof error.permission === 'object') return true
  return DENIED_CODES.has(String(error.code ?? ''))
}

function capabilityOf(error) {
  const named = error?.permission?.capability
  if (typeof named === 'string' && named) return named
  return CAPABILITY_BY_CODE.get(String(error?.code ?? ''))
}

/**
 * The environment and capability behind a refusal, as far as the error knows.
 * @returns `{ environment?, capability? }`
 */
export function permissionInfo(error) {
  return {
    environment: error?.permission?.environment,
    capability: capabilityOf(error),
  }
}

/** Human label from the settings dictionary; falls back to the raw key. */
export function capabilityLabel(capability) {
  if (!capability) return ''
  const key = `capability.${capability}.label`
  const label = t(key)
  return label === key ? capability : label
}

/**
 * Render the refusal the model sees: what is missing, that nothing ran, and
 * that only a person can unblock it.
 * @param error - the denied D365Error (or anything carrying a denied code).
 * @param options - `environment` overrides what the error carries.
 * @returns a markdown block, safe to push into a tool result.
 */
export function permissionDenialReport(error, options = {}) {
  const info = permissionInfo(error)
  const environment = options.environment ?? info.environment
  const capability = info.capability
  const label = capabilityLabel(capability)
  const lines = options.heading === false
    ? [`**${t('permission.title')}**`]
    : [`### ${environment ? `${environment} — ` : ''}${t('permission.title')}`]
  lines.push(capability
    ? `- ${t('permission.required', { capability: label || capability, key: capability })}`
    : `- ${t('permission.requiredUnknown')}`)
  lines.push(`- ${t('permission.stopped')}`)
  if (environment && capability) {
    lines.push(`- ${t('permission.askUser', { environment, capability: label || capability })}`)
  } else {
    lines.push(`- ${t('permission.askUserUnknown')}`)
  }
  lines.push(`- ${t('permission.impact')}`)
  lines.push(`- ${t('permission.noBypass')}`)
  return lines.join('\n')
}

/**
 * Match an execution-tool call that would talk to Dataverse or Entra directly.
 * @param toolName - the tool being called.
 * @param args - its parsed arguments.
 * @returns the localized denial reason, or undefined when the call is allowed.
 */
export function directAccessReason(toolName, args) {
  if (!DIRECT_ACCESS_TOOLS.has(String(toolName ?? ''))) return undefined
  let text
  try {
    text = typeof args === 'string' ? args : JSON.stringify(args ?? {})
  } catch {
    text = String(args ?? '')
  }
  if (!text) return undefined
  if (TOKEN_TARGET.test(text)) return t('permission.tokenBlocked')
  if (DATA_TARGET.test(text)) return t('permission.directAccessBlocked')
  return undefined
}
