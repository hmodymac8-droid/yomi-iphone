// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { AR_TRANSLATION } from '../src/renderer/src/locales/ar/translation'

const SRC = new URL('../src/renderer/src/', import.meta.url)
/** Words other screens already have. They can only be checked inside Yomi. */
const SHARED = ['On', 'Off', 'Cancel', 'Close', 'Close (Esc)', 'Try again', '{n} MB']

test('every text of the translation has its Arabic, with the same blanks in it', async () => {
  const code = [
    'components/TranslationControls.tsx',
    'components/TranslationSettings.tsx',
    'translationText.ts'
  ]
    .map((file) => readFileSync(new URL(file, SRC), 'utf8'))
    .join('\n')
  const texts = new Set<string>()
  for (const m of code.matchAll(/\bt\(\s*(['"])((?:(?!\1)[^\\\n]|\\.)+)\1/g)) texts.add(m[2])
  // (every one has to be written out where it is used, or it would be missed here)
  assert.equal(code.match(/\bt\(\s*[^'"\s]/), null)
  assert.ok(texts.size > 50, 'found ' + texts.size)

  let arabic = AR_TRANSLATION
  const all = new URL('locales/ar.ts', SRC)
  const inYomi = existsSync(all)
  if (inYomi) arabic = ((await import(all.href)) as { AR: Record<string, string> }).AR
  for (const text of texts) {
    if (!inYomi && SHARED.includes(text)) continue
    assert.ok(arabic[text], 'no Arabic for: ' + text)
    const blanks = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort()
    assert.deepEqual(blanks(arabic[text]), blanks(text), text)
  }
  for (const text of Object.keys(AR_TRANSLATION)) assert.ok(texts.has(text), 'not used: ' + text)
})
