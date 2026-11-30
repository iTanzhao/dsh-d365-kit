/**
 * Custom API planning: one deep insert to create, a constrained diff to update,
 * and the capability gate on execution.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { planCustomApiCreate, planCustomApiUpdate } from '../lib/customapi-actions.js'
import { executePlan } from '../lib/write-actions.js'

const ENV = {
  key: 'customapi-test',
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

function withFetch(routes) {
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.includes('/oauth2/v2.0/token')) {
      return new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    for (const [fragment, payload] of routes) {
      if (href.includes(fragment)) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
    }
    throw new Error(`unexpected request: ${href}`)
  }
  return () => { globalThis.fetch = original }
}

const SOLUTION = {
  value: [{
    solutionid: '22222222-2222-2222-2222-222222222222',
    uniquename: 'ContosoCustomizations',
    ismanaged: false,
    publisherid: { customizationprefix: 'new' },
  }],
}

const EMPTY = { value: [] }

test('create builds one CreateCustomAPI with deep-inserted parameters', async () => {
  const restore = withFetch([
    ['/solutions?', SOLUTION],
    ['/customapis?', EMPTY],
  ])
  try {
    const plan = await planCustomApiCreate(config(), ENV.key, {
      solutionUniqueName: 'ContosoCustomizations',
      customApi: {
        uniqueName: 'new_ApproveOrder',
        displayName: 'Approve order',
        bindingType: 'global',
        inputs: [
          { uniqueName: 'OrderId', type: 'string' },
          { uniqueName: 'Amount', type: 'decimal' },
        ],
        outputs: [{ uniqueName: 'Approved', type: 'boolean' }],
      },
    })
    assert.equal(plan.kind, 'customapi.create')
    assert.equal(plan.capability, 'customapi.create')
    assert.equal(plan.solutionTarget, 'ContosoCustomizations')
    assert.equal(plan.operations.length, 1)
    const [operation] = plan.operations
    assert.equal(operation.type, 'CreateCustomAPI')
    assert.equal(operation.body.uniquename, 'new_ApproveOrder')
    assert.equal(operation.body.bindingtype, 0)
    assert.equal(operation.body.CustomAPIRequestParameters.length, 2)
    assert.equal(operation.body.CustomAPIRequestParameters[0].name, 'new_ApproveOrder.OrderId')
    assert.equal(operation.body.CustomAPIRequestParameters[1].type, 2)
    assert.equal(operation.body.CustomAPIResponseProperties[0].name, 'new_ApproveOrder.Approved')
  } finally {
    restore()
  }
})

test('create refuses an existing unique name', async () => {
  const restore = withFetch([
    ['/solutions?', SOLUTION],
    ['/customapis?', { value: [{ customapiid: '1', uniquename: 'new_ApproveOrder' }] }],
  ])
  try {
    await assert.rejects(
      planCustomApiCreate(config(), ENV.key, {
        solutionUniqueName: 'ContosoCustomizations',
        customApi: { uniqueName: 'new_ApproveOrder' },
      }),
      (error) => error.code === 'customapi-exists',
    )
  } finally {
    restore()
  }
})

test('create refuses a name outside the publisher prefix', async () => {
  const restore = withFetch([['/solutions?', SOLUTION]])
  try {
    await assert.rejects(
      planCustomApiCreate(config(), ENV.key, {
        solutionUniqueName: 'ContosoCustomizations',
        customApi: { uniqueName: 'contoso_ApproveOrder' },
      }),
      (error) => error.code === 'customapi-prefix-mismatch',
    )
  } finally {
    restore()
  }
})

test('update refuses a managed Custom API', async () => {
  const restore = withFetch([['/customapis?', {
    value: [{ customapiid: '1', uniquename: 'new_ApproveOrder', ismanaged: true }],
  }]])
  try {
    await assert.rejects(
      planCustomApiUpdate(config(), ENV.key, {
        customApi: { uniqueName: 'new_ApproveOrder', displayName: 'X' },
      }),
      (error) => error.code === 'customapi-managed',
    )
  } finally {
    restore()
  }
})

test('update refuses changing an immutable binding', async () => {
  const restore = withFetch([['/customapis?', {
    value: [{
      customapiid: '1',
      uniquename: 'new_ApproveOrder',
      bindingtype: 1,
      boundentitylogicalname: 'account',
      ismanaged: false,
    }],
  }]])
  try {
    await assert.rejects(
      planCustomApiUpdate(config(), ENV.key, {
        customApi: { uniqueName: 'new_ApproveOrder', bindingType: 'global' },
      }),
      (error) => error.code === 'customapi-immutable-field',
    )
  } finally {
    restore()
  }
})

test('update diffs only the fields that change', async () => {
  const restore = withFetch([
    ['/customapis?', {
      value: [{
        customapiid: '1',
        uniquename: 'new_ApproveOrder',
        displayname: 'Old',
        description: 'Keep',
        isprivate: false,
        ismanaged: false,
      }],
    }],
    ['/customapirequestparameters?', EMPTY],
    ['/customapiresponseproperties?', EMPTY],
  ])
  try {
    const plan = await planCustomApiUpdate(config(), ENV.key, {
      customApi: { uniqueName: 'new_ApproveOrder', displayName: 'New', description: 'Keep' },
    })
    assert.equal(plan.operations.length, 1)
    assert.deepEqual(plan.operations[0].body, { displayname: 'New' })
  } finally {
    restore()
  }
})

test('update adds a parameter and refuses an immutable type change', async () => {
  const restore = withFetch([
    ['/customapis?', {
      value: [{ customapiid: '1', uniquename: 'new_ApproveOrder', ismanaged: false }],
    }],
    ['/customapirequestparameters?', {
      value: [{
        customapirequestparameterid: '33333333-3333-3333-3333-333333333333',
        uniquename: 'Count',
        type: 7,
        isoptional: false,
        displayname: 'Count',
      }],
    }],
    ['/customapiresponseproperties?', EMPTY],
  ])
  try {
    const plan = await planCustomApiUpdate(config(), ENV.key, {
      customApi: {
        uniqueName: 'new_ApproveOrder',
        inputs: [
          { uniqueName: 'Count', type: 'integer' },
          { uniqueName: 'Reason', type: 'string' },
        ],
      },
    })
    assert.equal(plan.operations.length, 1)
    assert.equal(plan.operations[0].type, 'CreateCustomAPIRequestParameter')
    assert.equal(plan.operations[0].body.uniquename, 'Reason')

    await assert.rejects(
      planCustomApiUpdate(config(), ENV.key, {
        customApi: { uniqueName: 'new_ApproveOrder', inputs: [{ uniqueName: 'Count', type: 'string' }] },
      }),
      (error) => error.code === 'customapi-parameter-immutable',
    )
  } finally {
    restore()
  }
})

test('re-describing a parameter does not require repeating its type', async () => {
  const restore = withFetch([
    ['/customapis?', {
      value: [{ customapiid: '1', uniquename: 'new_ApproveOrder', ismanaged: false }],
    }],
    ['/customapirequestparameters?', {
      value: [{
        customapirequestparameterid: '33333333-3333-3333-3333-333333333333',
        uniquename: 'Count',
        type: 7,
        isoptional: false,
        displayname: 'Count',
      }],
    }],
    ['/customapiresponseproperties?', EMPTY],
  ])
  try {
    const plan = await planCustomApiUpdate(config(), ENV.key, {
      customApi: { uniqueName: 'new_ApproveOrder', inputs: [{ uniqueName: 'Count', displayName: 'Line count' }] },
    })
    assert.equal(plan.operations.length, 1)
    assert.equal(plan.operations[0].type, 'UpdateCustomAPIRequestParameter')
    assert.deepEqual(plan.operations[0].body, { displayname: 'Line count' })
  } finally {
    restore()
  }
})

test('executing a Custom API plan needs its capability, with permission metadata', async () => {
  const plan = {
    id: '00000000-0000-0000-0000-000000000000',
    envKey: ENV.key,
    envUrl: ENV.url,
    kind: 'customapi.create',
    capability: 'customapi.create',
    solutionTarget: 'ContosoCustomizations',
    operations: [{ type: 'CreateCustomAPI', body: { uniquename: 'new_ApproveOrder' } }],
    status: 'pending',
  }
  await assert.rejects(
    executePlan(config(), plan, undefined),
    (error) => {
      assert.equal(error.code, 'not-allowed')
      assert.equal(error.permission?.capability, 'customapi.create')
      return true
    },
  )
})
