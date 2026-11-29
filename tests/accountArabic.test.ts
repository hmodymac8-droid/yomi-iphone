import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { AR } from '../src/renderer/src/locales/ar.ts'

test('every text on the account, install and saved-chapters screens has its Arabic, with the same blanks in it', () => {
  const code = ['Account', 'Install', 'Saved']
    .map((f) => readFileSync(`src/renderer/src/components/${f}.tsx`, 'utf8'))
    .join('\n')
  // (a text is always the first thing given to t(), or one of the two sides of a "? :" in it)
  const texts = new Set<string>()
  for (const m of code.matchAll(/(['"])((?:(?!\1)[^\\\n]|\\.)+)\1/g)) {
    const before = code.slice(Math.max(0, m.index - 40), m.index)
    if (/\bt\(\s*$/.test(before)) texts.add(m[2].replace(/\\'/g, "'"))
  }
  // (why a chapter couldn't be saved, shown with t() too)
  const why = readFileSync('src/web/downloads.ts', 'utf8').matchAll(
    /const (?:FULL|BROKEN|CANT) =\s*(['"])(.+)\1/g
  )
  const reasons = [...why].map((m) => m[2])
  assert.equal(reasons.length, 3)
  reasons.forEach((r) => texts.add(r))
  assert.ok(texts.size > 70, 'found ' + texts.size)
  for (const text of texts) {
    assert.ok(AR[text], 'no Arabic for: ' + text)
    assert.deepEqual(
      (AR[text].match(/\{\w+\}/g) ?? []).sort(),
      (text.match(/\{\w+\}/g) ?? []).sort(),
      text
    )
  }
})
