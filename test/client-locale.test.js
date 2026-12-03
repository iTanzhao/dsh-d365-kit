import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('the settings page learns the language from the document, not only from the service', () => {
  assert.match(client, /document\?\.documentElement\?\.lang/)
  assert.match(client, /detectDocumentLocale\(\)/)
  // The first paint must already be in the right language.
  assert.match(client, /activeLocale = detectDocumentLocale\(\)/)
})

test('the dictionaries are fetched once without waiting for the locale service', () => {
  assert.match(client, /syncHostLocale\(activeLocale\)/)
})

test('a language switch is observed through both the service and the framework event', () => {
  assert.match(client, /locale\.subscribe\?\.\(sync\)/)
  assert.match(client, /'locale\/change', sync/)
})
