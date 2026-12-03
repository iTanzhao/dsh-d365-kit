/**
 * `dsh-d365-kit` — D365 CE / Dataverse toolkit for DSH.
 *
 * Twenty tools, one data path:
 *   d365_envs            which environments exist, whether they authenticate,
 *                        and the edits to that registry
 *   d365_metadata        the generic metadata query over a fixed resource catalogue
 *   d365_layers          the solution-layer stack behind any component
 *   d365_snapshot        snapshot an environment's metadata to local files
 *   d365_diff            compare two snapshots
 *   d365_metadata_write  prepare a metadata change, then confirm and apply it
 *   d365_workflow_write  rename / activate / deactivate classic workflows and invoke custom actions
 *   d365_plugin_write    replace an existing plug-in assembly's DLL bytes (never its registrations)
 *   d365_migrate         assess what happens if a solution is imported elsewhere
 *   d365_code_check      what a merge request's changed scripts break in a target environment
 *   d365_refs            who references a field, script or plugin assembly
 *   d365_contract        compare plugin registration / option values across environments
 *   d365_data            count / group / sample business records (needs `data.read`)
 *   d365_data_write      create or patch one business record (needs `data.write`)
 *   d365_data_sync       move business records between environments (plan, then confirm)
 *   d365_roles           who holds a security role, what it may do, and the plans that change both
 *   d365_invoke          call one action or function and return status + body
 *   d365_diagnose        stuck jobs, trace logs and plug-in timing, in one place
 *   d365_flows           Power Automate cloud flows: list, one flow's skeleton, who touches a table
 *   d365_reports         what this plugin wrote to disk, and how much space it takes
 *
 * Reads go through `lib/client.js`, which sends GET only and splits reads in
 * two: metadata (needs `metadata.read`, granted by default until an environment
 * is configured) and business records (needs `data.read` for that environment,
 * resolved by `lib/data-policy.js`). The metadata write path lives in
 * `lib/write-actions.js` and always runs behind a plan that a human approved;
 * business record writes live in `lib/tool-data-write.js`, are gated by
 * `data.write`, and always ask for confirmation first. A refusal means the
 * person who owns the policy has to grant the capability: `lib/permission.js`
 * renders that answer, and the tool guard below refuses shell/script/web calls
 * that try to reach Dataverse or an Entra token endpoint directly.
 *
 * The Web UI half contributes a settings page ("D365 Toolkit") that saves through
 * the same `lib/settings-store.js` functions as `d365_envs`, and reaches the
 * Host through the routes in `lib/settings-http.js`.
 */
import { register as registerEnvironments } from './lib/tool-environments.js'
import { register as registerMetadata } from './lib/tool-metadata.js'
import { register as registerLayers } from './lib/tool-layers.js'
import { register as registerSync } from './lib/tool-sync.js'
import { register as registerDiff } from './lib/tool-diff.js'
import { register as registerWrite } from './lib/tool-write.js'
import { register as registerWorkflow } from './lib/tool-workflow.js'
import { register as registerPlugin } from './lib/tool-plugin.js'
import { register as registerMigrate } from './lib/tool-migrate.js'
import { register as registerCodeCheck } from './lib/tool-code-check.js'
import { register as registerRefs } from './lib/tool-refs.js'
import { register as registerData } from './lib/tool-data.js'
import { register as registerDataWrite } from './lib/tool-data-write.js'
import { register as registerAccess } from './lib/tool-access.js'
import { register as registerContract } from './lib/tool-contract.js'
import { register as registerReports } from './lib/tool-reports.js'
import { register as registerDataSync } from './lib/tool-data-sync.js'
import { register as registerInvoke } from './lib/tool-invoke.js'
import { register as registerDiagnose } from './lib/tool-ops.js'
import { register as registerFlows } from './lib/tool-flows.js'
import { registerRoutes } from './lib/settings-http.js'
import { registerSkills } from './lib/skill.js'
import { setCapabilityResolver, setDataReadResolver, setDataWriteResolver, setMetadataReadResolver } from './lib/client.js'
import { makeAnyCapabilityResolver, makeDataReadResolver, makeDataWriteResolver, makeMetadataReadResolver } from './lib/data-policy.js'
import { localizeTool, translate } from './lib/i18n.js'
import { directAccessReason } from './lib/permission.js'

export const name = 'dsh-d365-kit'

/** Tools are required; the HTTP carrier is looked up optionally via `ctx.get`. */
export const inject = ['tools']

/** Guards the route registration against the two attach paths colliding. */
let routesAttached = false

