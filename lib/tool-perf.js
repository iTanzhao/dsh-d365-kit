/**
 * Implementation behind `d365_diagnose` (the `perf-*` actions) — where the time
 * goes.
 *
 * The `trace-*` actions answer "what failed"; this answers "what is slow, by
 * how much, and since when". Both read the same table; the difference is
 * aggregation, which the server cannot do on a memo column but the client can.
 */
import { loadConfig } from './config.js'
import { D365Error } from './errors.js'
import { t } from './i18n.js'
import { isPermissionDenied, permissionDenialReport } from './permission.js'
import { makeClient, mapEnvironments, pickEnvironments, writeArtifact } from './runtime.js'
import { assertRows, formatMs, readSlowRows, renderHotspots, renderSlowest, renderTrend } from './perf.js'

const ACTIONS = ['hotspots', 'slowest', 'trend']

export async function run(state, args = {}, exec) {
  const config = await loadConfig(state.rawConfig)
  const action = args.action
  if (!ACTIONS.includes(action)) {
    throw new D365Error(`Unknown action: ${action}`, { code: 'bad-action', i18nKey: 'perf.unknownAction', i18nParams: { action }, hintKey: 'perf.allowedActions', hintParams: { values: ACTIONS.join(' / ') } })
  }
  const envs = pickEnvironments(config, args)
  // Slot per environment: the workers finish in any order, the report must not.
  const sections = new Array(envs.length)
  const artifact = { action, args, environments: {} }

  await mapEnvironments(envs, async (env, index) => {
    try {
      const client = makeClient(env, config)
      const sample = await readSlowRows(client, args, exec?.signal)
      const rendered = action === 'hotspots'
        ? renderHotspots(env.key, sample, args)
        : action === 'slowest'
          ? renderSlowest(env.key, sample, args)
          : renderTrend(env.key, sample, args)
      assertRows(sample.rows, sample.level)
      artifact.environments[env.key] = {
        hours: sample.hours,
        entity: args.entity,
        filter: sample.filter,
        traceLevel: sample.level ?? null,
        sampled: sample.rows.length,
        capped: sample.capped,
        result: rendered.groups ?? rendered.rows,
      }
      sections[index] = rendered.text
    } catch (error) {
      if (isPermissionDenied(error)) {
        sections[index] = permissionDenialReport(error, { environment: env.key })
        return
      }
      sections[index] = [
        t('perf.analysisFailed', { environment: env.key }),
        `- ${error?.message ?? String(error)}`,
        error?.hint ? `- ${t('perf.suggestion')}: ${error.hint}` : '',
      ].filter(Boolean).join('\n')
    }
  })

  const file = await writeArtifact(config, `perf-${action}`, artifact)
  return { schemaVersion: 1, text: `${sections.filter(Boolean).join('\n\n')}\n\nFull result: ${file}`, artifactPath: file }
}

export { formatMs }
