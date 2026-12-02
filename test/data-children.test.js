import test from 'node:test'
import assert from 'node:assert/strict'
import { detectChildCandidates, executeMigration } from '../lib/data-migrate.js'

/**
 * A tiny page reader: routes are matched by a substring of the path, and a
 * function result lets one route answer differently per call.
 */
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

const RELATIONSHIPS = {
  records: [
    { ReferencingEntity: 'contact', ReferencingAttribute: 'parentcustomerid', ReferencingEntityNavigationPropertyName: 'parentcustomerid_account' },
    // Self references are not "children" and must not be offered.
    { ReferencingEntity: 'account', ReferencingAttribute: 'parentaccountid', ReferencingEntityNavigationPropertyName: 'parentaccountid' },
    // Bookkeeping rows are skipped: they are not what a person means by children.
    { ReferencingEntity: 'activityparty', ReferencingAttribute: 'partyid', ReferencingEntityNavigationPropertyName: 'partyid' },
    // Ownership columns are handled by ownerMode, not by child migration.
    { ReferencingEntity: 'account', ReferencingAttribute: 'ownerid', ReferencingEntityNavigationPropertyName: 'ownerid' },
  ],
}

const CONTACT = {
  LogicalName: 'contact',
  EntitySetName: 'contacts',
  PrimaryIdAttribute: 'contactid',
  PrimaryNameAttribute: 'fullname',
}

test('child detection offers real child tables and skips bookkeeping ones', async () => {
  const source = reader({
    'OneToManyRelationships': RELATIONSHIPS,
    'EntityDefinitions': { records: [CONTACT] },
    'contacts': { records: [{ count: 3 }] },
  })
  const candidates = await detectChildCandidates(source, source, 'account', ['00000000-0000-0000-0000-000000000001'])
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].logical, 'contact')
  assert.equal(candidates[0].attribute, 'parentcustomerid')
  assert.equal(candidates[0].count, 3)
})

test('a child table missing from the target is not offered', async () => {
  const source = reader({
    'OneToManyRelationships': RELATIONSHIPS,
    'EntityDefinitions': { records: [CONTACT] },
    'contacts': { records: [{ count: 3 }] },
  })
  // Only `account` exists downstream, so migrating contact rows would only fail.
  const target = reader({
    'EntityDefinitions': { records: [] },
    'contacts': { records: [{ count: 3 }] },
  })
  const candidates = await detectChildCandidates(source, target, 'account', ['00000000-0000-0000-0000-000000000001'])
  assert.deepEqual(candidates, [])
})

test('a plan with an unanswered child question refuses to execute', async () => {
  const plan = {
    id: 'plan-1',
    kind: 'data-sync',
    source: { key: 'dev', entity: 'account' },
    target: { key: 'sit', entity: 'account' },
    children: { decision: 'pending', candidates: [{ logical: 'contact', attribute: 'parentcustomerid', count: 1 }] },
    records: [],
    options: {},
  }
  await assert.rejects(
    executeMigration({ environments: {} }, plan, {}, undefined, {}),
    (error) => error.code === 'children-undecided',
  )
})