/**
 * Give the tools a context that still resolves host services.
 *
 * A Cordis context is a proxy: `get`, `effect` and `inject` are resolved by the
 * proxy rather than stored as own properties. Spreading it (`{ ...ctx }`) keeps
 * the data fields and drops exactly those methods, so a tool that later calls
 * `ctx.get('userQuestions')` dies with "ctx.get is not a function" before it
 * can ask anything. Inherit the context and override only `tools.register`.
 * @param ctx - the plugin context.
 * @param state - shared plugin state handed to `localizeTool`.
 * @returns the context every tool is registered with.
 */
export function toolContextFor(ctx, state) {
  const toolContext = Object.create(ctx)
  const tools = Object.create(ctx.tools)
  tools.register = (definition) => ctx.tools.register(localizeTool(definition, state))
  Object.defineProperty(toolContext, 'tools', {
    value: tools,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  return toolContext
}

/**
 * Install the tools and, when a web server is present, the settings routes.
 * @param ctx - host context.
 * @param config - the `config` block from cordis.patch.yml.
 */
export function apply(ctx, config = {}) {
  const state = { rawConfig: config ?? {}, locale: 'en' }

  // Every request consults the policy file: metadata reads, business-record
  // reads and writes are separate capabilities granted per environment.
  setMetadataReadResolver(makeMetadataReadResolver(() => state.rawConfig))
  setDataReadResolver(makeDataReadResolver(() => state.rawConfig))
  setDataWriteResolver(makeDataWriteResolver(() => state.rawConfig))
  setCapabilityResolver(makeAnyCapabilityResolver(() => state.rawConfig))

  // The permission contract belongs in the system prompt, not only in a tool
  // result: the model should not start down a hand-rolled path and discover the
  // gate afterwards. `systemPrompt` is optional, so a headless host still loads.
  const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    const disposeSection = systemPrompt.section({
      name: 'd365-kit.permissions',
      order: 40,
      text: () => translate('permission.promptRule', undefined, state.locale),
    })
    ctx.effect(() => disposeSection)
  }

  // Hard stop for the "just get a token yourself" path. The guard runs before
  // dispatch, so it refuses the call rather than leaving the model to notice the
  // rule in the prompt.
  if (ctx.tools && typeof ctx.tools.guard === 'function') {
    const disposeGuard = ctx.tools.guard((execution) => {
      const reason = directAccessReason(execution?.name, execution?.arguments)
      if (!reason) return undefined
      return { reason, info: { name: 'D365PermissionError', code: 'direct-access-blocked' } }
    })
    ctx.effect(() => disposeGuard)
  }

  const toolContext = toolContextFor(ctx, state)

  const disposers = [
    registerEnvironments(toolContext, state),
    registerMetadata(toolContext, state),
    registerLayers(toolContext, state),
    registerSync(toolContext, state),
    registerDiff(toolContext, state),
    registerWrite(toolContext, state),
    registerWorkflow(toolContext, state),
    registerPlugin(toolContext, state),
    registerMigrate(toolContext, state),
    registerCodeCheck(toolContext, state),
    registerRefs(toolContext, state),
    registerData(toolContext, state),
    registerDataWrite(toolContext, state),
    registerAccess(toolContext, state),
    registerDataSync(toolContext, state),
    registerInvoke(toolContext, state),
    registerDiagnose(toolContext, state),
    registerFlows(toolContext, state),
    registerContract(toolContext, state),
    registerReports(toolContext, state),
  ]

  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // A failed unregister must not block the remaining ones.
      }
    }
  })

  // The skills travel with the package: registering them here is what makes
  // installing the bundle enough, with no file to copy by hand.
  registerSkills(ctx)

  // Looked up rather than declared: a headless profile has no HTTP carrier and
  // must not keep the plugin inactive. The settings routes live on the
  // authenticated `/api` channel that `ctx.connection` owns.
  const attachRoutes = (host) => {
    if (routesAttached) return
    const connection = typeof host.get === 'function' ? host.get('connection') : undefined
    if (!connection) return
    // The write routes compare the browser Origin against this origin; without
    // it they refuse, which is the intended failure mode.
    let origin
    try {
      origin = typeof host.get === 'function' ? host.get('webServer')?.getOrigin?.() : undefined
    } catch {
      origin = undefined
    }
    routesAttached = true
    host.effect(() => {
      routesAttached = false
      return registerRoutes({ connection, origin }, state)
    })
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], attachRoutes)
  attachRoutes(ctx)
}
