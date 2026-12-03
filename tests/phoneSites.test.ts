/* The iPhone app's site reading without a browser window (core/siteFind.ts), its merged pages (core/mergePages.ts)
 * and its title clean-up (core/titleTidy.ts). */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CHALLENGE_ERROR,
  analyzeSnapshot,
  findSite,
  isChallenge,
  langOfPage,
  listCandidates,
  pageTwoGuesses,
  snapshotOf,
  type SiteDef
} from '../src/core/siteFind.ts'
import { pageSlots, slotAt } from '../src/core/mergePages.ts'
import { isNavUrl, tidyTitle } from '../src/core/titleTidy.ts'

const card = (path: string, name: string): string =>
  `<div class="item"><a href="${path}"><img src="/c/${name}.jpg"></a><a href="${path}">${name}</a></div>`

function listPage(n = 8, next = true): string {
  const cards = Array.from({ length: n }, (_, i) =>
    card(`/manga/series-${i}/`, `Series ${i}`)
  ).join('')
  const latest = Array.from({ length: 6 }, (_, i) =>
    card(`/manga/series-${i}/chapter-${i + 10}/`, 'ch')
  ).join('')
  return `<html lang="en"><head><title>All manga</title></head><body>
    <form action="/"><input type="search" name="s"></form>
    <nav><a href="/manga/">Manga</a><a href="/genres/">Genres</a></nav>
    ${cards}${latest}
    ${next ? '<a href="/manga/page/2/">Next</a>' : ''}
  </body></html>`
}

test('a list page: its series, how they are addressed and how it is numbered', () => {
  const url = 'https://example.com/manga/'
  const a = analyzeSnapshot(snapshotOf(listPage(), url), url)
  assert.equal(a.cards, 8)
  assert.equal(a.paged, true)
  assert.equal(a.listTemplate, 'https://example.com/manga/page/{n}/')
  assert.ok(new RegExp(a.seriesRe).test('https://example.com/manga/series-3/'))
  assert.ok(!new RegExp(a.seriesRe).test('https://example.com/manga/series-3/chapter-4/'))
  assert.deepEqual(a.searchForm, { name: 's', action: 'https://example.com/' })
})

test('chapter cards ("latest chapters") are never taken for the series list', () => {
  const html = Array.from({ length: 10 }, (_, i) => card(`/read/x/chapter-${i}`, 'c')).join('')
  const a = analyzeSnapshot(snapshotOf(html, 'https://example.com/'), 'https://example.com/')
  assert.equal(a.cards, 0)
})

test('the other list pages a site links to, and the usual page-2 forms', () => {
  const links = [
    'https://example.com/manga-list/',
    'https://example.com/genres/action/',
    'https://other.com/browse/',
    'https://example.com/browse?sort=new',
    'https://example.com/about/'
  ]
  assert.deepEqual(listCandidates(links, 'example.com', 'https://example.com/'), [
    'https://example.com/manga-list/',
    'https://example.com/browse'
  ])
  const g = pageTwoGuesses('https://example.com/list/')
  assert.deepEqual(
    g.map((x) => x.template),
    ['https://example.com/list/?page={n}', 'https://example.com/list/page/{n}/']
  )
})

test('"verify you are human" pages and a page\'s language', () => {
  assert.ok(isChallenge('<html><head><title>Just a moment...</title></head></html>'))
  assert.ok(!isChallenge(listPage()))
  assert.equal(langOfPage('<html lang="ar" dir="rtl"><body>مانجا</body></html>'), 'ar')
  assert.equal(langOfPage(listPage()), 'en')
})

test('findSite: a site Yomi already knows is used as it is, with no page read', async () => {
  const known: SiteDef = {
    id: 'k',
    name: 'Known',
    baseUrl: 'https://known.com/',
    listTemplate: 'https://known.com/list?page={n}',
    seriesRe: '^x$',
    chapterRe: 'c',
    maxPages: 5
  }
  let reads = 0
  const io = {
    get: async () => {
      reads++
      return { status: 200, html: '', finalUrl: '' }
    }
  }
  assert.equal(await findSite('https://www.known.com/some/page', io, [known]), known)
  assert.equal(reads, 0)
})

test('findSite: a list page read as sent gives a numbered list', async () => {
  const pages: Record<string, string> = {
    'https://example.com/': listPage(),
    'https://example.com/manga/': listPage()
  }
  const io = {
    get: async (url: string) =>
      pages[url] !== undefined
        ? { status: 200, html: pages[url], finalUrl: url }
        : { status: 404, html: '', finalUrl: url }
  }
  const s = await findSite('https://example.com/manga/', io)
  assert.equal(s.baseUrl, 'https://example.com/')
  assert.equal(s.listTemplate, 'https://example.com/manga/page/{n}/')
  assert.ok(new RegExp(s.seriesRe).test('https://example.com/manga/series-1/'))
})

test('findSite: a site behind a "verify you are human" check says so', async () => {
  const wall = '<html><head><title>Just a moment...</title></head><body>cf-chl-</body></html>'
  const io = { get: async (url: string) => ({ status: 403, html: wall, finalUrl: url }) }
  await assert.rejects(findSite('https://walled.com/', io), { message: CHALLENGE_ERROR })
})

test('merged pages: every place belongs to exactly one title, in either order', () => {
  for (const how of ['mix', 'first'] as const)
    for (const [mine, cloud] of [
      [0, 7],
      [5, 0],
      [3, 10],
      [10, 3],
      [4, 4]
    ]) {
      const seen = new Set<string>()
      for (let p = 0; p < mine + cloud; p++) {
        const s = slotAt(p, mine, cloud, how)!
        assert.ok(s, `${how} ${mine}/${cloud} @${p}`)
        assert.ok(s.i >= 0 && s.i < (s.from === 'mine' ? mine : cloud))
        const key = s.from + s.i
        assert.ok(!seen.has(key), `repeat ${key}`)
        seen.add(key)
      }
      assert.equal(seen.size, mine + cloud)
      assert.equal(slotAt(mine + cloud, mine, cloud, how), null)
    }
})

test('merged pages: one page asks the catalog for just the part it shows', () => {
  const pg = pageSlots(4, 4, 3, 10, 'mix')
  // places 4..7 with 3 of mine: mine 2, then catalog 2, 3, 4, 5... (after mine runs out)
  assert.deepEqual(pg.slots, [
    { from: 'mine', i: 2 },
    { from: 'cloud', i: 2 },
    { from: 'cloud', i: 3 },
    { from: 'cloud', i: 4 }
  ])
  assert.deepEqual([pg.cloudFrom, pg.cloudTo], [2, 5])
  const none = pageSlots(0, 3, 5, 5, 'first')
  assert.deepEqual([none.cloudFrom, none.cloudTo], [0, 0])
  assert.equal(pageSlots(20, 5, 3, 3, 'mix').slots.length, 0)
})

test('site menu links are not series, and names are tidied', () => {
  assert.ok(isNavUrl('https://x.com/manga/list-mode/'))
  assert.ok(isNavUrl('https://x.com/en'))
  assert.ok(!isNavUrl('https://x.com/manga/solo-leveling/'))
  assert.equal(tidyTitle('Kingdom Kingdom'), 'Kingdom')
  assert.equal(
    tidyTitle('Magic Emperor cover', 'https://x.com/manga/magic-emperor/'),
    'Magic Emperor'
  )
  assert.equal(tidyTitle('The Cover', 'https://x.com/manga/the-cover/'), 'The Cover')
  assert.equal(tidyTitle('  Two   spaces '), 'Two spaces')
})
