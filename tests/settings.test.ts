// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { SeriesTranslation } from '../src/core/translation/api'
import {
  checkPage,
  checkSeries,
  checkSession,
  checkSettings,
  checkView,
  MAX_ADDRESS,
  MAX_BUBBLES,
  MAX_PAGES,
  MAX_TEXT,
  settingsFrom,
  withoutTranslation
} from '../src/main/translation/validate'
import {
  Keys,
  MAX_SERIES_CHOICES,
  SeriesChoices,
  type Files,
  type Safe
} from '../src/main/translation/store'

const newFolder = (): Promise<string> => mkdtemp(join(tmpdir(), 'yomi-settings-'))

const files: Files = {
  read: (path) => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as unknown) : null),
  write: (path, text) => writeFileSync(path, text)
}

test('the defaults: off, with Google, in the language of Yomi', () => {
  const defaults = {
    enabled: false,
    target: 'en',
    translator: 'google',
    sounds: false,
    ahead: true,
    aheadOnBattery: false
  }
  assert.deepEqual(settingsFrom(undefined, undefined), defaults)
  assert.deepEqual(settingsFrom(null, 'ar'), { ...defaults, target: 'ar' })
  assert.deepEqual(settingsFrom([], 'nonsense'), defaults)
  // What was chosen stays, whatever the language of Yomi is
  assert.deepEqual(settingsFrom({ enabled: true, target: 'fr' }, 'ar'), {
    ...defaults,
    enabled: true,
    target: 'fr'
  })
})

test('only settings that make sense are taken', () => {
  assert.deepEqual(
    checkSettings({ enabled: 1, target: 'xx', translator: 'other', sounds: 'yes', extra: true }),
    {}
  )
  const good = { enabled: true, target: 'ar', translator: 'deepl', ahead: false } as const
  assert.deepEqual(checkSettings({ ...good, key: 'secret' }), good)
  for (const bad of [null, undefined, 1, 'x', [good]]) assert.deepEqual(checkSettings(bad), {})
  assert.deepEqual(checkSeries({ mode: 'always', target: 'fr', x: 1 }), {
    mode: 'always',
    target: 'fr'
  })
  assert.deepEqual(checkSeries({ mode: 'sometimes', target: 5 }), {})
})

test("Yomi's general settings cannot change the translation's", () => {
  const patch = { discord: false, translation: { enabled: true } }
  assert.deepEqual(withoutTranslation(patch), { discord: false })
  assert.deepEqual(patch.translation, { enabled: true }, 'what was given is not changed')
  assert.deepEqual(withoutTranslation(null as unknown as object), {})
})

const address = (n: number): string => `mr-img://img/?u=${n}`
const session = {
  id: 'a',
  series: 'one',
  language: 'en',
  pages: [address(1), address(2)],
  nextChapter: [address(3)]
}

test('sessions from a window', () => {
  assert.deepEqual(checkSession({ ...session, extra: 1 }), session)
  assert.equal(checkSession({ ...session, language: 'all' })?.language, null)
  assert.equal(checkSession({ ...session, language: 'multi' })?.language, null)
  assert.equal(checkSession({ ...session, language: 5 })?.language, null)
  assert.equal(checkSession({ ...session, language: 'pt-br' })?.language, 'pt-br')
  const many = Array.from({ length: MAX_PAGES + 5 }, (_, i) => address(i))
  assert.equal(checkSession({ ...session, pages: many })?.pages.length, MAX_PAGES)
  assert.equal(checkSession({ ...session, nextChapter: many })?.nextChapter.length, 8)
  const bad: unknown[] = [
    null,
    [],
    'a',
    { ...session, id: '' },
    { ...session, id: 'x'.repeat(201) },
    { ...session, series: 5 },
    { ...session, pages: 'mr-img://x' },
    { ...session, pages: ['https://example.com/a.png'] },
    { ...session, pages: ['file:///c:/a.png'] },
    { ...session, pages: [5] },
    { ...session, pages: [address(1) + 'x'.repeat(MAX_ADDRESS)] },
    { ...session, nextChapter: undefined }
  ]
  for (const one of bad) assert.equal(checkSession(one), null, JSON.stringify(one)?.slice(0, 80))
})

test('views from a window', () => {
  const view = {
    session: 'a',
    visible: [0, 1],
    focus: 0.5,
    loaded: [address(1)],
    readSeconds: [1, 2.5],
    longStrips: true,
    active: true
  }
  assert.deepEqual(checkView({ ...view, extra: 1 }), view)
  assert.equal(checkView({ ...view, focus: 9 })?.focus, 1)
  assert.deepEqual(checkView({ ...view, readSeconds: [-5, 1e9] })?.readSeconds, [0, 600])
  assert.equal(checkView({ ...view, active: 'yes' })?.active, false)
  const bad: unknown[] = [
    null,
    { ...view, session: 1 },
    { ...view, focus: NaN },
    { ...view, focus: Infinity },
    { ...view, focus: '0' },
    { ...view, visible: [0.5] },
    { ...view, visible: [-1] },
    { ...view, visible: ['0'] },
    { ...view, visible: { length: 1 } },
    { ...view, loaded: ['https://example.com'] },
    { ...view, readSeconds: [NaN] },
    { ...view, readSeconds: null }
  ]
  for (const one of bad) assert.equal(checkView(one), null, JSON.stringify(one))
})

