import test from 'node:test'
import assert from 'node:assert/strict'
import {
  associate,
  disassociate,
  resolveAssociations,
  resolveRelationship,
  sideFor,
} from '../lib/relationships.js'
import {
  associateRelationships,
  detectRelationshipCandidates,
  executeMigration,
} from '../lib/data-migrate.js'

const ACCOUNT_INFO = { logical: 'account', set: 'accounts', idField: 'accountid' }
const CONTACT_META = {
  LogicalName: 'contact',
  EntitySetName: 'contacts',
  PrimaryIdAttribute: 'contactid',
  PrimaryNameAttribute: 'fullname',
}
const CONTACT_INFO = { idField: 'contactid', nameField: 'fullname' }

const MANY = {
  records: [{
    SchemaName: 'contoso_account_contact',
    Entity1LogicalName: 'account',
    Entity2LogicalName: 'contact',
    Entity1NavigationPropertyName: 'contoso_account_contact',
    Entity2NavigationPropertyName: 'contoso_contact_account',
    IntersectEntityName: 'contoso_account_contact',
  }],
}

function reader(routes) {
  return {
    async getPaged(path, params = {}) {
      for (const [needle, result] of Object.entries(routes)) {
        if (path.includes(needle)) return typeof result === 'function' ? result(path, params) : result
      }
      throw new Error(`unexpected read: ${path}`)
    },
  }
}

test('a relationship resolves by schema name or by navigation property', () => {
  const bySchema = resolveRelationship(MANY.records, 'account', 'contoso_account_contact')
  assert.equal(bySchema.navigation, 'contoso_account_contact')
  assert.equal(bySchema.targetLogical, 'contact')
  const byNavigation = resolveRelationship(MANY.records, 'account', 'contoso_account_contact')
  assert.equal(byNavigation.schemaName, 'contoso_account_contact')
  // The other side has its own navigation property.
  assert.equal(sideFor(MANY.records[0], 'contact').navigation, 'contoso_contact_account')
  assert.throws(
    () => resolveRelationship(MANY.records, 'account', 'contact_customer_accounts'),
    (error) => error.code === 'relationship-not-found',
  )
})

test('association detection reads the links, not the target records', async () => {
  const id = '00000000-0000-0000-0000-000000000001'
  const source = reader({
    'ManyToManyRelationships': MANY,
    'accounts(': { records: [{ contactid: '00000000-0000-0000-0000-0000000000aa', fullname: 'Ada' }] },
  })
  const target = reader({
    'OneToManyRelationships': { records: [] },
    'EntityDefinitions': { records: [CONTACT_META] },
  })
  const candidates = await detectRelationshipCandidates(source, target, ACCOUNT_INFO, [id])
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].relationship, 'contoso_account_contact')
  assert.equal(candidates[0].targetEntity, 'contact')
  assert.equal(candidates[0].count, 1)
  assert.equal(candidates[0].targetSet, 'contacts')
})

test('target links resolve by GUID first and then by exact name', async () => {
  const target = reader({
    'contacts': (path, params = {}) => (String(params.$select ?? '').includes('contactid,fullname')
      ? (String(params.$filter ?? '').includes('Nobody')
        ? { records: [] }
        : { records: [{ contactid: '00000000-0000-0000-0000-0000000000bb', fullname: 'Grace' }] })
      : { records: [{ contactid: '00000000-0000-0000-0000-0000000000aa' }] }),
  })
  const resolved = await resolveAssociations(target, 'contacts', CONTACT_INFO, [
    { sourceId: 's1', targetSourceId: '00000000-0000-0000-0000-0000000000aa', targetName: 'Ada' },
    { sourceId: 's2', targetSourceId: '00000000-0000-0000-0000-0000000000cc', targetName: 'Grace' },
    { sourceId: 's3', targetSourceId: '00000000-0000-0000-0000-0000000000dd', targetName: 'Nobody' },
  ])
  assert.equal(resolved[0].how, 'same-guid')
  assert.equal(resolved[1].how, 'by-name')
  assert.equal(resolved[1].targetId, '00000000-0000-0000-0000-0000000000bb')
  assert.equal(resolved[2].how, 'missing')
  assert.equal(resolved[2].targetId, null)
})

test('associate posts an absolute @odata.id to the navigation $ref', async () => {
  const calls = []
  const client = {
    async postJson(path, body, signal, capability) {
      calls.push({ path, body, capability })
    },
  }
  await associate(client, 'https://dev.crm.dynamics.com', 'accounts', 'a1', 'contoso_account_contact', 'contacts', 'c1')
  assert.equal(calls[0].path, 'accounts(a1)/contoso_account_contact/$ref')
  assert.equal(calls[0].capability, 'data.write')
  assert.equal(calls[0].body['@odata.id'], 'https://dev.crm.dynamics.com/api/data/v9.2/contacts(c1)')
})

test('disassociate names the other record with $id', async () => {
  const calls = []
  const client = {
    async sendJson(path, options, signal) {
      calls.push({ path, method: options.method })
    },
  }
  await disassociate(client, 'https://dev.crm.dynamics.com', 'accounts', 'a1', 'contoso_account_contact', 'contacts', 'c1')
  assert.equal(calls[0].method, 'DELETE')
  assert.match(calls[0].path, /accounts\(a1\)\/contoso_account_contact\/\$ref\?\$id=/)
  assert.match(calls[0].path, /contacts\(c1\)/)
})

test('links are created after the record exists, through the id map', async () => {
  const calls = []
  const client = {
    async postJson(path, body) {
      calls.push({ path, body })
    },
  }
  const plan = {
    relationships: {
      decision: 'included',
      entities: [{
        entity: 'account',
        set: 'accounts',
        relationship: 'contoso_account_contact',
        navigation: 'contoso_account_contact',
        targetEntity: 'contact',
        targetSet: 'contacts',
        associations: [
          { sourceId: 'src-1', targetSourceId: 'old-1', targetId: 'tgt-1' },
          { sourceId: 'src-1', targetSourceId: 'old-2', targetId: null },
        ],
      }],
    },
  }
  const result = await associateRelationships(client, { url: 'https://dev.crm.dynamics.com' }, plan, new Map([['src-1', 'new-1']]), {}, undefined)
  assert.equal(result.counts.associated, 1)
  assert.equal(result.counts.skipped, 1)
  assert.equal(calls[0].path, 'accounts(new-1)/contoso_account_contact/$ref')
})

test('a plan with an unanswered link question refuses to execute', async () => {
  const plan = {
    id: 'plan-1',
    kind: 'data-sync',
    source: { key: 'dev', entity: 'account' },
    target: { key: 'sit', entity: 'account' },
    relationships: { decision: 'pending', candidates: [{ relationship: 'contoso_account_contact', count: 1 }] },
    records: [],
    options: {},
  }
  await assert.rejects(
    executeMigration({ environments: {} }, plan, {}, undefined, {}),
    (error) => error.code === 'relationships-undecided',
  )
})
