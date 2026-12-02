import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_BATCH, MAX_BULK_IMPORT, validateBatch } from '../lib/tool-data-write.js'
import {
  claimBatchPlan,
  readBatchPlan,
  releaseBatchPlan,
  saveBatchPlan,
  setBatchPlanStatus,
} from '../lib/batch-store.js'

function records(count, extra = {}) {
  return Array.from({ length: count }, (_, index) => ({
    values: { contoso_name: `row ${index}` },
    ...extra,
  }))
}

test('one approval covers at most 1000 records', () => {
  assert.equal(MAX_BATCH, 1000)
  assert.equal(validateBatch(records(1000)).length, 1000)
  assert.throws(
    () => validateBatch(records(1001)),
    (error) => error.code === 'batch-too-large' && String(error.message).includes('1000'),
  )
})

test('a job past 10000 rows is pointed at Dataverse import', () => {
  assert.equal(MAX_BULK_IMPORT, 10_000)
  assert.throws(
    () => validateBatch(records(10_001)),
    (error) => error.code === 'batch-bulk-import'
      && String(error.hint).includes('Dataverse')
      && String(error.hint).includes('1000'),
  )
})

test('an empty batch and a record without values are refused', () => {
  assert.throws(() => validateBatch([]), (error) => error.code === 'batch-empty')
  assert.throws(
    () => validateBatch([{ values: {} }]),
    (error) => error.code === 'batch-record-invalid' && String(error.message).includes('1'),
  )
  assert.throws(
    () => validateBatch([{ name: 'no values' }]),
    (error) => error.code === 'batch-record-invalid',
  )
})

test('an id turns a record into an update and is validated as a key', () => {
  const [update, create] = validateBatch([
    { id: '11111111-1111-1111-1111-111111111111', values: { contoso_name: 'a' } },
    { values: { contoso_name: 'b' } },
  ])
  assert.equal(update.action, 'update')
  assert.equal(create.action, 'create')
  assert.equal(update.id, '11111111-1111-1111-1111-111111111111')
})

test('batch plans round-trip, lock, and move to done', async () => {
  const config = { workspaceDir: await mkdtemp(join(tmpdir(), 'd365-batch-')) }
  const saved = await saveBatchPlan(config, {
    kind: 'data-batch',
    envKey: 'dev',
    envUrl: 'https://dev.example.com',
    set: 'contacts',
    idField: 'contactid',
    entity: 'contact',
    records: validateBatch(records(2)),
    counts: { create: 2, update: 0, missing: 0, total: 2 },
    onError: 'abort',
  })
  const read = await readBatchPlan(config, saved.id)
  assert.equal(read.status, 'pending')
  assert.equal(read.records.length, 2)

  await claimBatchPlan(config, saved.id)
  await assert.rejects(claimBatchPlan(config, saved.id), (error) => error.code === 'plan-busy')
  await releaseBatchPlan(config, saved.id)
  await claimBatchPlan(config, saved.id)
  await releaseBatchPlan(config, saved.id)

  const done = await setBatchPlanStatus(config, saved.id, 'done', { result: { written: 2 } })
  assert.equal(done.status, 'done')
})
