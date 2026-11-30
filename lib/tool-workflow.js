/**
 * `d365_workflow_write` — classic workflows, actions and business rules.
 *
 * Scope is deliberately small: rename / re-describe an unmanaged definition,
 * activate or deactivate it, and invoke a custom action. The XAML, scope and
 * mode stay in the designer. Every write is planned first and executed only
 * after a person confirms in the chat.
 */
import { loadConfig } from './config.js'
import { D365Error } from './errors.js'
import { busyError, checkEnvironmentIdle } from './preflight.js'
import { CAPABILITIES, allows, readPolicy } from './write-policy.js'
import { deletePlan, listPlans } from './write-store.js'
import { DataverseClient } from './client.js'
import { askSurfaceOf, askUser } from './confirm.js'
import { executePlan, savePlan } from './write-actions.js'
import {
  planWorkflowInvokeAction,
  planWorkflowSetState,
  planWorkflowUpdate,
} from './workflow-actions.js'
import { t } from './i18n.js'

const APPROVE = () => t('write.approve')
const CANCEL = () => t('write.cancel')
const CONFIRM_ID = 'd365-workflow-confirm'

const ACTIONS = [
  'plan-update',
  'plan-setstate',
  'plan-invoke-action',
  'list',
  'execute',
  'cancel',
]

export const definition = {
  name: 'd365_workflow_write',
  description:
    'Prepare and execute classic workflow, action and business-rule changes: rename or re-describe an unmanaged, inactive definition, '
    + 'activate or deactivate it, and invoke a custom action. plan-* actions only create a plan; execute requires human approval and the '
    + 'configured capability (workflow.write, or message.invoke plus data.write for an action). '
    + 'XAML, scope and mode are not writable here; use d365_flows for cloud flows and d365_metadata_write for metadata.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ACTIONS,
        description:
          'plan-update renames or re-describes; plan-setstate activates or deactivates; plan-invoke-action calls a custom action; '
          + 'list, execute and cancel manage plans. Defaults to list.',
      },
      environment: { type: 'string', description: 'Target environment key such as dev.' },
      workflow: {
        type: 'string',
        description: 'Workflow, action or business-rule name for plan-update/plan-setstate; use workflowId when the name is not unique.',
      },
      workflowId: {
        type: 'string',
        description: 'Workflow GUID for plan-update/plan-setstate; preferred when two definitions share a name.',
      },
      name: {
        type: 'string',
        description: 'For plan-update: new display name. Omit to leave the name unchanged.',
      },
      description: {
        type: 'string',
        description: 'For plan-update: new description. Omit to leave it unchanged; an empty string clears it.',
      },
      state: {
        type: 'string',
        enum: ['active', 'inactive'],
        description: 'For plan-setstate: target state. Managed workflows are not filtered by this tool.',
      },
      actionName: {
        type: 'string',
        description: 'For plan-invoke-action: unique name of the custom action, such as contoso_DoSomething.',
      },
      entity: {
        type: 'string',
        description: 'For plan-invoke-action: record collection name such as accounts, for a bound action.',
      },
      recordId: {
        type: 'string',
        description: 'For plan-invoke-action: record GUID; required with entity.',
      },
      parameters: {
        type: 'object',
        description: 'For plan-invoke-action: request body passed to the action, as a plain object.',
      },
      rationale: { type: 'string', description: 'Reason for the change, recorded in the plan and change ledger.' },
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

const VERBS = {
  UpdateWorkflow: '~',
  SetWorkflowState: '◐',
  InvokeAction: '→',
}

function clean(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
}

function renderPlan(plan) {
  const lines = [t('write.planCreated', { id: plan.id })]
  lines.push(t('write.environment', { key: plan.envKey, url: plan.envUrl }))
  lines.push(t('write.target', { target: plan.target }))
  lines.push(t('write.operations', {
    count: plan.operations.length,
    skipped: plan.skipped?.length ? t('write.skippedCount', { count: plan.skipped.length }) : '',
  }))
  lines.push('')
  for (const operation of plan.operations) {
    lines.push(`${VERBS[operation.type] ?? '·'} ${clean(operation.summary ?? operation.type)}`)
  }
  for (const skip of plan.skipped ?? []) {
    lines.push(t('write.skipReason', { name: skip.name ?? '', reason: skip.reason ?? '' }))
  }
  lines.push('')
  lines.push(t('write.nothingWritten'))
  return lines.join('\n')
}

