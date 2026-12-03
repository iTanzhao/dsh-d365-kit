/**
 * Updating an existing plug-in assembly: the binary is replaced, and nothing
 * about the registered types, steps or images is written.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { planPluginAssemblyUpdate } from '../lib/plugin-actions.js'
import { executePlan } from '../lib/write-actions.js'
import { createPlan } from '../lib/write-store.js'

const ENV = {
  key: 'plugin-test',
  url: 'https://contoso.crm5.dynamics.com',
  tenantId: 'tenant',
  clientId: 'client',
  clientSecret: 'secret',
}

const ASSEMBLY_ID = '11111111-1111-1111-1111-111111111111'
const TYPE_ID = '22222222-2222-2222-2222-222222222222'

function config(overrides = {}) {
  return {
    environments: { [ENV.key]: ENV },
    timeoutMs: 5000,
    ...overrides,
  }
}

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
      posts.push({ url: href, method: init.method, body: init?.body ? JSON.parse(init.body) : undefined })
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

const ASSEMBLY = {
  value: [{
    pluginassemblyid: ASSEMBLY_ID,
    name: 'Contoso.Plugins',
    version: '1.0.0.0',
    ismanaged: false,
    isolationmode: 2,
    sourcetype: 0,
  }],
}

async function dllFile(content = Buffer.from('MZ' + 'x'.repeat(100))) {
  const directory = await mkdtemp(join(tmpdir(), 'd365-dll-'))
  const dllPath = join(directory, 'Contoso.Plugins.dll')
  await writeFile(dllPath, content)
  return { directory, dllPath }
}

test('a plan carries the DLL bytes, version and the registration counts', async () => {
  const { directory, dllPath } = await dllFile()
  const restore = withFetch([
    ['/pluginassemblies?', ASSEMBLY],
    ['/plugintypes?', { value: [{ plugintypeid: TYPE_ID }] }],
    ['/sdkmessageprocessingsteps?', { value: [] }],
  ])
  try {
    const plan = await planPluginAssemblyUpdate(config(), ENV.key, {
      assembly: 'Contoso.Plugins',
      dllPath,
      version: '1.2.3.4',
    })
    assert.equal(plan.kind, 'plugin.assembly.update')
    assert.equal(plan.capability, 'plugin.write')
    assert.equal(plan.counts.types, 1)
    assert.equal(plan.counts.steps, 0)
    const operation = plan.operations[0]
    assert.equal(operation.type, 'UpdatePluginAssembly')
    assert.equal(operation.assemblyId, ASSEMBLY_ID)
    assert.equal(operation.version, '1.2.3.4')
    assert.equal(operation.versionLabel, '1.0.0.0 → 1.2.3.4')
    assert.equal(operation.size, 102)
    assert.match(operation.sha256, /^[a-f0-9]{64}$/)
    assert.equal(Buffer.from(operation.content, 'base64').length, 102)
  } finally {
    restore()
  }
})

test('a missing DLL file is refused before any request', async () => {
  const { directory } = await dllFile()
  try {
    await assert.rejects(
      planPluginAssemblyUpdate(config(), ENV.key, {
        assembly: 'Contoso.Plugins',
        dllPath: join(directory, 'nope.dll'),
      }),
      (error) => error.code === 'dll-missing',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a file that is not a .NET assembly is refused', async () => {
  const { directory, dllPath } = await dllFile(Buffer.from('not a dll at all'))
  try {
    await assert.rejects(
      planPluginAssemblyUpdate(config(), ENV.key, { assembly: 'Contoso.Plugins', dllPath }),
      (error) => error.code === 'dll-not-pe',
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('a missing assembly is refused instead of created', async () => {
  const { directory, dllPath } = await dllFile()
  const restore = withFetch([['/pluginassemblies?', { value: [] }]])
  try {
    await assert.rejects(
      planPluginAssemblyUpdate(config(), ENV.key, { assembly: 'Contoso.Plugins', dllPath }),
      (error) => error.code === 'assembly-not-found',
    )
  } finally {
    restore()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a managed assembly is refused', async () => {
  const { directory, dllPath } = await dllFile()
  const restore = withFetch([
    ['/pluginassemblies?', { value: [{ ...ASSEMBLY.value[0], ismanaged: true }] }],
  ])
  try {
    await assert.rejects(
      planPluginAssemblyUpdate(config(), ENV.key, { assembly: 'Contoso.Plugins', dllPath }),
      (error) => error.code === 'assembly-managed',
    )
  } finally {
    restore()
    await rm(directory, { recursive: true, force: true })
  }
})

test('executing without plugin.write is refused with permission metadata', async () => {
  const plan = {
    id: '00000000-0000-0000-0000-000000000000',
    envKey: ENV.key,
    envUrl: ENV.url,
    kind: 'plugin.assembly.update',
    capability: 'plugin.write',
    operations: [{ type: 'UpdatePluginAssembly', assemblyId: ASSEMBLY_ID, content: 'TQ==' }],
    status: 'pending',
  }
  await assert.rejects(
    executePlan(config(), plan, undefined),
    (error) => {
      assert.equal(error.code, 'not-allowed')
      assert.equal(error.permission?.capability, 'plugin.write')
      return true
    },
  )
})

test('executing patches only the content, and version when one was planned', async () => {
  const { directory, dllPath } = await dllFile()
  const configFile = join(directory, 'd365.config.json')
  await writeFile(configFile, JSON.stringify({
    write: {
      capabilityVersion: 2,
      environments: { [ENV.key]: ['metadata.read', 'plugin.write'] },
    },
  }))
  const posts = []
  const restore = withFetch([
    ['/pluginassemblies?', ASSEMBLY],
    ['/plugintypes?', { value: [{ plugintypeid: TYPE_ID }] }],
    ['/sdkmessageprocessingsteps?', { value: [] }],
  ], posts)
  try {
    const planned = await planPluginAssemblyUpdate(config(), ENV.key, {
      assembly: 'Contoso.Plugins',
      dllPath,
      version: '2.0.0.0',
    })
    const saved = await createPlan({ workspaceDir: directory, configFile }, planned)
    const result = await executePlan({ ...config(), workspaceDir: directory, configFile }, saved, undefined)
    assert.equal(result.failures.length, 0)
    const patch = posts.find((post) => post.url.includes(`pluginassemblies(${ASSEMBLY_ID})`))
    assert.ok(patch, 'the assembly was patched')
    assert.equal(patch.method, 'PATCH')
    assert.equal(patch.body.version, '2.0.0.0')
    assert.equal(patch.body.content, Buffer.from('MZ' + 'x'.repeat(100)).toString('base64'))
    const stepWrites = posts.filter((post) => post.url.includes('sdkmessageprocessingstep'))
    assert.equal(stepWrites.length, 0, 'no step row was touched')
  } finally {
    restore()
    await rm(directory, { recursive: true, force: true })
  }
})
