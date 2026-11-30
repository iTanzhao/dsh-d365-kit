/**
 * Classic workflow planning: rename, activate/deactivate and action invocation,
 * including the unmanaged / inactive guard rails.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { executePlan } from '../lib/write-actions.js'
import {
  planWorkflowInvokeAction,
  planWorkflowSetState,
  planWorkflowUpdate,
} from '../lib/workflow-actions.js'

const RECORD_ID = '33333333-3333-3333-3333-333333333333'
const ENV = {
  key: 'workflow-test',
  url: 'https://contoso.crm5.dynamics.com',
  tenantId: 'tenant',
  clientId: 'client',
  clientSecret: 'secret',
}

function config(overrides = {}) {
  return {
    environments: { [ENV.key]: ENV },
    timeoutMs: 5000,
    ...overrides,
  }
}

function json(payload) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** `handler(href)` returns the payload for a metadata request. */
function withFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.includes('/oauth2/v2.0/token')) {
      return json({ access_token: 'token', expires_in: 3600 })
    }
    return json(handler(href))
  }
  return () => { globalThis.fetch = original }
}

function definition(overrides = {}) {
  return {
    workflowid: '11111111-1111-1111-1111-111111111111',
    name: 'Contoso Approval',
    description: 'old description',
    statecode: 0,
    statuscode: 1,
    category: 0,
    type: 1,
    ismanaged: false,
    ...overrides,
  }
}

function activation(statecode = 0, overrides = {}) {
  return {
    workflowid: '22222222-2222-2222-2222-222222222222',
    statecode,
    statuscode: statecode === 1 ? 2 : 1,
    type: 2,
    ismanaged: false,
    ...overrides,
  }
}

test('renaming a draft, unmanaged workflow plans only the changed fields', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [activation(0)] }
    return { value: [definition()] }
  })
  try {
    const plan = await planWorkflowUpdate(config(), ENV.key, {
      workflow: 'Contoso Approval',
      name: 'Contoso Approval v2',
      description: 'old description',
    })
    assert.equal(plan.capability, 'workflow.write')
    assert.equal(plan.operations.length, 1)
    assert.equal(plan.operations[0].type, 'UpdateWorkflow')
    assert.deepEqual(plan.operations[0].changes, { name: 'Contoso Approval v2' })
  } finally {
    restore()
  }
})

test('a managed workflow cannot be renamed', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [activation(0)] }
    return { value: [definition({ ismanaged: true })] }
  })
  try {
    await assert.rejects(
      planWorkflowUpdate(config(), ENV.key, { workflow: 'Contoso Approval', name: 'X' }),
      (error) => error.code === 'workflow-unmanaged-required',
    )
  } finally {
    restore()
  }
})

test('an activated workflow cannot be renamed', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [activation(1)] }
    return { value: [definition()] }
  })
  try {
    await assert.rejects(
      planWorkflowUpdate(config(), ENV.key, { workflow: 'Contoso Approval', name: 'X' }),
      (error) => error.code === 'workflow-not-draft',
    )
  } finally {
    restore()
  }
})

test('activating a managed workflow plans the activation row', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [activation(0, { ismanaged: true })] }
    return { value: [definition({ ismanaged: true })] }
  })
  try {
    const plan = await planWorkflowSetState(config(), ENV.key, {
      workflow: 'Contoso Approval',
      state: 'active',
    })
    assert.equal(plan.operations[0].type, 'SetWorkflowState')
    assert.equal(plan.operations[0].workflowId, activation().workflowid)
    assert.equal(plan.operations[0].statecode, 1)
    assert.equal(plan.operations[0].statuscode, 2)
  } finally {
    restore()
  }
})

test('a workflow that is already active is skipped, not patched', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [activation(1)] }
    return { value: [definition()] }
  })
  try {
    const plan = await planWorkflowSetState(config(), ENV.key, {
      workflow: 'Contoso Approval',
      state: 'active',
    })
    assert.equal(plan.operations.length, 0)
    assert.equal(plan.skipped.length, 1)
  } finally {
    restore()
  }
})

test('a definition without an activation row cannot be started or stopped', async () => {
  const restore = withFetch((href) => {
    if (href.includes('_parentworkflowid_value')) return { value: [] }
    return { value: [definition()] }
  })
  try {
    await assert.rejects(
      planWorkflowSetState(config(), ENV.key, { workflow: 'Contoso Approval', state: 'inactive' }),
      (error) => error.code === 'workflow-activation-missing',
    )
  } finally {
    restore()
  }
})

test('an unbound action is invoked by its unique name', async () => {
  const restore = withFetch(() => ({ value: [{ workflowid: RECORD_ID, uniquename: 'contoso_DoSomething', category: 3 }] }))
  try {
    const plan = await planWorkflowInvokeAction(config(), ENV.key, {
      actionName: 'contoso_DoSomething',
      parameters: { Amount: 10 },
    })
    assert.equal(plan.capability, 'message.invoke')
    assert.deepEqual(plan.requiredCapabilities, ['message.invoke', 'data.write'])
    assert.equal(plan.operations[0].path, 'contoso_DoSomething')
    assert.deepEqual(plan.operations[0].body, { Amount: 10 })
  } finally {
    restore()
  }
})

test('a bound action carries the record in its path', async () => {
  const restore = withFetch(() => ({ value: [{ workflowid: RECORD_ID, uniquename: 'contoso_DoSomething', category: 3 }] }))
  try {
    const plan = await planWorkflowInvokeAction(config(), ENV.key, {
      actionName: 'contoso_DoSomething',
      entity: 'accounts',
      recordId: '44444444-4444-4444-4444-444444444444',
    })
    assert.equal(
      plan.operations[0].path,
      'accounts(44444444-4444-4444-4444-444444444444)/Microsoft.Dynamics.CRM.contoso_DoSomething',
    )
  } finally {
    restore()
  }
})

test('an unknown action is refused while planning', async () => {
  const restore = withFetch(() => ({ value: [] }))
  try {
    await assert.rejects(
      planWorkflowInvokeAction(config(), ENV.key, { actionName: 'contoso_Missing' }),
      (error) => error.code === 'action-not-found',
    )
  } finally {
    restore()
  }
})

test('executing a workflow plan needs workflow.write, with permission metadata', async () => {
  const plan = {
    id: '00000000-0000-0000-0000-000000000000',
    envKey: ENV.key,
    envUrl: ENV.url,
    kind: 'workflow.update',
    capability: 'workflow.write',
    operations: [{ type: 'UpdateWorkflow', workflowId: RECORD_ID, changes: { name: 'X' } }],
    status: 'pending',
  }
  await assert.rejects(
    executePlan(config(), plan, undefined),
    (error) => {
      assert.equal(error.code, 'not-allowed')
      assert.equal(error.permission?.capability, 'workflow.write')
      return true
    },
  )
})
