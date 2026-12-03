/**
 * `d365_plugin_write` — replace an existing plug-in assembly's DLL bytes.
 *
 * Registration (types, steps, images) is out of scope on purpose: only an
 * existing assembly's content is replaced, and every registered row stays
 * untouched. A missing assembly is a refusal that points at manual registration
 * rather than a half-registered create.
 */
import { loadConfig } from './config.js'
import { D365Error } from './errors.js'
import { busyError, checkEnvironmentIdle } from './preflight.js'
import { CAPABILITIES, allows, readPolicy } from './write-policy.js'
import { deletePlan, listPlans } from './write-store.js'
import { DataverseClient } from './client.js'
import { askSurfaceOf, askUser } from './confirm.js'
import { executePlan, savePlan } from './write-actions.js'
import { countAssemblyParts, planPluginAssemblyUpdate } from './plugin-actions.js'
import { t } from './i18n.js'

const APPROVE = () => t('write.approve')
const CANCEL = () => t('write.cancel')
const CONFIRM_ID = 'd365-plugin-confirm'

const ACTIONS = ['plan-update-assembly', 'list', 'execute', 'cancel']

export const definition = {
  name: 'd365_plugin_write',
  description:
    'Replace the DLL of an existing, unmanaged plug-in assembly. The binary is updated in place; registered plug-in types, steps and '
    + 'images are never created, changed or deleted, and new registrations stay manual. plan-update-assembly only creates a plan; '
    + 'execute requires human approval and the configured capability (plugin.write). A missing assembly is refused instead of created.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description:
          'plan-update-assembly prepares a binary update; list, execute and cancel manage plans. Defaults to list.',
      },
      environment: { type: 'string', description: 'Target environment key such as dev.' },
      assembly: {
        type: 'string',
        description: 'Unique name of the existing plug-in assembly to update, such as Contoso.Plugins.',
      },
      dllPath: {
        type: 'string',
        description: 'Absolute path to the compiled DLL. The file content is what the plan carries and what execute sends.',
      },
      version: {
        type: 'string',
        description: 'Optional new version in four-part form (1.2.3.4). Omit to keep the assembly version unchanged.',
      },
      rationale: { type: 'string', description: 'Reason for the update, recorded in the plan and change ledger.' },
      planId: { type: 'string', description: 'For execute/cancel: target plan id.' },
      force: {
        type: 'boolean',
        description: 'For execute: skip the "publishing/importing" preflight. Use only after verifying that record is stale.',
      },
    },
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: { text: { type: 'string' } },
    },
    render(_args, value) {
      return [{ type: 'text', text: value?.text ?? '' }]
    },
  },
}

const VERBS = { UpdatePluginAssembly: '↻' }

function clean(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
}

function operationOf(plan) {
  return plan.operations?.[0] ?? {}
}

function renderPlan(plan) {
  const operation = operationOf(plan)
  const lines = [t('write.planCreated', { id: plan.id })]
  lines.push(t('write.environment', { key: plan.envKey, url: plan.envUrl }))
  lines.push(t('write.target', { target: plan.target }))
  lines.push(t('plugin.assemblyLine', { name: operation.name }))
  lines.push(t('plugin.versionLine', { version: operation.versionLabel ?? operation.fromVersion ?? '' }))
  lines.push(t('plugin.fileLine', { size: operation.size, hash: String(operation.sha256 ?? '').slice(0, 16) }))
  lines.push(t('plugin.countsLine', { types: plan.counts?.types ?? 0, steps: plan.counts?.steps ?? 0 }))
  lines.push('')
  for (const op of plan.operations) lines.push(`${VERBS[op.type] ?? '·'} ${clean(op.summary ?? op.type)}`)
  lines.push('', t('plugin.noSteps'))
  lines.push('', t('write.nothingWritten'))
  return lines.join('\n')
}

