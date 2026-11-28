/*
 * The strict test a site must pass, completely, to be on the web version (WEB_SITES in webCatalog.ts): up to 8 series,
 * newest and oldest chapter of each, with the first, middle and last picture loading without saying where they are
 * shown. A picture that turns up in several chapters is an advert or a cover, not a page.
 *
 *   npm run test:sites -- [site id ...]                          from this computer
 *   WORKER_URL=https://... ORIGIN=https://... npm run test:sites -- [site id ...]   through the real Worker
 *   CANDIDATES=found.json npm run test:sites                     the sites tools/web-find.ts found instead
 *
 * Each series' name and cover (what the catalog shows) are checked too: the cover must load, the name must not be the
 * address with its spaces missing. "needs referrer" means the pictures only load through the Worker.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { wholeSeries } from '../src/core/wholeSeries.ts'
import { parseSeriesMeta, upgradeCover } from '../src/core/staticParse.ts'
import { plainChapter } from '../src/core/chapter.ts'
import { titleFromUrl } from '../src/core/chapters.ts'

const RE = '(?:chapter|chap|ch|episode|ep|read)[-_/ ]?\\d'
const S = (id: string, base: string, paths: string[], re = RE, ref = false) => ({
  id,
  base,
  re,
  ref,
  urls: paths.map((p) => base + p)
})
const KNOWN = [
  S(
    'webtoonclub-com',
    'https://webtoonclub.com/',
    [
      'i-reincarnated-as-a-legendary-surgeon',
      'my-damned-xxx',
      'tribulations-of-myriad-clans',
      'olympian',
      'one-in-seven-billion-irregular-one-of-a-kind-irregular',
      'lightning-front',
      'the-lady-gives-white-rice-only-to-me',
      'ms-mystic'
    ].map((x) => 'webtoon/' + x)
  ),
  S(
    'olympustaff-com',
    'https://olympustaff.com/',
    [
      'forced-to-become-the-villains-son-in-law',
      'PMU',
      'unknown-code',
      '44th-period-survival-class',
      'the-tang-clan-chronicles',
      'emperor-of-fortune',
      'TRF',
      'my-very-own-akashic-records'
    ].map((x) => 'series/' + x)
  ),
  S(
    'mangafreak',
    'https://ww3.mangafreak.me/',
    [
      'Shoujo_Shounen_Gakkyuudan',
      'Kimetsu_No_Yaiba_Rengoku_Kyoujurou_Gaiden',
      'Stop_Bullying_Me',
      'Onani_Master_Kurosawa',
      'Isekai_Demo_Bunan_Ni_Ikitai_Shoukougun',
      'Onegai_Sensei',
      '3_Street_Of_Mysteries',
      'Ym'
    ].map((x) => 'Manga/' + x),
    '/Read1_'
  ),
  S('kuramanga-com', 'https://kuramanga.com/', [
    'ratherthanthesonilltakethefather',
    'joseonsbanonmarriage',
    'ourkinkynewlywedlife',
    'afirstofsummers',
    'maid',
    'redshirt',
    'solospellcaster',
    'behindthecurtains'
  ]),
  S(
    'projectsuki-com',
    'https://projectsuki.com/',
    ['174093', '153803', '63609', '5103', '173115', '198712', '31892', '175045'].map(
      (x) => 'book/' + x
    )
  ),
  S(
    'azorafly-com',
    'https://azorafly.com/',
    [
      'the-marriage-contract-ended-but-i-had-a-daughter',
      "i-don't-want-to-break-up!",
      'our-school-quarterback-is-dating-a-study-addict',
      'the-extra-decided-to-be-fake',
      'surviving-as-a-maid-in-horror-game1',
      'the-grand-duke-has-awakened-in-a-strange-place',
      'spy-aracari',
      'gangnam-sink'
    ].map((x) => 'series/' + x)
  ),
  S(
    'mangadar-com',
    'https://mangadar.com/',
    [
      'totara',
      'a-sharp-eyed-classmate',
      'full-time-awakening',
      'i-have-a-dragons-heart',
      'my-boss-doesnt-have-face',
      'my-possession-became-a-ghost-story',
      'today-the-madam-wants-a-divorce',
      'melody-of-the-deadwood'
    ].map((x) => 'manga/' + x + '/')
  ),
  S(
    'mangapill-com',
    'https://mangapill.com/',
    [
      '6799/ichinose-ke-no-taizai',
      '8722/boyish-kanojo-ga-kawaisugiru',
      '6775/koi-wa-ii-kara-nemuritai',
      '2634/koi-wa-sekai-seifuku-no-ato-de',
      '828/corpse-party-another-child',
      '1783/honzuki-no-gekokujou',
      '3450/pine-in-the-flower-garden',
      '51/3-street-of-mysteries'
    ].map((x) => 'manga/' + x),
    RE,
    true
  ),
  S(
    'rocksmanga-com',
    'https://rocksmanga.com/',
    [
      'the-maniacs-are-obsessed-with-the-fake',
      'amusement-park-baki-side-story',
      'montage',
      'embers',
      'jagaaaaaan',
      'noise',
      'datenshi-koumori-kun-no-junai',
      'atelier-of-witch-hat'
    ].map((x) => 'manga/' + x)
  ),
  S(
    'flamecomics-xyz',
    'https://flamecomics.xyz/',
    ['28', '129', '72', '52', '50', '15', '106', '127'].map((x) => 'series/' + x)
  ),
  S(
    'vortexscans-org',
    'https://vortexscans.org/',
    [
      "an-extraordinary-lawyer's-subspace",
      'zig-the-blacksmith',
      'dog-eat-dog',
      'the-return-of-the-unrivaled-genius-ranker',
      "devely's-healing-time",
      'the-zerg-overlord-w351mf0b',
      'the-outlaws-0'
    ].map((x) => 'series/' + x)
  ),
  S(
    'mangaread-org',
    'https://www.mangaread.org/',
    [
      'i-have-a-billion-achievements',
      'cell',
      'delivery-man-from-murim',
      'the-lone-sss-class-summoner',
      'jichou-shinai-motoyuusha-no-tsuyokute-tanoshii-new-game',
      'kuro-no-maou',
      'ore-no-saenai-osananajimi-ga-s-rank-yuusha-ni-natteita-ken',
      'estio'
    ].map((x) => 'manga/' + x + '/')
  ),
  S(
    'manhuaplus-org',
    'https://manhuaplus.org/',
    [
      'somebody-stop-the-pope',
      'absolute-regression',
      'when-the-system-opens-after-the-age-of-100-all-grandchildren-kneel-upon-the-mountains',
      'legend-of-star-general',
      'catastrophic-necromancerkjahsd',
      'the-reincarnated-assassin-is-a-swordmaster',
      'the-turn-bound-mage',
      'myst-might-mayhem'
    ].map((x) => 'manga/' + x)
  )
]
const only = process.argv.slice(2)
const SITES: (typeof KNOWN)[number][] = process.env.CANDIDATES
  ? (
      JSON.parse(readFileSync(process.env.CANDIDATES, 'utf8')) as {
        id: string
        base: string
        urls: string[]
      }[]
    )
      .filter((c) => c.urls.length > 0)
      .map((c) => ({ id: c.id, base: c.base, re: RE, ref: false, urls: c.urls }))
  : KNOWN
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const WORKER = process.env.WORKER_URL ?? ''
const ORIGIN = process.env.ORIGIN ?? ''
const get = async (url: string, method = 'GET') => {
  await sleep(WORKER ? 500 : 300)
  if (WORKER) {
    const r = await fetch(
      `${WORKER}/page?u=${encodeURIComponent(url)}${method === 'POST' ? '&m=post' : ''}`,
      { headers: { Origin: ORIGIN } }
    )
    const b = (await r.json()) as { status: number; html: string; finalUrl: string; error?: string }
    if (!r.ok) throw new Error(`Worker ${r.status}: ${b.error}`)
    return b
  }
  const r = await fetch(url, {
    method,
    signal: AbortSignal.timeout(20000),
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,*/*;q=0.8',
      ...(method === 'POST'
        ? { 'X-Requested-With': 'XMLHttpRequest', Referer: new URL(url).origin + '/' }
        : {})
    }
  })
  return { status: r.status, html: await r.text(), finalUrl: r.url || url }
}
const pic = async (u: string, referer?: string) => {
  try {
    // (a site whose pictures need it: through the Worker's /img, as on the website)
    const at =
      WORKER && referer
        ? `${WORKER}/img?u=${encodeURIComponent(u)}&r=${encodeURIComponent(referer)}`
        : u
    const r = await fetch(at, {
      signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': UA, Accept: 'image/*', ...(referer ? { Referer: referer } : {}) }
    })
    const b = new Uint8Array(await r.arrayBuffer())
    const n = b.byteLength
    const type = r.headers.get('content-type') ?? ''
    // (a browser also shows a picture sent as "some file", unless the site forbids guessing)
    const guessed =
      type.startsWith('binary/') || type === 'application/octet-stream' || type === ''
        ? !r.headers.get('x-content-type-options') &&
          ((b[0] === 0xff && b[1] === 0xd8) ||
            (b[0] === 0x89 && b[1] === 0x50) ||
            (b[0] === 0x52 && b[8] === 0x57))
        : false
    return r.ok && (type.startsWith('image/') || guessed) && n > 200
      ? ''
      : `${r.status} ${(r.headers.get('content-type') ?? '').split(';')[0]} ${n}B`
  } catch (e: any) {
    return 'error ' + String(e?.message ?? e).slice(0, 40)
  }
}

const all: any[] = []
const check = async (s: (typeof SITES)[number]): Promise<void> => {
  const bad: string[] = []
  let seriesOk = 0,
    chOk = 0,
    chTried = 0
  const counts: number[] = []
  let coverOk = 0
  let needsRef = 0
  const seen = new Map<string, Set<string>>() // picture address -> chapters it appeared in
  for (const url of s.urls) {
    const tag = url.slice(s.base.length).slice(0, 34)
    try {
      const slug = titleFromUrl(url)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '')
      const d = await wholeSeries(get, { chapterRe: s.re }, url, slug)
      if (!d || !d.chapters.length) {
        const st = (await get(url)).status
        bad.push(`${tag}: no chapter list (page ${st})`)
        continue
      }
      seriesOk++
      const m = parseSeriesMeta((await get(url)).html, url)
      const name = m.title.trim()
      const cover = m.cover ? await pic(upgradeCover(m.cover), s.ref ? s.base : undefined) : 'none'
      // (the website tries the smaller original when the bigger one fails)
      const small = cover && m.cover ? await pic(m.cover, s.ref ? s.base : undefined) : cover
      if (!small && name.length > 1) coverOk++
      else bad.push(`${tag}: name "${name.slice(0, 40)}" cover ${small || 'ok'}`)
      const pick =
        d.chapters.length > 1 ? [d.chapters[0], d.chapters[d.chapters.length - 1]] : [d.chapters[0]]
      for (const c of pick) {
        chTried++
        const { chapter, fault } = await plainChapter(get, c.url)
        if (fault || !chapter) {
          bad.push(
            `${tag} ${c.title}: ${fault ? fault.kind + ' ' + fault.detail.slice(0, 50) : 'no page'}`
          )
          continue
        }
        if (chapter.locked) {
          bad.push(`${tag} ${c.title}: LOCKED by the site`)
          continue
        }
        const p: string[] = chapter.pages
        counts.push(p.length)
        for (const u of new Set(p)) {
          if (!seen.has(u)) seen.set(u, new Set())
          seen.get(u)!.add(c.url)
        }
        if (!p.length) {
          bad.push(`${tag} ${c.title}: 0 pages`)
          continue
        }
        const tries = [...new Set([p[0], p[p.length >> 1], p[p.length - 1]])]
        const errs: string[] = []
        for (const u of tries) {
          const e = await pic(u, s.ref ? s.base : undefined)
          if (e && !WORKER && !s.ref && !(await pic(u, s.base))) {
            needsRef++
            errs.push('needs referrer ' + new URL(u).hostname)
          } else if (e) errs.push(e)
        }
        if (errs.length)
          bad.push(`${tag} ${c.title}: ${p.length} pages, picture ${errs.join(', ')}`)
        else chOk++
      }
    } catch (e: any) {
      bad.push(`${tag}: ${String(e?.message ?? e).slice(0, 60)}`)
    }
  }
  const repeated = [...seen.entries()]
    .filter(([, v]) => v.size > 1)
    .map(([u, v]) => `${v.size}x ${u.slice(0, 90)}`)
  const row = {
    id: s.id,
    series: `${seriesOk}/${s.urls.length}`,
    chapters: `${chOk}/${chTried}`,
    covers: `${coverOk}/${seriesOk}`,
    needsRef,
    pageCounts: counts.join(','),
    repeated: repeated.slice(0, 4),
    repeatedTotal: repeated.length,
    bad
  }
  all.push(row)
  console.log(
    `\n${s.id}: series ${row.series} · chapters ${row.chapters} · covers ${row.covers} · pages [${row.pageCounts}]${repeated.length ? ` · REPEATED ${repeated.length}: ${repeated.slice(0, 2).join(' ; ')}` : ''}`
  )
  for (const b of bad) console.log('   - ' + b)
}
const todo = SITES.filter((s) => !only.length || only.includes(s.id))
// through the Worker one at a time (it limits each visitor); from here the sites are separate, so side by side
if (WORKER) for (const s of todo) await check(s)
else {
  const queue = [...todo]
  await Promise.all(
    Array.from({ length: 15 }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) await check(s)
    })
  )
}
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(all, null, 1))
