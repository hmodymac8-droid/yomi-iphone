import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, dueNow, firstLook, keepNew, notNewest } from '../src/core/newChapters.ts'
import { newestChapters } from '../src/core/wholeSeries.ts'
import type { GetPage } from '../src/core/series.ts'

const U = 'https://site.example/manga/hero/'
const ch = (n: number, title = 'Chapter ' + n): { title: string; url: string } => ({
  title,
  url: U + 'chapter-' + n + '/'
})
const range = (from: number, to: number): { title: string; url: string }[] =>
  Array.from({ length: from - to + 1 }, (_, i) => ch(from - i))

test('the first look reports nothing, and later ones only what was not there', () => {
  const seen = firstLook(range(50, 1))
  assert.equal(seen.top, 50)
  const same = compare(seen, range(50, 31), 1000)
  assert.deepEqual(same.fresh, [])
  const more = compare(same.seen, range(52, 33), 2000)
  assert.deepEqual(
    more.fresh.map((c) => [c.title, c.at]),
    [
      ['Chapter 52', 2000],
      ['Chapter 51', 2000]
    ]
  )
  assert.deepEqual(compare(more.seen, range(52, 33), 3000).fresh, [], 'told only once')
})

test('a renamed chapter, a moved one, or another link to it is not new', () => {
  const seen = firstLook(range(5, 1))
  assert.deepEqual(compare(seen, [ch(5, 'Chapter 5: The End')], 1).fresh, [])
  assert.deepEqual(compare(seen, [{ title: ' chapter  5', url: U + 'moved' }], 1).fresh, [])
  const alt = { title: 'Ch five', url: U + 'other', alts: [U + 'chapter-5/'] }
  assert.deepEqual(compare(seen, [alt], 1).fresh, [])
})

test('a site that changes its whole list is not fifty new chapters', () => {
  const seen = firstLook(range(60, 1))
  const moved = Array.from({ length: 60 }, (_, i) => ({ title: 'Episode ' + i, url: U + 'e' + i }))
  const r = compare(seen, moved, 1)
  assert.deepEqual(r.fresh, [])
  // and from then on the new way of listing them is what counts
  assert.equal(
    compare(r.seen, [...moved, { title: 'Episode 60', url: U + 'e60' }], 2).fresh.length,
    1
  )
})

test('a page with only the oldest chapters is noticed', () => {
  const seen = firstLook(range(120, 1))
  assert.equal(notNewest(seen, range(100, 1)), true)
  assert.equal(notNewest(seen, range(120, 101)), false)
  assert.equal(notNewest(seen, range(125, 101)), false)
  assert.equal(notNewest(seen, []), true)
  assert.equal(
    notNewest(firstLook([{ title: 'Prologue', url: U }]), [{ title: 'x', url: U }]),
    false
  )
})

test('what is kept: the newest found first, each once, not endlessly many', () => {
  const a = { ...ch(1), at: 1 }
  const b = { ...ch(2), at: 2 }
  assert.deepEqual(keepNew([a], [b, a]), [b, a])
  assert.equal(
    keepNew(
      [],
      Array.from({ length: 200 }, (_, i) => ({ ...ch(i), at: i }))
    ).length,
    60
  )
})

test('the series waiting longest are checked first, not too often, and not finished ones', () => {
  const f = (
    name: string,
    lastChecked: number,
    category?: string
  ): {
    name: string
    lastChecked: number
    category?: string
  } => ({ name, lastChecked, category })
  const all = [
    f('just now', 9_900),
    f('a while ago', 5_000, 'reading'),
    f('never', 0),
    f('dropped', 0, 'dropped'),
    f('finished', 0, 'finished'),
    f('wrong clock', 99_999)
  ]
  const names = (every: number, most: number): string[] =>
    dueNow(all, 10_000, every, most).map((x) => x.name)
  assert.deepEqual(names(1000, 10), ['never', 'a while ago', 'wrong clock'])
  assert.deepEqual(names(1000, 1), ['never'])
})

test('looking for new chapters reads one page where that is enough', async () => {
  const RE = '(?:chapter|chap|ch|episode|ep|read)[-_/ ]?\\d'
  const asked: string[] = []
  const pages: Record<string, string> = {}
  const get: GetPage = async (url) => {
    asked.push(url)
    return pages[url] === undefined
      ? { status: 404, html: '', finalUrl: url }
      : { status: 200, html: pages[url], finalUrl: url }
  }
  // a list on twelve pages: only the first is read
  const u = 'https://site.example/series/hero'
  const link = (n: number): string => `<li><a href="${u}/chapter-${n}">Chapter ${n}</a></li>`
  pages[u] =
    '<h1>Hero</h1>' +
    range(229, 210)
      .map((_, i) => link(229 - i))
      .join('') +
    '<a href="https://site.example/series/other/chapter-9">Chapter 9</a>' +
    Array.from({ length: 11 }, (_, i) => `<a href="?page=${i + 2}">${i + 2}</a>`).join('')
  const got = await newestChapters(get, { chapterRe: RE }, u, 'hero')
  assert.equal(got.length, 20)
  assert.equal(got[0].title, 'Chapter 229')
  assert.deepEqual(asked, [u])
  // WeebCentral: what its page shows, without asking for the whole list
  asked.length = 0
  const w = 'https://weebcentral.com/series/ABC/Hero'
  pages[w] =
    '<a href="/chapters/Z1"><span class="grow"><span># 52</span></span></a>' +
    '<button hx-get="https://weebcentral.com/series/ABC/full-chapter-list">All</button>'
  assert.deepEqual(await newestChapters(get, { chapterRe: RE }, w, 'hero'), [
    { title: '# 52', url: 'https://weebcentral.com/chapters/Z1' }
  ])
  assert.deepEqual(asked, [w])
  await assert.rejects(newestChapters(get, { chapterRe: RE }, u + '-gone', 'herogone'))
})