function describeForConfirmation(plan) {
  const operation = operationOf(plan)
  const lines = [t('write.environment', { key: plan.envKey, url: plan.envUrl })]
  lines.push(t('plugin.assemblyLine', { name: operation.name }))
  lines.push(t('plugin.versionLine', { version: operation.versionLabel ?? operation.fromVersion ?? '' }))
  lines.push(t('plugin.fileLine', { size: operation.size, hash: String(operation.sha256 ?? '').slice(0, 16) }))
  lines.push(t('plugin.countsLine', { types: plan.counts?.types ?? 0, steps: plan.counts?.steps ?? 0 }))
  lines.push(t('plugin.noSteps'))
  lines.push('', t('write.approvalWarning'))
  return lines.join('\n')
}

function renderExecuted(plan, result, after) {
  const lines = [t('write.executed', { id: plan.id, succeeded: result.results.length, failed: result.failures.length })]
  for (const failure of result.failures) {
    lines.push('')
    lines.push(`! ${clean(failure.operation?.summary ?? failure.operation?.type ?? t('write.operation'))}：${failure.error}`)
  }
  const operation = operationOf(plan)
  if (!result.failures.length) {
    lines.push('', t('plugin.executedLine', { name: operation.name, version: operation.versionLabel ?? operation.fromVersion ?? '' }))
  }
  if (after) {
    const before = plan.counts ?? {}
    const unchanged = before.types === after.types && before.steps === after.steps
    lines.push(unchanged
      ? t('plugin.afterLine', { types: after.types, steps: after.steps })
      : t('plugin.afterChanged', { typesBefore: before.types, stepsBefore: before.steps, types: after.types, steps: after.steps }))
  }
  lines.push('', t('plugin.noPublish'))
  if (result.ledger) lines.push(t('write.ledger', { file: result.ledger }))
  return lines.join('\n')
}

function requireCapabilities(policy, envKey, capabilities) {
  for (const capability of capabilities) {
    if (allows(policy, envKey, capability)) continue
    throw new D365Error(
      t('write.capabilityDenied', { environment: envKey, capability }),
      {
        code: 'capability-forbidden',
        permission: { environment: envKey, capability },
        hintKey: 'write.capabilityHint',
        hintParams: { environment: envKey, capability },
      },
    )
  }
}

async function finishPlan(config, plan) {
  const saved = await savePlan(config, plan)
  return { text: renderPlan(saved) }
}

