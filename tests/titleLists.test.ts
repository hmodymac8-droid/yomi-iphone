import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runSliced, runSync, sortWork } from '../src/core/slices.ts'
import { chooseSort, parseSort, sortText } from '../src/core/sortOrder.ts'
import { betterCount, chapterLabel, titleCount } from '../src/core/chapterCounts.ts'
import { rankSites, shouldMove } from '../src/core/pickSite.ts'
import { listChapterNumbers, parseSeriesList } from '../src/core/staticParse.ts'

test('sorting in pieces gives the same order as sorting in one go, equal ones too', async () => {
  for (const size of [0, 1, 1999, 2000, 2001, 13337]) {
    let x = 7
    const list = Array.from({ length: size }, (_, i) => {
      x = (x * 1103515245 + 12345) % 2147483648
      return { n: x % 50, i }
    })
    const compare = (a: { n: number }, b: { n: number }): number => a.n - b.n
    const want = [...list].sort(compare)
    const before = [...list]
    assert.deepEqual(runSync(sortWork(list, compare)), want)
    assert.deepEqual(await runSliced(sortWork(list, compare)), want)
    assert.deepEqual(list, before, 'the list itself stays as it was')
  }
})

test('a sort order is read, and nothing unknown gets through', () => {
  for (const x of ['site', 'az', 'za', 'sites', 'genre', 'chapters', 'sites+chapters+za'])
    assert.equal(sortText(parseSort(x)), x)
  assert.equal(sortText(parseSort('chapters+chapters+site')), 'chapters')
  assert.equal(sortText(parseSort('az+chapters')), 'az', 'nothing is left to decide after A to Z')
  for (const x of [null, undefined, '', 'x', 5, '__proto__'])
    assert.equal(sortText(parseSort(x)), 'site')
})

test('choosing orders one after another', () => {
  let s = chooseSort('site', 0, 'sites')
  assert.equal(s, 'sites')
  s = chooseSort(s, 1, 'chapters')
  assert.equal(s, 'sites+chapters')
  s = chooseSort(s, 2, 'az')
  assert.equal(s, 'sites+chapters+az')
  assert.equal(chooseSort(s, 0, 'chapters'), 'chapters+az', 'the same one is not there twice')
  assert.equal(chooseSort(s, 1, ''), 'sites')
  assert.equal(chooseSort(s, 0, 'site'), 'site')
})

test('a chapter number is read only from a text that starts like a chapter', () => {
  assert.equal(chapterLabel('Chapter 120'), 120)
  assert.equal(chapterLabel(' Ch. 12.5 '), 12)
  assert.equal(chapterLabel('الفصل 26'), 26)
  assert.equal(chapterLabel('Chapter 98765'), null)
  assert.equal(chapterLabel('The Last Chapter 12'), null)
  assert.equal(chapterLabel('Chat 12'), null)
  assert.equal(chapterLabel('3 hours ago'), null)
})

test('a real number is never replaced by a rough one', () => {
  assert.equal(betterCount(undefined, 12, true), -12)
  assert.equal(betterCount(-12, 12, true), undefined)
  assert.equal(betterCount(-12, 13, true), -13)
  assert.equal(betterCount(-200, 90, false), 90)
  assert.equal(betterCount(90, 200, true), undefined)
  assert.equal(betterCount(90, 90, false), undefined)
  assert.equal(betterCount(undefined, 0, false), undefined)
  assert.equal(betterCount(undefined, NaN, false), undefined)
})

test("a title's number is the most any site has, without one that is far off", () => {
  assert.equal(titleCount([0, 0]), 0)
  assert.equal(titleCount([100, -120, 0]), -120)
  assert.equal(titleCount([120, -120]), 120)
  assert.equal(titleCount([100, -110, -2024]), -110)
  assert.equal(titleCount([10, 30, 2024]), 2024, 'a counted list is believed')
})

const RE = '^https://s\\.example/manga/[^/]+/?$'
const card = (slug: string, inside: string): string =>
  `<div class="card"><a href="/manga/${slug}"><img src="/${slug}.jpg" alt="${slug}"></a>${inside}</div>`

test('the newest chapter in a card belongs to its title, and nothing outside a card counts', () => {
  const html = `<div class="grid">
    ${card('one', '<a href="/manga/one/chapter-12">Chapter 12</a><span>8 hours ago</span><a href="/manga/one/chapter-11">Chapter 11</a>')}
    ${card('two', '<div><p><a href="/manga/two/chapter-7"><span>Ch. <!-- -->7</span></a></p></div>')}
    <a href="/manga/three"><h3>three</h3><span>الفصل 30</span></a>
    ${card('four', '<p>The story after chapter 99</p>')}
  </div><aside><a href="/read/x">Chapter 900</a></aside>`
  const got = listChapterNumbers(html, 'https://s.example/list', RE)
  assert.deepEqual(Object.fromEntries(got), {
    'https://s.example/manga/one': 12,
    'https://s.example/manga/two': 7,
    'https://s.example/manga/three': 30
  })
  const list = parseSeriesList(html, 'https://s.example/list', RE)
  assert.deepEqual(
    list.map((x) => x.chapters),
    [12, 7, 30, undefined]
  )
  assert.equal(list[0].title, 'one')
})

test("one title's own page is not a list", () => {
  const html = card('one', '<a href="/manga/one/chapter-12">Chapter 12</a>')
  assert.equal(listChapterNumbers(html, 'https://s.example/manga/one', RE).size, 0)
  assert.equal(listChapterNumbers('', 'https://s.example/', RE).size, 0)
})

test('a list already shown is left only for a clearly longer one', () => {
  assert.equal(shouldMove(24, 349), true)
  assert.equal(shouldMove(430, 429), false)
  assert.equal(shouldMove(98, 100), false)
  assert.equal(shouldMove(4, 6), false)
  assert.equal(shouldMove(0, 50), true, 'still being read')
})

test('the fastest of the sites with nearly all the chapters comes first', () => {
  const order = (...list: [string, number, number?][]): string =>
    rankSites(list.map(([url, chapters, speedMs]) => ({ url, chapters, speedMs })))
      .map((x) => x.url)
      .join(' ')
  assert.equal(order(['slow', 100, 5000], ['fast', 98, 900], ['few', 40, 100]), 'fast slow few')
  assert.equal(order(['few', 40, 100], ['unknown', 0, 100], ['all', -100, 9000]), 'all unknown few')
  assert.equal(order(['untimed', 100], ['timed', 100, 8000]), 'timed untimed')
  assert.equal(order(['b', 0, 800], ['a', 0, 300]), 'a b', 'nothing is known: the fastest')
  assert.equal(order(['x', 0], ['y', 0]), 'x y', 'equal ones stay where they are')
  assert.equal(order(['new', 4, 900], ['old', 5, 2000]), 'new old', "today's chapter doesn't decide")
  assert.equal(order(['few', 10, 100], ['more', 30, 9000], ['all', 100, 9000]), 'all more few')
  assert.equal(order(['date', -2024, 10], ['a', 100, 900], ['b', 110, 500]), 'b a date', 'a wrong number')
})
