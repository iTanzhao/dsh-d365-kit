/**
 * Adding existing components to an unmanaged solution: additive only, explicit
 * list, managed and duplicate entries skipped before anything is sent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { planAddSolutionComponents, executePlan } from '../lib/write-actions.js'
import { createPlan } from '../lib/write-store.js'

const ENV = {
  key: 'components-test',
  url: 'https://contoso.crm5.dynamics.com',
  tenantId: 'tenant',
  clientId: 'client',
  clientSecret: 'secret',
}

const SOLUTION_ID = '22222222-2222-2222-2222-222222222222'
const ATTRIBUTE_ID = '33333333-3333-3333-3333-333333333333'
const FORM_ID = '44444444-4444-4444-4444-444444444444'

function config(overrides = {}) {
  return {
    environments: { [ENV.key]: ENV },
    timeoutMs: 5000,
    ...overrides,
  }
}

/** Answer OAuth, the solution/membership reads, and anything preflight asks for. */
function withFetch(routes, posts = []) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href.includes('/oauth2/v2.0/token')) {
      return new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (String(init?.method ?? 'GET').toUpperCase() !== 'GET') {
      posts.push({ url: href, body: init?.body ? JSON.parse(init.body) : undefined })
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    for (const [fragment, payload] of routes) {
      if (href.includes(fragment)) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
    }
    return new Response(JSON.stringify({ value: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return () => { globalThis.fetch = original }
}

const SOLUTION = { value: [{ solutionid: SOLUTION_ID, uniquename: 'ContosoCustomizations', ismanaged: false }] }

function membership(...rows) {
  return { value: rows }
}

test('a component already in the solution is skipped, not added again', async () => {
  const restore = withFetch([
    ['/solutions?', SOLUTION],
    ['/solutioncomponents?', membership({ objectid: FORM_ID, componenttype: 60 })],
  ])
  try {
    const plan = await planAddSolutionComponents(config(), ENV.key, {
      solution: 'ContosoCustomizations',
      components: [
        { componentType: 2, objectId: ATTRIBUTE_ID, name: 'contoso_field' },
        { componentType: 60, objectId: FORM_ID, name: 'Contoso Main' },
      ],
    })
    assert.equal(plan.kind, 'solution.components.add')
    assert.equal(plan.capability, 'solution.component.add')
    assert.equal(plan.solutionTarget, 'ContosoCustomizations')
    assert.equal(plan.operations.length, 1)
    assert.equal(plan.operations[0].type, 'AddSolutionComponent')
    assert.equal(plan.operations[0].objectId, ATTRIBUTE_ID)
    assert.equal(plan.skipped.length, 1)
    assert.match(plan.skipped[0].reason, /Already in the solution/)
  } finally {
    restore()
  }
})

test('duplicate entries in one request are added once', async () => {
  const restore = withFetch([
    ['/solutions?', SOLUTION],
    ['/solutioncomponents?', membership()],
  ])
  try {
    const plan = await planAddSolutionComponents(config(), ENV.key, {
      solution: 'ContosoCustomizations',
      components: [
        { componentType: 2, objectId: ATTRIBUTE_ID },
        { componentType: 2, objectId: ATTRIBUTE_ID.toUpperCase() },
      ],
    })
    assert.equal(plan.operations.length, 1)
    assert.equal(plan.skipped.length, 1)
    assert.match(plan.skipped[0].reason, /Duplicated/)
  } finally {
    restore()
  }
})

test('a managed solution is refused before any component is considered', async () => {
  const restore = withFetch([['/solutions?', {
    value: [{ solutionid: SOLUTION_ID, uniquename: 'Managed', ismanaged: true }],
  }]])
  try {
    await assert.rejects(
      planAddSolutionComponents(config(), ENV.key, {
        solution: 'Managed',
        components: [{ componentType: 2, objectId: ATTRIBUTE_ID }],
      }),
      (error) => error.code === 'managed-solution',
    )
  } finally {
    restore()
  }
})

test('an invalid component id is refused with the component name', async () => {
  const restore = withFetch([['/solutions?', SOLUTION], ['/solutioncomponents?', membership()]])
  try {
    await assert.rejects(
      planAddSolutionComponents(config(), ENV.key, {
        solution: 'ContosoCustomizations',
        components: [{ componentType: 2, objectId: 'not-a-guid', name: 'contoso_field' }],
      }),
      (error) => error.code === 'invalid-component-id' && /contoso_field/.test(error.message),
    )
  } finally {
    restore()
  }
})

test('an invalid component type is refused', async () => {
  const restore = withFetch([['/solutions?', SOLUTION], ['/solutioncomponents?', membership()]])
  try {
    await assert.rejects(
      planAddSolutionComponents(config(), ENV.key, {
        solution: 'ContosoCustomizations',
        components: [{ componentType: 0, objectId: ATTRIBUTE_ID }],
      }),
      (error) => error.code === 'invalid-component-type',
    )
  } finally {
    restore()
  }
})

test('an empty component list is refused', async () => {
  const restore = withFetch([['/solutions?', SOLUTION]])
  try {
    await assert.rejects(
      planAddSolutionComponents(config(), ENV.key, { solution: 'ContosoCustomizations', components: [] }),
      (error) => error.code === 'components-required',
    )
  } finally {
    restore()
  }
})

test('executing without solution.component.add is refused with permission metadata', async () => {
  const plan = {
    id: '00000000-0000-0000-0000-000000000000',
    envKey: ENV.key,
    envUrl: ENV.url,
    kind: 'solution.components.add',
    capability: 'solution.component.add',
    solutionTarget: 'ContosoCustomizations',
    operations: [{ type: 'AddSolutionComponent', componentType: 2, objectId: ATTRIBUTE_ID }],
    status: 'pending',
  }
  await assert.rejects(
    executePlan(config(), plan, undefined),
    (error) => {
      assert.equal(error.code, 'not-allowed')
      assert.equal(error.permission?.capability, 'solution.component.add')
      return true
    },
  )
})

test('executing adds each component additively and without subcomponents', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'd365-components-'))
  const configFile = join(directory, 'd365.config.json')
  await writeFile(configFile, JSON.stringify({
    write: {
      capabilityVersion: 2,
      environments: { [ENV.key]: ['metadata.read', 'solution.component.add'] },
    },
  }))
  const posts = []
  const restore = withFetch([
    ['/solutions?', SOLUTION],
    ['/solutioncomponents?', membership()],
  ], posts)
  try {
    const saved = await createPlan({ workspaceDir: directory, configFile }, {
      kind: 'solution.components.add',
      capability: 'solution.component.add',
      title: 'add',
      envKey: ENV.key,
      envUrl: ENV.url,
      solutionTarget: 'ContosoCustomizations',
      operations: [{ type: 'AddSolutionComponent', componentType: 2, objectId: ATTRIBUTE_ID, name: 'contoso_field' }],
      skipped: [],
    })
    const result = await executePlan({ ...config(), workspaceDir: directory, configFile }, saved, undefined)
    assert.equal(result.failures.length, 0)
    const add = posts.find((post) => post.url.includes('AddSolutionComponent'))
    assert.ok(add, 'AddSolutionComponent was posted')
    assert.deepEqual(add.body, {
      ComponentId: ATTRIBUTE_ID,
      ComponentType: 2,
      SolutionUniqueName: 'ContosoCustomizations',
      AddRequiredComponents: false,
      DoNotIncludeSubcomponents: true,
    })
  } finally {
    restore()
    await rm(directory, { recursive: true, force: true })
  }
})
