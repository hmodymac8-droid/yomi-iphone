// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ReadPage } from '../src/core/translation/types'
import { DiskCache, pageKey } from '../src/main/translation/cache'

// (small, and left for the computer to clean up: the tests delete nothing themselves)
const newFolder = (): Promise<string> => mkdtemp(join(tmpdir(), 'yomi-translations-'))

const page = (text: string): ReadPage => ({
  width: 800,
  height: 1200,
  bubbles: [
    {
      kind: 'sound',
      box: [0.1, 0.2, 0.3, 0.1],
      erase: [[0.1, 0.2, 0.3, 0.1]],
      shape: [[0.2, 0.1, 0.4]],
      size: 0.02,
      background: [255, 255, 255],
      colour: [0, 0, 0],
      text
    }
  ]
})

async function until(done: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5000
  while (!(await done())) {
    if (Date.now() > end) assert.fail('it took too long')
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('the key is of the bytes', async () => {
  const a = await pageKey(new Uint8Array([1, 2, 3]))
  assert.match(a, /^[0-9a-f]{64}$/)
  assert.equal(a, await pageKey(new Uint8Array([0, 1, 2, 3, 4]).subarray(1, 4)))
  assert.notEqual(a, await pageKey(new Uint8Array([1, 2, 4])))
})

test('what is saved comes back, also after starting again', async () => {
  const folder = join(await newFolder(), 'translations')
  const cache = new DiskCache(folder)
  assert.equal(await cache.reading('k'), null)
  assert.equal(await cache.size(), 0)
  const texts = new Map([
    ['Hello', 'مرحبا'],
    ['__proto__', 'x']
  ])
  await cache.saveReading('k', page('BOOM'))
  await cache.saveTexts('k', 'ar', 'google', texts)
  const again = new DiskCache(folder)
  assert.deepEqual(await again.reading('k'), page('BOOM'))
  assert.deepEqual(await again.texts('k', 'ar', 'google'), texts)
  assert.equal(await again.texts('k', 'ar', 'mymemory'), null)
  assert.equal(await again.texts('k', 'fr', 'google'), null)
  assert.equal(await again.texts('other', 'ar', 'google'), null)
  const names = await readdir(folder)
  assert.equal(names.length, 2, 'no temporary file is left')
  const sizes = await Promise.all(names.map(async (n) => (await stat(join(folder, n))).size))
  const total = sizes.reduce((a, b) => a + b)
  assert.equal(await again.size(), total)
})

test('the size follows what is saved', async () => {
  const folder = await newFolder()
  const cache = new DiskCache(folder)
  await cache.size()
  await cache.saveReading('a', page('one'))
  await cache.saveReading('a', page('one, but longer'))
  await cache.saveReading('b', page('two'))
  assert.equal(await cache.size(), await new DiskCache(folder).size())
})

test('a damaged file is removed, so the page is done again', async () => {
  const folder = await newFolder()
  const cache = new DiskCache(folder)
  for (const damaged of ['', '{"page":', 'null', '[]', '{"page":{"width":-1}}']) {
    await cache.saveReading('k', page('x'))
    const [name] = await readdir(folder)
    await writeFile(join(folder, name), damaged)
    assert.equal(await cache.reading('k'), null)
    assert.deepEqual(await readdir(folder), [])
  }
  for (const texts of ['[["a"]]', '[["a",1]]', '{"a":"b"}', '"a"']) {
    await cache.saveTexts('k', 'ar', 'google', new Map())
    const [name] = await readdir(folder)
    await writeFile(join(folder, name), `{"texts":${texts}}`)
    assert.equal(await cache.texts('k', 'ar', 'google'), null)
    assert.deepEqual(await readdir(folder), [])
  }
})

test('the files used longest ago go first', async () => {
  const folder = await newFolder()
  const one = JSON.stringify({ page: page('0') }).length
  const cache = new DiskCache(folder, { most: one * 5, after: one * 3, every: 1000 })
  const name = new Map<string, string>()
  for (let i = 0; i < 6; i++) {
    const before = new Set(await readdir(folder))
    await cache.saveReading(String(i), page(String(i)))
    const added = (await readdir(folder)).find((n) => !before.has(n)) as string
    name.set(String(i), added)
    const time = new Date(Date.now() - (10 - i) * 86_400_000)
    await utimes(join(folder, added), time, time)
  }
  // 0 is the oldest, but it is used now
  assert.ok(await cache.reading('0'))
  await until(async () => {
    const { mtimeMs } = await stat(join(folder, name.get('0') as string))
    return Date.now() - mtimeMs < 60_000
  })
  // Starting again looks at everything
  const again = new DiskCache(folder, { most: one * 5, after: one * 3, every: 1000 })
  assert.equal(await again.size(), one * 3)
  const left = new Set(await readdir(folder))
  assert.deepEqual(
    [...name].filter(([, n]) => left.has(n)).map(([i]) => i),
    ['0', '4', '5']
  )
})

test('it is trimmed in the background while it is used', async () => {
  const folder = await newFolder()
  const one = JSON.stringify({ page: page('00') }).length
  const cache = new DiskCache(folder, { most: one * 10, after: one * 5, every: 4 })
  for (let i = 10; i < 40; i++) await cache.saveReading(String(i), page(String(i)))
  await until(async () => (await readdir(folder)).length <= 14)
})

test('clearing only deletes our own files, and nothing comes back', async () => {
  const folder = await newFolder()
  const cache = new DiskCache(folder)
  const ours = `r-${'a'.repeat(64)}.json`
  const temporary = `t-${'b'.repeat(64)}.json.11111111-2222-3333-4444-555555555555.tmp`
  const others = ['notes.txt', 'r-123.json', `${ours}.bak`, `x${ours}`]
  for (const name of [ours, temporary, ...others]) await writeFile(join(folder, name), 'x')
  await mkdir(join(folder, 'folder'))
  await writeFile(join(folder, 'folder', ours), 'x')

  const saving = Array.from({ length: 20 }, (_, i) => cache.saveReading(`k${i}`, page('x')))
  await cache.clear()
  await Promise.all(saving)
  assert.deepEqual((await readdir(folder)).sort(), [...others, 'folder'].sort())
  assert.equal(await readFile(join(folder, 'folder', ours), 'utf8'), 'x')
  assert.equal(await cache.size(), 0)
  // It goes on working
  await cache.saveReading('k', page('new'))
  assert.deepEqual(await cache.reading('k'), page('new'))
})

test('a folder that cannot be written to is no problem', async () => {
  const file = join(await newFolder(), 'file')
  await writeFile(file, 'x')
  const cache = new DiskCache(join(file, 'translations'))
  await cache.saveReading('k', page('x'))
  assert.equal(await cache.reading('k'), null)
  assert.equal(await cache.size(), 0)
  await cache.clear()
})

test('only old temporary files are cleaned up: a new one may be in use', async () => {
  const folder = await newFolder()
  const name = (n: number): string =>
    `r-${'c'.repeat(64)}.json.${n}1111111-2222-3333-4444-555555555555.tmp`
  await writeFile(join(folder, name(1)), 'x')
  await writeFile(join(folder, name(2)), 'x')
  const old = new Date(Date.now() - 2 * 3_600_000)
  await utimes(join(folder, name(1)), old, old)
  await new DiskCache(folder).size()
  assert.deepEqual(await readdir(folder), [name(2)])
})
