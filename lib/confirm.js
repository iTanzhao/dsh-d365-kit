/**
 * Reaching the human-confirmation surface.
 *
 * A write is only executed after a person approves it on the question card. The
 * host exposes that surface as the `userQuestions` service, which is optional:
 * a session with approval prompts disabled, a headless run, or a delegated
 * sub-agent may not have one. When it is missing the tool must say so, in a
 * shape the model can act on, instead of letting `ctx.get` throw a TypeError
 * that looks like a toolkit bug. Nothing is ever executed as a fallback.
 *
 * `askSurfaceOf` also matters because the tools receive a context derived from
 * the plugin context; resolving the service here keeps that one lookup in a
 * single place.
 */
import { D365Error } from './errors.js'

/** Host question-service failures that mean "there is no card to answer". */
const NO_SURFACE_CODES = new Set([
  'NO_PROVIDER',
  'ASK_ABORTED',
  'ASK_TIMED_OUT',
  'CALLER_NOT_LIVE',
  'DELEGATED_CALLER',
])

/**
 * Resolve the question service without assuming either access style works.
 * The Cordis proxy resolves `ctx.userQuestions` only inside a scope that
 * injects it; `ctx.get('userQuestions')` bypasses that requirement. A plain
 * object (tests, older hosts) has no `get`, so both are attempted defensively.
 * @param ctx - plugin or tool context.
 * @returns the service when it exposes `ask`, otherwise undefined.
 */
export function askSurfaceOf(ctx) {
  if (!ctx) return undefined
  try {
    const direct = ctx.userQuestions
    if (direct && typeof direct.ask === 'function') return direct
  } catch {
    // Not injected in this scope; the explicit getter below may still work.
  }
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined
    if (viaGet && typeof viaGet.ask === 'function') return viaGet
  } catch {
    // No question service in this session.
  }
  return undefined
}

function unavailable() {
  return new D365Error('', {
    code: 'approval-required',
    i18nKey: 'confirm.unavailable',
    hintKey: 'confirm.unavailableHint',
  })
}

/**
 * Ask the user a question, translating host failures into a clear
 * `approval-required` error. A denied card is a refusal, never a reason to
 * proceed: the caller receives an error and must abort the write.
 * @param ctx - tool context carrying `userQuestions` (directly or via `get`).
 * @param request - the `userQuestions.ask` request.
 */
export async function askUser(ctx, request) {
  const service = askSurfaceOf(ctx)
  if (!service) throw unavailable()
  try {
    return await service.ask(request)
  } catch (error) {
    const code = String(error?.code ?? '')
    const name = String(error?.name ?? '')
    if (name !== 'UserQuestionError' && !NO_SURFACE_CODES.has(code)) throw error
    throw new D365Error('', {
      code: 'approval-required',
      i18nKey: 'confirm.blocked',
      hintKey: 'confirm.blockedHint',
    })
  }
}
