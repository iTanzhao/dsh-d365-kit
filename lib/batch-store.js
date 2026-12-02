/**
 * Pending business-data batches.
 *
 * A batch is inert JSON: it lists the records to create or update, but it is
 * only a plan. Nothing is written until the conversation confirms it and
 * `execute` runs. The metadata write store is separate on purpose — the
 * settings page offers its plans a different execute route, and a data batch
 * must not appear there.
 */
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { D365Error } from './errors.js'
import { dataRoot } from './snapshot.js'

const PLAN_ID = /^[0-9A-Za-z-]{6,64}$/

export function batchesDir(config) {
  return join(dataRoot(config), 'data-batches')
}

function planPath(config, id) {
  return PLAN_ID.test(String(id ?? '')) ? join(batchesDir(config), `${id}.json`) : undefined
}

function lockPath(config, id) {
  return PLAN_ID.test(String(id ?? '')) ? join(batchesDir(config), `${id}.lock`) : undefined
}

export async function saveBatchPlan(config, plan) {
  const id = plan.id ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const record = { ...plan, id, createdAt: new Date().toISOString(), status: 'pending' }
  await mkdir(batchesDir(config), { recursive: true })
  await writeFile(join(batchesDir(config), `${id}.json`), `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return record
}

export async function readBatchPlan(config, id) {
  const path = planPath(config, id)
  if (!path) return undefined
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

export async function deleteBatchPlan(config, id) {
  const path = planPath(config, id)
  if (!path) return false
  try {
    await rm(path)
    return true
  } catch {
    return false
  }
}

/** Atomic claim: exactly one caller may run a batch. */
export async function claimBatchPlan(config, id) {
  const path = lockPath(config, id)
  if (!path) throw new D365Error(`Invalid batch id: ${id}`, { code: 'bad-plan-id' })
  await mkdir(batchesDir(config), { recursive: true })
  let handle
  try {
    handle = await open(path, 'wx')
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new D365Error(`Batch ${id} is already executing`, {
        code: 'plan-busy',
        hint: 'Another window is executing this batch. Refresh after it finishes; if it did not finish, remove the matching .lock file under .d365/data-batches and retry.',
      })
    }
    throw error
  }
  try {
    await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`, 'utf8')
  } finally {
    await handle.close()
  }
  return path
}

export async function releaseBatchPlan(config, id) {
  const path = lockPath(config, id)
  if (path) await rm(path, { force: true }).catch(() => {})
}

export async function setBatchPlanStatus(config, id, status, extra = {}) {
  const plan = await readBatchPlan(config, id)
  if (!plan) return undefined
  const path = planPath(config, id)
  if (!path) return undefined
  const next = { ...plan, ...extra, status, updatedAt: new Date().toISOString() }
  await writeFile(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}
