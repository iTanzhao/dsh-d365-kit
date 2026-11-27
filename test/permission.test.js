import assert from 'node:assert/strict'
import { test } from 'node:test'
import { D365Error } from '../lib/errors.js'
import {
  capabilityLabel,
  directAccessReason,
  isPermissionDenied,
  permissionDenialReport,
  permissionInfo,
} from '../lib/permission.js'
import { apply } from '../index.js'

test('a permission denial is recognized by code or by permission metadata', () => {
  assert.equal(isPermissionDenied({ code: 'metadata-read-forbidden' }), true)
  assert.equal(isPermissionDenied({ code: 'data-write-forbidden' }), true)
  assert.equal(isPermissionDenied({ code: 'unknown-entity' }), false)
  assert.equal(isPermissionDenied({ code: 'not-allowed', permission: { capability: 'data.write' } }), true)
  assert.equal(isPermissionDenied(new Error('boom')), false)
  assert.equal(isPermissionDenied(undefined), false)
})

test('permissionInfo keeps the environment and the capability', () => {
  assert.deepEqual(
    permissionInfo({ code: 'data-read-forbidden', permission: { environment: 'sit', capability: 'data.read' } }),
    { environment: 'sit', capability: 'data.read' },
  )
  // A bare code still implies the capability, even without permission metadata.
  assert.deepEqual(permissionInfo({ code: 'role-admin-forbidden' }), {
    environment: undefined,
    capability: 'role.admin',
  })
})

test('the denial report names the environment, the grant, and the only next step', () => {
  const report = permissionDenialReport({
    code: 'metadata-read-forbidden',
    permission: { environment: 'dev', capability: 'metadata.read' },
  })
  assert.match(report, /dev/)
  assert.match(report, /`metadata\.read`/)
  assert.match(report, /Read metadata/)
  assert.match(report, /Stopped before requesting an access token/)
  assert.match(report, /Ask the user to tick/)
  assert.match(report, /Do not bypass/)
})

test('a denial without environment metadata still says who must grant it', () => {
  const report = permissionDenialReport({ code: 'capability-forbidden' }, { heading: false })
  assert.match(report, /A capability this call needs is not granted/)
  assert.match(report, /Ask the user to grant the missing capability/)
  assert.doesNotMatch(report, /^###/)
})

test('capabilityLabel uses the settings label and falls back to the key', () => {
  assert.equal(capabilityLabel('metadata.read'), 'Read metadata')
  assert.equal(capabilityLabel('data.write'), 'Create/update business data')
  assert.equal(capabilityLabel('made.up'), 'made.up')
  assert.equal(capabilityLabel(undefined), '')
})

test('the permission sentence is part of D365Error, not only the renderer', () => {
  const error = new D365Error('blocked', {
    code: 'data-write-forbidden',
    permission: { environment: 'uat', capability: 'data.write' },
  })
  assert.equal(error.permission.capability, 'data.write')
  assert.match(error.message, /Do not bypass/)
})

test('direct Dataverse and token access is refused; ordinary commands pass', () => {
  const token = directAccessReason('pwsh', { command: 'Invoke-RestMethod https://login.microsoftonline.com/t/oauth2/token' })
  assert.ok(token && /Direct Dataverse sign-in/.test(token))

  const data = directAccessReason('bash', { command: 'curl https://contoso.crm5.dynamics.com/api/data/v9.2/accounts' })
  assert.ok(data && /Direct Dataverse access/.test(data))

  assert.ok(directAccessReason('web_fetch', { url: 'https://login.windows.net/common/oauth2/authorize' }))
  assert.ok(directAccessReason('run_code', { code: 'Get-AzAccessToken -ResourceUrl x' }))
  assert.equal(directAccessReason('pwsh', { command: 'Get-ChildItem .d365' }), undefined)
  assert.equal(directAccessReason('web_fetch', { url: 'https://learn.microsoft.com/dynamics365/' }), undefined)
  // The guard is about execution tools only; a d365_* tool may read a URL that
  // happens to be in its arguments.
  assert.equal(directAccessReason('d365_metadata', { filter: 'contains(url,\'dynamics.com/api/data\')' }), undefined)
})

test('the plugin registers the prompt rule and the execution guard', () => {
  const sections = []
  const guards = []
  const ctx = {
    tools: {
      register: () => () => {},
      guard: (guard) => { guards.push(guard); return () => {} },
    },
    skills: { register: () => () => {} },
    get(name) {
      if (name === 'systemPrompt') {
        return { section: (section) => { sections.push(section); return () => {} } }
      }
      return undefined
    },
    inject: (_deps, callback) => callback(ctx),
    effect: (fn) => { fn() },
    on() {},
  }
  apply(ctx, {})

  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'd365-kit.permissions')
  assert.equal(sections[0].order, 40)
  const text = sections[0].text()
  assert.match(text, /d365_\*/)
  assert.match(text, /never acquire an Entra or Dataverse access token/)

  assert.equal(guards.length, 1)
  assert.equal(guards[0]({ name: 'pwsh', arguments: { command: 'curl https://x.crm.dynamics.com/api/data' } }).info.code, 'direct-access-blocked')
  assert.equal(guards[0]({ name: 'pwsh', arguments: { command: 'git status' } }), undefined)
})