export function register(ctx, state) {
  return ctx.tools.register({
    ...definition,
    async execute(args = {}, exec) {
      const config = await loadConfig(state.rawConfig)
      const action = args.action ?? 'list'
      const policy = await readPolicy(config.configFile)

      if (action === 'list') {
        const plans = await listPlans(config)
        if (!plans.length) return { text: t('write.noPlans') }
        const pending = plans.filter((plan) => (plan.status ?? 'pending') === 'pending')
        const lines = [t('write.pending', {
          count: pending.length,
          extra: plans.length > pending.length ? t('write.pendingExtra', { count: plans.length - pending.length }) : '',
        }), '']
        for (const plan of plans) {
          lines.push(`- ${plan.id}(${plan.envKey}, ${CAPABILITIES[plan.capability]?.label ?? plan.kind}, ${plan.operations.length} operations)${plan.title ?? ''}`)
        }
        lines.push('', t('write.executeHint'))
        return { text: lines.join('\n') }
      }

      if (action === 'cancel') {
        const id = String(args.planId ?? '').trim()
        if (!id) throw new D365Error('cancel requires planId', { code: 'missing-plan', i18nKey: 'write.cancelRequires' })
        const removed = await deletePlan(config, id)
        return { text: removed ? t('write.cancelled', { id }) : t('write.planMissingText', { id }) }
      }

      if (action === 'execute') {
        const id = String(args.planId ?? '').trim()
        if (!id) throw new D365Error('execute requires planId', { code: 'missing-plan', i18nKey: 'write.executeRequires', hintKey: 'write.executeHintKey' })
        const plan = (await listPlans(config)).find((item) => item.id === id)
        if (!plan) throw new D365Error(`Plan not found: ${id}`, { i18nKey: 'write.planMissing', i18nParams: { id }, hintKey: 'write.planMissingHint' })
        if (plan.status !== 'pending') {
          throw new D365Error(`Plan ${plan.id} is not pending`, { code: 'plan-not-pending', hintKey: 'write.planNotPendingHint' })
        }

        requireCapabilities(policy, plan.envKey, plan.requiredCapabilities ?? [plan.capability])

        const userQuestions = askSurfaceOf(ctx)
        if (!userQuestions) {
          throw new D365Error('No confirmation UI is available in this session', { code: 'approval-required', i18nKey: 'write.noConfirmation', hintKey: 'write.noConfirmationHint' })
        }
        if (!exec?.agent) {
          throw new D365Error('execute requires an interactive session', { i18nKey: 'write.interactiveRequired', hintKey: 'write.interactiveHint' })
        }

        const env = config.environments[plan.envKey]
        const probe = new DataverseClient(env, { timeoutMs: config.timeoutMs })
        const preflight = await checkEnvironmentIdle(probe, {
          windowMinutes: config.busyWindowMinutes,
          signal: exec.signal,
        })
        if (preflight.busy && args.force !== true) throw busyError(plan.envKey, preflight)
        const busyNote = preflight.stale?.length
          ? t('write.stalePending', { count: preflight.stale.length })
          : ''

        const answer = await askUser(ctx, {
          questions: [{
            id: CONFIRM_ID,
            header: t('write.confirmHeader', { environment: plan.envKey }),
            question: t('write.confirmQuestion', { count: plan.operations.length, environment: plan.envKey }),
            detail: [describeForConfirmation(plan), busyNote].filter(Boolean).join('\n\n'),
            options: [
              { label: APPROVE(), description: t('write.approveDescription') },
              { label: CANCEL(), description: t('write.cancelDescription') },
            ],
          }],
          agent: exec.agent,
          ...(exec.signal ? { signal: exec.signal } : {}),
          wait: { callId: exec.callId },
        })

        const chosen = answer?.answers?.find((item) => item.id === CONFIRM_ID)?.selected?.[0]
        if (chosen !== APPROVE()) return { text: t('write.notExecuted', { id: plan.id }) }

        const result = await executePlan(config, plan, exec.signal, { force: args.force === true })
        let after
        try {
          const client = new DataverseClient(env, { timeoutMs: config.timeoutMs })
          after = await countAssemblyParts(client, operationOf(plan).assemblyId, exec.signal)
        } catch {
          after = undefined
        }
        await deletePlan(config, plan.id)
        return { text: renderExecuted(plan, result, after) }
      }

      const envKey = String(args.environment ?? '').trim()
      if (!envKey) {
        throw new D365Error('environment is required', {
          i18nKey: 'write.environmentRequired',
          hintKey: 'write.available',
          hintParams: { values: Object.keys(config.environments).join(', ') },
        })
      }

      if (action === 'plan-update-assembly') {
        requireCapabilities(policy, envKey, ['plugin.write'])
        const plan = await planPluginAssemblyUpdate(config, envKey, {
          assembly: args.assembly,
          dllPath: args.dllPath,
          version: args.version,
          requestedBy: args.requestedBy ?? 'agent',
          rationale: args.rationale,
        }, exec?.signal)
        return finishPlan(config, plan)
      }

      throw new D365Error(`Unknown action: ${action}`, {
        i18nKey: 'write.unknownAction',
        i18nParams: { action },
        hintKey: 'write.available',
        hintParams: { values: ACTIONS.join(' / ') },
      })
    },
    presentCall(args = {}) {
      return { card: 'generic', title: t('plugin.toolTitle', { action: args.action ?? 'list' }), kind: 'other', rawInput: args }
    },
  })
}