function describeForConfirmation(plan) {
  const lines = [t('write.environment', { key: plan.envKey, url: plan.envUrl })]
  lines.push(t('write.target', { target: plan.target }))
  lines.push(t('write.operationCount', { count: plan.operations.length }))
  for (const operation of plan.operations.slice(0, 10)) {
    lines.push(`${VERBS[operation.type] ?? '·'} ${clean(operation.summary ?? operation.type)}`)
  }
  if (plan.operations.length > 10) lines.push(t('write.moreOperations', { count: plan.operations.length - 10 }))
  lines.push('', t('write.approvalWarning'))
  return lines.join('\n')
}

function renderExecuted(plan, result) {
  const lines = [t('write.executed', { id: plan.id, succeeded: result.results.length, failed: result.failures.length })]
  for (const failure of result.failures) {
    lines.push('')
    lines.push(`! ${clean(failure.operation?.summary ?? failure.operation?.type ?? t('write.operation'))}：${failure.error}`)
  }
  lines.push('', t('write.noPublish'))
  if (result.ledger) lines.push(t('write.ledger', { file: result.ledger }))
  return lines.join('\n')
}

function requireCapabilities(policy, envKey, capabilities) {
  for (const capability of capabilities) {
    if (allows(policy, envKey, capability)) continue
    throw new D365Error(
      t('write.capabilityDenied', { environment: envKey, capability }),
      {
        code: capability === 'data.read' ? 'data-read-forbidden' : 'capability-forbidden',
        permission: { environment: envKey, capability },
        hintKey: 'write.capabilityHint',
        hintParams: { environment: envKey, capability },
      },
    )
  }
}

async function finishPlan(config, plan, emptyText) {
  if (!plan.operations.length) return { text: emptyText }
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

        // A workflow plan carries the capabilities its operations need; action
        // invocation needs both message.invoke and the data.write floor.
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
        await deletePlan(config, plan.id)
        return { text: renderExecuted(plan, result) }
      }

      const envKey = String(args.environment ?? '').trim()
      if (!envKey) {
        throw new D365Error('environment is required', {
          i18nKey: 'write.environmentRequired',
          hintKey: 'write.available',
          hintParams: { values: Object.keys(config.environments).join(', ') },
        })
      }

      if (action === 'plan-update' || action === 'plan-setstate') {
        requireCapabilities(policy, envKey, ['workflow.write'])
        const plan = action === 'plan-update'
          ? await planWorkflowUpdate(config, envKey, {
            workflow: args.workflow,
            workflowId: args.workflowId,
            name: args.name,
            description: args.description,
            requestedBy: args.requestedBy ?? 'agent',
            rationale: args.rationale,
          }, exec?.signal)
          : await planWorkflowSetState(config, envKey, {
            workflow: args.workflow,
            workflowId: args.workflowId,
            state: args.state,
            requestedBy: args.requestedBy ?? 'agent',
            rationale: args.rationale,
          }, exec?.signal)
        if (action === 'plan-update') {
          return finishPlan(config, plan, t('workflow.noChanges', { name: plan.target }))
        }
        return finishPlan(config, plan, plan.skipped?.[0]?.reason ?? t('workflow.noChanges', { name: plan.target }))
      }

      if (action === 'plan-invoke-action') {
        requireCapabilities(policy, envKey, ['message.invoke', 'data.write'])
        const plan = await planWorkflowInvokeAction(config, envKey, {
          actionName: args.actionName,
          entity: args.entity,
          recordId: args.recordId,
          parameters: args.parameters,
          requestedBy: args.requestedBy ?? 'agent',
          rationale: args.rationale,
        }, exec?.signal)
        return finishPlan(config, plan, t('workflow.invokeNoOperations'))
      }

      throw new D365Error(`Unknown action: ${action}`, {
        i18nKey: 'write.unknownAction',
        i18nParams: { action },
        hintKey: 'write.available',
        hintParams: { values: ACTIONS.join(' / ') },
      })
    },
    presentCall(args = {}) {
      return { card: 'generic', title: t('workflow.toolTitle', { action: args.action ?? 'list' }), kind: 'other', rawInput: args }
    },
  })
}
