import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRequest } from '../lib/tool-metadata.js'

const config = { maxRecords: 100 }

test('entity-scoped metadata resources accept an entity in the URL path', () => {
  const cases = [
    ['attributes', 'Attributes'],
    ['keys', 'Keys'],
    ['one_to_many_relationships', 'OneToManyRelationships'],
    ['many_to_many_relationships', 'ManyToManyRelationships'],
  ]
  for (const [resource, segment] of cases) {
    const request = buildRequest(resource, { resource, entity: 'account' }, config)
    assert.equal(request.path, `EntityDefinitions(LogicalName='account')/${segment}`, resource)
  }
})

test('an entity-scoped resource without an entity still asks for one', () => {
  assert.throws(
    () => buildRequest('attributes', { resource: 'attributes' }, config),
    (error) => error.code === 'missing-entity',
  )
})

test('a resource that would ignore the entity still refuses it', () => {
  assert.throws(
    () => buildRequest('solutions', { resource: 'solutions', entity: 'account' }, config),
    (error) => error.code === 'entity-unsupported',
  )
})

test('attributes still selects the documented columns', () => {
  const request = buildRequest('attributes', { resource: 'attributes', entity: 'account' }, config)
  assert.match(request.params.$select, /LogicalName/)
  assert.match(request.params.$select, /AttributeType/)
  assert.equal(request.params.$filter, undefined)
})

test('a keyed attribute read drops collection-only parameters', () => {
  const request = buildRequest('attributes', {
    resource: 'attributes',
    entity: 'account',
    attribute: 'name',
  }, config)
  assert.equal(
    request.path,
    "EntityDefinitions(LogicalName='account')/Attributes(LogicalName='name')",
  )
  assert.equal(request.keyed, true)
  assert.equal(request.params.$filter, undefined)
  assert.equal(request.params.$expand, undefined)
})