test('pages from the reading process, or from the disk', () => {
  const bubble = {
    kind: 'speech',
    box: [-0.01, 0, 1.01, 0.2],
    erase: [[0, 0, 1, 1]],
    shape: [[0.1, 0.2, 0.3]],
    size: 0.02,
    background: [255, 255, 255],
    colour: [0, 0, 0],
    text: 'Hello'
  }
  const page = { width: 800, height: 1200, bubbles: [bubble] }
  assert.deepEqual(checkPage({ ...page, extra: 1, bubbles: [{ ...bubble, extra: 1 }] }), page)
  assert.ok(checkPage({ ...page, bubbles: Array(MAX_BUBBLES).fill(bubble) }))
  assert.equal(checkPage({ ...page, bubbles: Array(MAX_BUBBLES + 1).fill(bubble) }), null)
  for (const bad of [null, [], { ...page, width: 0 }, { ...page, height: 1.5 }, { width: 5 }]) {
    assert.equal(checkPage(bad), null)
  }
  const wrong: object[] = [
    { kind: 'other' },
    { box: [0, 0, 1] },
    { box: [0, 0, 1, NaN] },
    { box: [0, 0, 1, 5] },
    { erase: [[0, 0, 1]] },
    { shape: [[0, 0, 1, 1]] },
    { shape: null },
    { size: '1' },
    { background: [0, 0, 300] },
    { colour: [0, 0] },
    { text: 5 },
    { text: 'x'.repeat(MAX_TEXT + 1) }
  ]
  for (const patch of wrong) {
    const changed = { ...page, bubbles: [{ ...bubble, ...patch }] }
    assert.equal(checkPage(changed), null, JSON.stringify(patch).slice(0, 80))
  }
})

test('what was chosen for a series is kept', async () => {
  const folder = await newFolder()
  const choices = new SeriesChoices(folder, files)
  const choice: SeriesTranslation = { mode: 'never', target: 'fr' }
  assert.deepEqual(choices.get('one'), {})
  choices.set('one', choice)
  choices.set('__proto__', { mode: 'always' })
  choices.set('two', { mode: 'always' })
  choices.set('two', {})
  const again = new SeriesChoices(folder, files)
  assert.deepEqual(again.get('one'), choice)
  assert.deepEqual(again.get('__proto__'), { mode: 'always' })
  assert.deepEqual(again.get('two'), {})
  assert.deepEqual(again.get('constructor'), {})
})

test('the oldest choices make room for new ones', async () => {
  const folder = await newFolder()
  const path = join(folder, 'translation-series.json')
  const full = Array.from({ length: MAX_SERIES_CHOICES }, (_, i) => [`s${i}`, { mode: 'never' }])
  await writeFile(path, JSON.stringify({ ...Object.fromEntries(full), s5: 'damaged' }))
  const choices = new SeriesChoices(folder, files)
  assert.deepEqual(choices.get('s5'), {})
  choices.set('s0', { mode: 'always' }) // chosen again, so it is not the oldest
  choices.set('new', { mode: 'always' })
  const saved = Object.keys(JSON.parse(await readFile(path, 'utf8')) as object)
  assert.equal(saved.length, MAX_SERIES_CHOICES)
  assert.deepEqual([saved[0], ...saved.slice(-2)], ['s2', 's0', 'new'])
})

/** Not safe at all, but anyone can see that the key itself was not written. */
const safe = (works = true): Safe => ({
  encrypt: (text) => (works ? `<${[...text].reverse().join('')}>` : null),
  decrypt: (text) => (works ? [...text.slice(1, -1)].reverse().join('') : null)
})

test('keys are only ever written encrypted', async () => {
  const folder = await newFolder()
  const keys = new Keys(folder, files, safe())
  assert.deepEqual(keys.list(), [])
  assert.equal(keys.set('deepl', '  secret:fx '), true)
  assert.equal(keys.get('deepl'), 'secret:fx')
  const path = join(folder, 'translation-keys.dat')
  assert.ok(!(await readFile(path, 'utf8')).includes('secret'))

  const again = new Keys(folder, files, safe())
  assert.deepEqual(again.list(), ['deepl'])
  assert.equal(again.get('deepl'), 'secret:fx')
  // Not keys, or not a translator that needs one: nothing changes
  for (const bad of ['two words', 'مفتاح', 'x\ny', 'x'.repeat(501)]) {
    assert.equal(again.set('deepl', bad), false)
  }
  assert.equal(again.set('google', 'secret'), false)
  assert.equal(again.get('deepl'), 'secret:fx')

  // On a computer that cannot encrypt, the key is not saved, but can be removed
  const unsafe = new Keys(folder, files, safe(false))
  assert.equal(unsafe.set('deepl', 'other'), false)
  assert.equal(unsafe.get('deepl'), undefined)
  assert.ok(!(await readFile(path, 'utf8')).includes('other'))
  assert.equal(unsafe.set('deepl', ''), true)
  assert.deepEqual(unsafe.list(), [])
  assert.deepEqual(new Keys(folder, files, safe()).list(), [])
})
