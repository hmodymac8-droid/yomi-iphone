import assert from 'node:assert/strict'
import test from 'node:test'
import { declaredTotal, wholeSeries } from '../src/core/wholeSeries.ts'
import { plainChapter, withoutBanners } from '../src/core/chapter.ts'
import type { GetPage } from '../src/core/series.ts'

const RE = '(?:chapter|chap|ch|episode|ep|read)[-_/ ]?\\d'
const li = (u: string, n: number): string => `<li><a href="${u}${n}">Chapter ${n}</a></li>`
const span = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
/** A pretend site; every address asked for is remembered. */
function site(pages: Record<string, string>): { get: GetPage; asked: string[] } {
  const asked: string[] = []
  const get: GetPage = async (url) => {
    asked.push(url)
    return pages[url] === undefined
      ? { status: 404, html: '', finalUrl: url }
      : { status: 200, html: pages[url], finalUrl: url }
  }
  return { get, asked }
}

test('the total a page says it has', () => {
  assert.equal(declaredTotal('<p>Showing 1 - 20 of <b>135</b></p>'), 135)
  assert.equal(declaredTotal('<button>Show all 36 chapters</button>'), 36)
  assert.equal(declaredTotal('<script>"Show all 36 chapters"</script>'), 0)
})

test('a chapter list on numbered pages is read in full', async () => {
  const u = 'https://site.example/series/hero'
  const link = u + '/chapter-'
  const pager = '<a href="?page=2">2</a><a href="?page=3">3</a>'
  const s = site({
    [u]:
      '<h1>Hero</h1>' +
      span(41, 60)
        .map((n) => li(link, n))
        .join('') +
      pager,
    [u + '?page=2']: span(21, 40)
      .map((n) => li(link, n))
      .join(''),
    [u + '?page=3']: span(1, 20)
      .map((n) => li(link, n))
      .join('')
  })
  const d = await wholeSeries(s.get, { chapterRe: RE }, u, 'hero')
  assert.equal(d?.chapters.length, 60)
  assert.equal(d?.chapters[0].title, 'Chapter 60')
  assert.equal(s.asked.filter((x) => x === u).length, 1, 'the series page is asked for once')
})

test('a list with a missing page is never shown as complete', async () => {
  const u = 'https://site.example/series/hero'
  const link = u + '/chapter-'
  const s = site({
    [u]:
      span(41, 60)
        .map((n) => li(link, n))
        .join('') + '<a href="?page=2">2</a><a href="?page=3">3</a>',
    [u + '?page=3']: span(1, 20)
      .map((n) => li(link, n))
      .join('')
  })
  assert.equal(await wholeSeries(s.get, { chapterRe: RE }, u, 'hero'), null)
})

test('"View all chapters" on its own page is followed, but only on the same site', async () => {
  const u = 'https://site.example/manga/hero/'
  const full = span(1, 30)
    .map((n) => li('https://site.example/reader/en/hero-chapter-', n))
    .join('')
  const ok = site({
    [u]: '<a href="/manga/hero/all-chapters/">Load All Chapters</a>',
    [u + 'all-chapters/']: full
  })
  assert.equal((await wholeSeries(ok.get, { chapterRe: RE }, u, 'hero'))?.chapters.length, 30)
  const away = site({ [u]: '<a href="https://evil.example/manga/hero/all-chapters/">all</a>' })
  assert.equal(await wholeSeries(away.get, { chapterRe: RE }, u, 'hero'), null)
  assert.deepEqual(away.asked, [u])
})

test('a list cut short is refused, except where the site is known to keep only those', async () => {
  const page = (u: string): string =>
    span(131, 195)
      .map((n) => li(u + '/chapter-', n))
      .join('')
  const a = 'https://site.example/series/10'
  const b = 'https://flamecomics.xyz/series/10'
  assert.equal(await wholeSeries(site({ [a]: page(a) }).get, { chapterRe: RE }, a, '10'), null)
  const d = await wholeSeries(site({ [b]: page(b) }).get, { chapterRe: RE }, b, '10')
  assert.equal(d?.chapters.length, 65)
})

test('banners among the pages are left out, real pages never', () => {
  const real = span(1, 6).map((n) => `https://cdn.site.example/${n}.webp`)
  const ad = 'https://i.ibb.co/Xx/ad.png'
  assert.deepEqual(withoutBanners([ad, ...real, ad]), real)
  const hosted = span(1, 6).map((n) => `https://i.ibb.co/a/${n}.jpg`)
  assert.deepEqual(withoutBanners(hosted), hosted, 'a chapter that lives there')
  assert.deepEqual(withoutBanners([real[0], ad]), [real[0], ad], 'too few to tell')
})

test('ManhuaPlus and WeebCentral: the page list comes from the address their own page asks', async () => {
  const c = 'https://manhuaplus.org/manga/hero/chapter-1'
  const s = site({
    [c]: '<link href="/themes/liliana/x.css"><script>const CHAPTER_ID = 5;</script>',
    'https://manhuaplus.org/ajax/image/list/chap/5': JSON.stringify({
      status: true,
      html:
        '<div data-index="1"><a class="readImg"><img src="https://p.example/2.jpg"></a></div>' +
        '<div data-index="0"><a class="readImg"><img src="https://p.example/1.jpg"></a></div>'
    })
  })
  const r = await plainChapter(s.get, c)
  assert.deepEqual(r.chapter?.pages, ['https://p.example/1.jpg', 'https://p.example/2.jpg'])
  assert.equal(r.chapter?.exact, true)

  const w = 'https://weebcentral.com/chapters/ABC1'
  const list = w + '/images?is_prev=False&current_page=1&reading_style=long_strip'
  const r2 = await plainChapter(
    site({ [w]: '<html></html>', [list]: '<img alt="Page 1" src="https://p.example/a.png">' }).get,
    w
  )
  assert.deepEqual(r2.chapter?.pages, ['https://p.example/a.png'])
})

test('WeebCentral: every chapter is listed, whatever it is called, and seasons are kept apart', async () => {
  const u = 'https://weebcentral.com/series/ABC/Heart-Gear'
  const listUrl = 'https://weebcentral.com/series/ABC/full-chapter-list'
  const row = (id: string, name: string): string =>
    '<a href="/chapters/' +
    id +
    '"><span class="me-2"><img></span><span class="grow flex"><span class="">' +
    name +
    '</span><span><svg></svg><span>Last Read</span></span></span><time>2024</time></a>'
  const names = ['S2 - Chapter 2', 'S2 - Chapter 1', '# 52', 'Volume 3', 'Chapter 2', 'Chapter 1']
  const list = names.map((n, i) => row('C' + i, n)).join('')
  const long = site({
    [u]:
      '<h1>Heart Gear</h1>' +
      row('C0', names[0]) +
      '<button hx-get="' +
      listUrl +
      '">Show All Chapters</button>',
    [listUrl]: list
  })
  const d = await wholeSeries(long.get, { chapterRe: RE }, u, 'heartgear')
  assert.deepEqual(
    d?.chapters.map((c) => c.title),
    names
  )
  assert.equal(d?.chapters[0].url, 'https://weebcentral.com/chapters/C0')
  const short = site({ [u]: '<h1>Heart Gear</h1>' + list })
  assert.equal(
    (await wholeSeries(short.get, { chapterRe: RE }, u, 'heartgear'))?.chapters.length,
    6
  )
  const none = site({ [u]: '<h1>Heart Gear</h1>' })
  assert.equal(await wholeSeries(none.get, { chapterRe: RE }, u, 'heartgear'), null)
})
