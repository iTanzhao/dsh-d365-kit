import assert from 'node:assert/strict'
import test from 'node:test'
import { toolContextFor } from '../index.js'
import { askSurfaceOf, askUser } from '../lib/confirm.js'
import { permissionDenialReport } from '../lib/permission.js'
import { D365Error } from '../lib/errors.js'

class FakeContext {
  constructor() {
    this.registered = []
    this.tools = {
      register: (definition) => {
        this.registered.push(definition)
        return () => {}
      },
    }
    this.effect = () => {}
  }

  get(name) {
    if (name === 'userQuestions') return { ask: async () => ({ answers: [] }) }
    return undefined
  }
}

test('toolContextFor keeps host methods that a spread would drop', async () => {
  const ctx = new FakeContext()
  assert.equal(typeof ctx.get, 'function')
  assert.equal(typeof { ...ctx }.get, 'undefined')

  const toolContext = toolContextFor(ctx, { locale: 'en' })
  assert.equal(typeof toolContext.get, 'function')
  assert.equal(typeof toolContext.get('userQuestions').ask, 'function')
  assert.equal(typeof toolContext.effect, 'function')
})

test('toolContextFor still localizes registered tools', async () => {
  const ctx = new FakeContext()
  const toolContext = toolContextFor(ctx, { locale: 'zh' })
  toolContext.tools.register({
    name: 'd365_probe',
    async execute() {
      const { t } = await import('../lib/i18n.js')
      return t('permission.title')
    },
  })
  const result = await ctx.registered[0].execute({}, {})
  assert.equal(typeof result, 'string')
  assert.notEqual(result, 'permission.title')
})

test('askSurfaceOf prefers the direct service and tolerates its absence', () => {
  assert.equal(askSurfaceOf(null), undefined)
  assert.equal(askSurfaceOf({}), undefined)
  assert.equal(askSurfaceOf({ get: () => { throw new Error('not injected') } }), undefined)

  const direct = { ask() {} }
  assert.equal(askSurfaceOf({ userQuestions: direct }), direct)
  assert.equal(askSurfaceOf({ get: (name) => (name === 'userQuestions' ? direct : undefined) }), direct)
})

test('askUser reports a missing question surface as approval-required', async () => {
  await assert.rejects(
    () => askUser({}, { questions: [] }),
    (error) => {
      assert.equal(error.code, 'approval-required')
      assert.match(error.message, /no question surface/i)
      assert.match(error.message, /Enable approval prompts/i)
      return true
    },
  )
})

test('askUser turns a host refusal into approval-required', async () => {
  const service = {
    ask: async () => {
      const error = new Error('no provider')
      error.name = 'UserQuestionError'
      error.code = 'NO_PROVIDER'
      throw error
    },
  }
  await assert.rejects(
    () => askUser({ userQuestions: service }, { questions: [] }),
    (error) => {
      assert.equal(error.code, 'approval-required')
      assert.match(error.message, /could not be shown or was interrupted/i)
      assert.match(error.message, /Nothing was written/i)
      return true
    },
  )
})

test('askUser does not hide programming errors from the host', async () => {
  const boom = new Error('bad request')
  const service = { ask: async () => { throw boom } }
  await assert.rejects(() => askUser({ userQuestions: service }, { questions: [] }), (error) => error === boom)
})

test('askUser returns the host answer unchanged', async () => {
  const answer = { answers: [{ id: 'x', selected: ['yes'] }] }
  const service = { ask: async () => answer }
  assert.equal(await askUser({ userQuestions: service }, { questions: [] }), answer)
})

test('permission report names the page and the cost of not ticking', () => {
  const report = permissionDenialReport({
    code: 'metadata-read-forbidden',
    permission: { environment: 'dev', capability: 'metadata.read' },
  })
  assert.match(report, /D365 Toolbox → Permissions/)
  assert.match(report, /Until it is ticked/)
  assert.match(report, /changed nothing/)
  assert.match(report, /Do not bypass this/)
})

test('D365Error with a permission keeps the no-bypass sentence', () => {
  const error = new D365Error('refused', {
    code: 'capability-forbidden',
    permission: { environment: 'dev', capability: 'data.write' },
  })
  assert.match(error.message, /Do not bypass this/)
})
