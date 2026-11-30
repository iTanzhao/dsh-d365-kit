/**
 * Solution planning: create/update unmanaged solutions, and the permission
 * gate that stops a plan before it reaches Dataverse.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { planSolutionCreate, planSolutionUpdate, planOptionAdd, executePlan } from '../lib/write-actions.js'
import { bindSolution } from '../lib/tool-write.js'

const ENV = {
  key: 'solution-test',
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

/** Answer the OAuth POST and the two metadata reads the planners make. */
function withFetch(routes) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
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

const PUBLISHER = {
  value: [{ publisherid: '11111111-1111-1111-1111-111111111111', uniquename: 'Contoso', customizationprefix: 'new' }],
}

test('creating a solution produces one CreateSolution operation bound to the publisher', async () => {
  const restore = withFetch([['/solutions?', { value: [] }], ['/publishers?', PUBLISHER]])
  try {
    const plan = await planSolutionCreate(config(), ENV.key, {
      solution: 'ContosoCustomizations',
      friendlyName: 'Contoso Customizations',
      publisher: 'Contoso',
      version: '1.2.0.0',
    })
    assert.equal(plan.capability, 'solution.create')
    assert.equal(plan.operations.length, 1)
    const [operation] = plan.operations
    assert.equal(operation.type, 'CreateSolution')
    assert.equal(operation.uniquename, 'ContosoCustomizations')
    assert.equal(operation.friendlyname, 'Contoso Customizations')
    assert.equal(operation.version, '1.2.0.0')
    assert.equal(operation.publisherId, '11111111-1111-1111-1111-111111111111')
  } finally {
    restore()
  }
})

test('creating a solution that already exists is refused', async () => {
  const restore = withFetch([
    ['/solutions?', { value: [{ solutionid: 'id', uniquename: 'ContosoCustomizations', ismanaged: false }] }],
    ['/publishers?', PUBLISHER],
  ])
  try {
    await assert.rejects(
      planSolutionCreate(config(), ENV.key, { solution: 'ContosoCustomizations', publisher: 'Contoso' }),
      (error) => error.code === 'solution-exists',
    )
  } finally {
    restore()
  }
})

test('creating a managed solution is refused before any request', async () => {
  await assert.rejects(
    planSolutionCreate(config(), ENV.key, { solution: 'ContosoCustomizations', publisher: 'Contoso', managed: true }),
    (error) => error.code === 'managed-solution',
  )
})

test('an invalid name or version is refused while planning', async () => {
  await assert.rejects(
    planSolutionCreate(config(), ENV.key, { solution: '1bad', publisher: 'Contoso' }),
    (error) => error.code === 'invalid-solution-name',
  )
  await assert.rejects(
    planSolutionCreate(config(), ENV.key, { solution: 'ContosoCustomizations', publisher: 'Contoso', version: '1.0' }),
    (error) => error.code === 'invalid-solution-version',
  )
})

test('updating a solution only carries the fields that differ', async () => {
  const restore = withFetch([['/solutions?', {
    value: [{
      solutionid: '22222222-2222-2222-2222-222222222222',
      uniquename: 'ContosoCustomizations',
      friendlyname: 'Contoso',
      version: '1.0.0.0',
      description: 'old',
      ismanaged: false,
    }],
  }]])
  try {
    const plan = await planSolutionUpdate(config(), ENV.key, {
      solution: 'ContosoCustomizations',
      friendlyName: 'Contoso Customizations',
      version: '1.0.0.0',
    })
    assert.equal(plan.capability, 'solution.update')
    assert.deepEqual(plan.operations[0].body, { friendlyname: 'Contoso Customizations' })
    assert.equal(plan.operations[0].type, 'UpdateSolution')
  } finally {
    restore()
  }
})

test('updating a managed solution is refused', async () => {
  const restore = withFetch([['/solutions?', {
    value: [{ solutionid: 'id', uniquename: 'Managed', version: '1.0.0.0', ismanaged: true }],
  }]])
  try {
    await assert.rejects(
      planSolutionUpdate(config(), ENV.key, { solution: 'Managed', friendlyName: 'X' }),
      (error) => error.code === 'managed-solution',
    )
  } finally {
    restore()
  }
})

test('a plan with nothing to change does not require or keep a solution', () => {
  const plan = { operations: [], solutionTarget: 'ContosoCustomizations' }
  bindSolution(plan, undefined, { solutionHint: 'ContosoCustomizations' })
  assert.equal(plan.solutionTarget, undefined)
})

test('a changing metadata plan without a solution is refused', () => {
  const plan = { operations: [{ type: 'InsertOptionValue' }] }
  assert.throws(
    () => bindSolution(plan, undefined, { solutionHint: 'ContosoCustomizations' }),
    (error) => error.code === 'solution-required' && /ContosoCustomizations/.test(error.message),
  )
})

test('a metadata plan refuses a managed solution', async () => {
  const restore = withFetch([['/solutions?', {
    value: [{ uniquename: 'Managed', ismanaged: true }],
  }]])
  try {
    await assert.rejects(
      planOptionAdd(config(), ENV.key, {
        optionSetName: 'contoso_tax',
        labels: ['1|One'],
        solutionUniqueName: 'Managed',
      }),
      (error) => error.code === 'managed-solution',
    )
  } finally {
    restore()
  }
})

test('a metadata plan writes the chosen solution onto every operation', async () => {
  const restore = withFetch([
    ['/solutions?', { value: [{ uniquename: 'ContosoCustomizations', ismanaged: false }] }],
    ['/GlobalOptionSets(', {
      Name: 'contoso_tax',
      Options: [{ Value: 1, Label: { UserLocalizedLabel: { Label: 'Existing' } } }],
    }],
  ])
  try {
    const plan = await planOptionAdd(config(), ENV.key, {
      optionSetName: 'contoso_tax',
      labels: ['2|Two'],
      solutionUniqueName: 'ContosoCustomizations',
    })
    assert.equal(plan.operations[0].solutionUniqueName, 'ContosoCustomizations')
  } finally {
    restore()
  }
})

test('executing a solution plan needs solution.create, with permission metadata', async () => {
  const plan = {
    id: '00000000-0000-0000-0000-000000000000',
    envKey: ENV.key,
    envUrl: ENV.url,
    kind: 'solution.create',
    capability: 'solution.create',
    operations: [{ type: 'CreateSolution', uniquename: 'ContosoCustomizations' }],
    status: 'pending',
  }
  await assert.rejects(
    executePlan(config(), plan, undefined),
    (error) => {
      assert.equal(error.code, 'not-allowed')
      assert.equal(error.permission?.capability, 'solution.create')
      return true
    },
  )
})
