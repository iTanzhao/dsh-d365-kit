import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const skillUrl = new URL('../skills/d365-troubleshooting/SKILL.md', import.meta.url)

test('the troubleshooting skill makes the user choose a DLL source first', async () => {
  const text = await readFile(skillUrl, 'utf8')
  const remote = text.indexOf('**A.')
  const local = text.indexOf('**B.')
  const decompile = text.indexOf('**C.')
  assert.ok(remote > 0, 'option A is present')
  assert.ok(local > remote, 'option B follows A')
  assert.ok(decompile > local, 'option C follows B')
  assert.ok(text.includes('ilspycmd'), 'decompiling prefers an installed tool')
  assert.ok(text.includes('SHA-256'), 'decompiled artifacts are hashed')
})
