/**
 * Contract drift: scoped reads, platform filtering, duplicate steps and the
 * merge behaviour that keeps duplicate plug-in types from hiding steps.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  RULES,
  compareContracts,
  findDuplicateSteps,
  indexContract,
  readContractFacts,
} from '../lib/contract.js'
import { readContractCache, writeContractCache, CONTRACT_CACHE_TTL_MS } from '../lib/contract-cache.js'

function stepSet(steps) {
  const map = new Map()
  for (const step of steps) {
    if (!map.has(step.typeId)) map.set(step.typeId, new Set())
    map.get(step.typeId).add(`${step.message}|${step.stage}|${step.mode}|${step.table}`)
  }
  return map
}

function facts({ assemblies = [], types = [], steps = [] }) {
  return {
    assemblies,
    types,
    steps,
    stepsByType: stepSet(steps),
    messageNames: new Map(),
    forms: [],
    resources: [],
    sitemaps: [],
    scope: {},
  }
}

function step(typeId, extra = {}) {
  return {
    id: extra.id ?? `${typeId}-step`,
    name: extra.name ?? 'step',
    typeId,
    message: extra.message ?? 'Update',
    stage: extra.stage ?? 40,
    mode: extra.mode ?? 0,
    rank: extra.rank ?? 1,
    table: extra.table ?? 'account',
  }
}

test('indexContract merges steps when one assembly has duplicate plug-in types', () => {
  const input = facts({
    assemblies: [{ pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: false }],
    types: [
      { id: 't1', name: 'Contoso.Plugins.AccountHandler', assembly: 'Contoso.Plugins' },
      { id: 't2', name: 'Contoso.Plugins.AccountHandler', assembly: 'Contoso.Plugins' },
    ],
    steps: [
      step('t1', { message: 'Create' }),
      step('t2', { message: 'Update' }),
    ],
  })
  const index = indexContract(input)
  assert.equal(index.types.size, 1)
  const merged = index.types.get('contoso.plugins|Contoso.Plugins.AccountHandler')
  assert.deepEqual([...merged.steps].sort(), ['Create|40|0|account', 'Update|40|0|account'])
})

test('indexContract keeps the highest version when an assembly row is duplicated', () => {
  const index = indexContract(facts({
    assemblies: [
      { pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: true },
      { pluginassemblyid: 'a2', name: 'Contoso.Plugins', version: '2.1.0.0', ismanaged: false },
    ],
  }))
  assert.equal(index.assemblies.get('contoso.plugins').version, '2.1.0.0')
  assert.equal(index.assemblies.get('contoso.plugins').ismanaged, false)
})

test('platform assemblies are skipped unless includePlatform is true', () => {
  const upstream = facts({
    assemblies: [
      { pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: false },
      { pluginassemblyid: 'p1', name: 'Microsoft.Crm.ObjectModel', version: '9.2.0.0', ismanaged: true, isPlatform: true },
    ],
  })
  const downstream = facts({ assemblies: [] })
  const defaults = compareContracts({ env: 'dev', facts: upstream }, [{ env: 'sit', facts: downstream }])
  assert.equal(defaults.findings.filter((item) => item.rule === 'assembly-missing').length, 1)

  const explicit = compareContracts({ env: 'dev', facts: upstream }, [{ env: 'sit', facts: downstream }], { includePlatform: true })
  assert.equal(explicit.findings.filter((item) => item.rule === 'assembly-missing').length, 2)
})

test('includeManaged now defaults to true, and false keeps the old unmanaged-only view', () => {
  const upstream = facts({
    assemblies: [
      { pluginassemblyid: 'a1', name: 'Contoso.Customizations', version: '1.0.0.0', ismanaged: true, isPlatform: false },
    ],
  })
  const downstream = facts({ assemblies: [] })
  const byDefault = compareContracts({ env: 'dev', facts: upstream }, [{ env: 'sit', facts: downstream }])
  assert.equal(byDefault.findings.length, 1)
  assert.equal(byDefault.findings[0].assembly, 'Contoso.Customizations')

  const unmanagedOnly = compareContracts({ env: 'dev', facts: upstream }, [{ env: 'sit', facts: downstream }], { includeManaged: false })
  assert.equal(unmanagedOnly.findings.length, 0)
})

test('findDuplicateSteps reports one warning per duplicate registration and skips platform steps', () => {
  const input = facts({
    assemblies: [
      { pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: false },
      { pluginassemblyid: 'p1', name: 'Microsoft.Crm.ObjectModel', version: '9.2.0.0', ismanaged: true, isPlatform: true },
    ],
    types: [
      { id: 't1', name: 'Contoso.Plugins.AccountHandler', assembly: 'Contoso.Plugins' },
      { id: 'p1', name: 'Microsoft.Crm.PlatformHandler', assembly: 'Microsoft.Crm.ObjectModel' },
    ],
    steps: [
      step('t1', { id: 's1', message: 'Update' }),
      step('t1', { id: 's2', message: 'Update' }),
      step('p1', { id: 'p2', message: 'Update' }),
      step('p1', { id: 'p3', message: 'Update' }),
    ],
  })
  const found = findDuplicateSteps('sit', input)
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'plugin-step-duplicate')
  assert.equal(found[0].severity, 'warning')
  assert.match(found[0].message, /registered 2 times/)
  assert.equal(RULES.find((rule) => rule.id === 'plugin-step-duplicate').severity, 'warning')
})

test('readContractFacts scopes types and steps by the selected assembly', async () => {
  const rows = {
    pluginassemblies: [
      { pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: false, publisherid: { uniquename: 'Contoso', customizationprefix: 'contoso' } },
      { pluginassemblyid: 'a2', name: 'Other.Plugins', version: '1.0.0.0', ismanaged: false, publisherid: { uniquename: 'Other', customizationprefix: 'other' } },
    ],
    plugintypes: [
      { plugintypeid: 't1', typename: 'Contoso.Plugins.AccountHandler', _pluginassemblyid_value: 'a1' },
      { plugintypeid: 't2', typename: 'Other.Plugins.CaseHandler', _pluginassemblyid_value: 'a2' },
    ],
    sdkmessageprocessingsteps: [
      { sdkmessageprocessingstepid: 's1', name: 'Account Update', _eventhandler_value: 't1', _sdkmessageid_value: 'm1', stage: 40, mode: 0, rank: 1, sdkmessagefilterid: { primaryobjecttypecode: 'account' } },
      { sdkmessageprocessingstepid: 's2', name: 'Case Update', _eventhandler_value: 't2', _sdkmessageid_value: 'm1', stage: 40, mode: 0, rank: 1, sdkmessagefilterid: { primaryobjecttypecode: 'incident' } },
    ],
    sdkmessages: [{ sdkmessageid: 'm1', name: 'Update' }],
  }
  const calls = []
  const client = {
    buildUrl(path, params = {}) {
      const url = new URL(`https://dev.crm.dynamics.com/api/data/v9.2/${path}`)
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue
        url.searchParams.set(key, String(value))
      }
      calls.push(url.toString())
      return url
    },
    async requestJson(url) {
      const resource = new URL(url).pathname.split('/').pop()
      return { value: rows[resource] ?? [] }
    },
  }

  const scoped = await readContractFacts(client, undefined, { assemblies: ['Contoso.Plugins'], includeVisual: false })
  assert.deepEqual(scoped.assemblies.map((assembly) => assembly.name), ['Contoso.Plugins'])
  assert.equal(scoped.assemblies[0].publisherUniqueName, 'Contoso')
  assert.deepEqual(scoped.types.map((type) => type.name), ['Contoso.Plugins.AccountHandler'])
  assert.deepEqual(scoped.steps.map((item) => item.id), ['s1'])

  const typeQuery = calls.find((url) => url.includes('/plugintypes') && url.includes('_pluginassemblyid_value'))
  assert.ok(typeQuery, 'types were read with an assembly filter')
  const stepQuery = calls.find((url) => url.includes('/sdkmessageprocessingsteps') && url.includes('_eventhandler_value'))
  assert.ok(stepQuery, 'steps were read with a type filter')
  assert.ok(stepQuery.includes('rank'), 'rank is selected for duplicate detection')
})

test('contract cache round-trips plugin facts and rejects a different scope or an old entry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'd365-contract-cache-'))
  const config = { configFile: join(dir, 'd365.config.json') }
  try {
    const scope = { assemblies: ['Contoso.Plugins'] }
    const input = facts({
      assemblies: [{ pluginassemblyid: 'a1', name: 'Contoso.Plugins', version: '1.0.0.0', ismanaged: false }],
      types: [{ id: 't1', name: 'Contoso.Plugins.AccountHandler', assembly: 'Contoso.Plugins' }],
      steps: [step('t1')],
    })
    const readAt = await writeContractCache(config, 'dev', scope, input)
    assert.ok(readAt)

    const hit = await readContractCache(config, 'dev', scope)
    assert.ok(hit)
    assert.equal(hit.facts.assemblies.length, 1)
    assert.deepEqual([...hit.facts.stepsByType.get('t1')], ['Update|40|0|account'])

    assert.equal(await readContractCache(config, 'dev', { assemblies: ['Other'] }), null)
    assert.equal(await readContractCache(config, 'dev', scope, Date.now() + CONTRACT_CACHE_TTL_MS + 1000), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
