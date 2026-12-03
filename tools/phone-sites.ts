/*
 * Which sites the iPhone version comes with: each site of the "Popular sites" list (and the Windows app's own ready-made
 * ones) is added the iPhone's way (src/core/siteFind.ts, pages read as sent, no browser) and then really read: a list
 * page, a series' chapters and a chapter's pictures. Sites that pass completely are written to
 * src/phone/presets.json and come already added; the others stay one tap away in the list, added on the phone itself.
 *
 *   npm run phone:sites                  all of them (a few minutes; one site at a time, gently)
 *   npm run phone:sites -- <host> ...    only these
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { CHALLENGE_ERROR, findSite, isChallenge, type SiteDef } from '../src/core/siteFind.ts'
import { parseSeriesList } from '../src/core/staticParse.ts'
import { wholeSeries } from '../src/core/wholeSeries.ts'
import { plainChapter } from '../src/core/chapter.ts'
import { WEB_FEEDS, feedChapter, feedList, feedSeries } from '../src/core/feed.ts'
import { titleFromUrl } from '../src/core/chapters.ts'
import type { GetPage } from '../src/core/series.ts'
import { SITE_DIRECTORY } from '../src/renderer/src/siteDirectory.ts'
import { WEB_SITES } from './webCatalog.ts'
import { BUILTIN_SOURCES } from '../src/core/builtinSites.ts'
import { isNavUrl } from '../src/core/titleTidy.ts'
import { addVote, isBlocked, isCareless, noVotes, unpackNames } from '../src/core/contentFilter.ts'
import { normalizeTitle } from '../src/core/repair.ts'

/** The content filter's name list: a site whose titles are mostly adult content is left out of the iPhone app. */
const names = unpackNames(readFileSync('resources/content-filter.bin'))
const ADULT_SHARE = 0.2
const SKIP = 'src/phone/skip.json'
import { UA, getRaw, sleep } from './webNet.ts'

const OUT = 'src/phone/presets.json'
const host = (u: string): string => new URL(u).hostname.replace(/^www\./, '')
/** English sites of the online catalog stay there; Arabic ones come built into the phone (read by the phone itself). */
const inCloud = new Set(WEB_SITES.filter((s) => s.lang !== 'ar').map((s) => host(s.base)))

const get: GetPage = async (url, method = 'GET') => {
  const r = await getRaw(url, 20000, method)
  await sleep(400) // gently
  return { status: r.status, html: r.buf.toString('utf8'), finalUrl: r.finalUrl }
}

async function pictureLoads(img: string, referer: string): Promise<boolean> {
  try {
    const r = await fetch(img, {
      headers: { 'User-Agent': UA, Referer: referer, Accept: 'image/*' }
    })
    const b = new Uint8Array(await r.arrayBuffer())
    return r.ok && b.length > 1000
  } catch {
    return false
  }
}

const slug = (url: string): string =>
  titleFromUrl(url)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

/** Reads the site the way the phone will. Null when all of it works; else what didn't. */
async function check(def: SiteDef): Promise<string | null> {
  let adultSeen = 0
  const origin = new URL(def.baseUrl).origin
  let series: string[] = []
  let titles: string[] = []
  if (def.api) {
    const l = await feedList(get, def.api, origin, 1)
    series = l.items.map((i) => i.url)
    titles = l.items.map((i) => i.title)
  } else if (def.maxPages > 0) {
    const first = (def.listTemplates?.[0] ?? def.listTemplate).replace('{n}', '1')
    const r = await get(first)
    if (isChallenge(r.html)) return CHALLENGE_ERROR
    if (r.status >= 400) return `list page answered ${r.status}`
    const list = parseSeriesList(r.html, r.finalUrl || first, def.seriesRe).filter(
      (x) => !isNavUrl(x.url)
    )
    series = list.map((x) => x.url)
    titles = list.map((x) => x.title).filter(Boolean)
  } else if (def.sitemaps?.length) {
    const r = await get(def.sitemaps[0])
    const re = new RegExp(def.seriesRe)
    series = [...r.html.matchAll(/<loc>([^<]+)<\/loc>/g)]
      .map((m) => m[1].trim())
      .filter((u) => re.test(u))
  }
  series = [...new Set(series)].filter((u) => !isNavUrl(u))
  const outByName = titles.filter((t) => isBlocked(normalizeTitle(t), t, noVotes(), names)).length
  if (titles.length >= 5 && outByName / titles.length >= ADULT_SHARE)
    return `ADULT: ${outByName} of ${titles.length} titles on its first list page are adult content`
  if (series.length < 5) return `only ${series.length} titles on the first list page`
  let read = 0
  let last = ''
  for (const s of [
    series[0],
    series[1],
    series[Math.floor(series.length / 2)],
    series[series.length - 1]
  ]) {
    const d = def.api
      ? await feedSeries(get, def.api, origin, s)
      : await wholeSeries(get, { chapterRe: def.chapterRe }, s, slug(s)).catch(() => null)
    if (!d || d.chapters.length === 0) {
      last = `no chapters for ${s}`
      continue
    }
    const v = noVotes()
    addVote(v, d.genres ?? [], isCareless(def.baseUrl))
    if (isBlocked(normalizeTitle(d.title), d.title, v, names)) adultSeen++
    if (++read < 2) continue // (two series must open, not just one)
    const ch = d.chapters[0].url
    let pages: string[]
    if (def.api) pages = (await feedChapter(get, def.api, origin, ch)).pages
    else {
      const c = await plainChapter(get, ch)
      if (c.fault) return `chapter ${ch}: ${c.fault.detail}`
      if (c.chapter?.locked) continue // (a paid chapter: try the next series)
      pages = c.chapter?.pages ?? []
    }
    if (pages.length === 0) return `no pictures in ${ch}`
    if (!(await pictureLoads(pages[0], def.baseUrl))) return `picture doesn't load: ${pages[0]}`
    if (adultSeen > 0) return 'ADULT: a series it opens is adult content'
    return null
  }
  return last || 'every chapter tried was locked'
}

/**
 * A site with lists in both languages (/ar/ and /en/, like Fastest Manga) reads only the one it is listed under, so
 * choosing Arabic in Discover never shows its English titles (and a title isn't there twice, once in each language).
 */
function oneLanguage(def: SiteDef, lang: 'ar' | 'en'): void {
  const other = lang === 'ar' ? 'en' : 'ar'
  const lists = def.listTemplates ?? [def.listTemplate]
  const mine = lists.filter((l) => l.includes(`/${lang}/`))
  if (mine.length === 0 || !lists.some((l) => l.includes(`/${other}/`))) return
  def.listTemplate = mine[0]
  if (mine.length > 1) def.listTemplates = mine
  else delete def.listTemplates
  def.seriesRe = def.seriesRe.replace(/\(\?:(?:ar\|en|en\|ar)\)/g, lang)
}

/**
 * A site that also has list pages keeps its sitemap only if a series address from it opens as it is (Asura's sitemap
 * lists old addresses that move to new ones: every title showed up twice).
 */
async function sitemapOpens(def: SiteDef): Promise<void> {
  if (!def.sitemaps?.length || def.maxPages <= 0) return
  const r = await get(def.sitemaps[0]).catch(() => null)
  const re = new RegExp(def.seriesRe)
  const first = [...(r?.html ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1].trim())
    .find((u) => re.test(u))
  const r2 = first ? await get(first).catch(() => null) : null
  const same = (a: string, b: string): boolean => a.replace(/\/$/, '') === b.replace(/\/$/, '')
  if (!first || !r2 || r2.status >= 400 || (r2.finalUrl && !same(r2.finalUrl, first))) delete def.sitemaps
}

const only = process.argv.slice(2)
const known = new Map<string, SiteDef>(BUILTIN_SOURCES.map((b) => [host(b.baseUrl), b as SiteDef]))
const cands = [
  ...SITE_DIRECTORY,
  ...BUILTIN_SOURCES.filter(
    (b) => !SITE_DIRECTORY.some((d) => host(d.url) === host(b.baseUrl))
  ).map((b) => ({
    name: b.name,
    url: b.baseUrl,
    lang: (/fastestmanga|baetoon/.test(b.baseUrl) ? 'ar' : 'en') as 'ar' | 'en'
  })),
  ...WEB_SITES.filter(
    (w) => w.lang === 'ar' && !SITE_DIRECTORY.some((d) => host(d.url) === host(w.base))
  ).map((w) => ({ name: w.name, url: w.base, lang: 'ar' as const }))
]
  .filter((s) => !inCloud.has(host(s.url)))
  .filter((s) => only.length === 0 || only.includes(host(s.url)))
const old: (SiteDef & { lang: 'ar' | 'en' })[] = (() => {
  try {
    return JSON.parse(readFileSync(OUT, 'utf8'))
  } catch {
    return []
  }
})()
/** Left out of the phone's Popular sites list: 'adult' content, a 'check' (verify you are human) it can't pass, or a
 * 'fail' (this test didn't pass, so a tap would add a site that doesn't work). */
const skip = new Map<string, 'adult' | 'check' | 'fail'>(
  only.length > 0
    ? (() => {
        try {
          return Object.entries(
            JSON.parse(readFileSync(SKIP, 'utf8')) as Record<string, 'adult' | 'check' | 'fail'>
          ).filter(([x]) => !only.includes(x))
        } catch {
          return []
        }
      })()
    : []
)
const keep = new Map(old.filter(() => only.length > 0).map((d) => [host(d.baseUrl), d]))
for (const s of cands) {
  const h = host(s.url)
  keep.delete(h)
  try {
    const k = known.get(h)
    const feed = Object.hasOwn(WEB_FEEDS, new URL(s.url).hostname) ? WEB_FEEDS[new URL(s.url).hostname] : null
    const def: SiteDef = feed
      ? {
          id: h.replace(/\./g, '-'),
          name: s.name,
          baseUrl: s.url,
          listTemplate: '',
          seriesRe: '^' + new URL(s.url).origin.replace(/\./g, '\\.') + '/series/\\d+',
          chapterRe: '',
          maxPages: 0,
          api: feed
        }
      : k
      ? {
          id: k.id,
          name: k.name,
          baseUrl: k.baseUrl,
          listTemplate: k.listTemplate,
          ...(k.listTemplates ? { listTemplates: k.listTemplates } : {}),
          seriesRe: k.seriesRe,
          chapterRe: k.chapterRe,
          maxPages: k.maxPages
        }
      : await findSite(s.url, { get })
    def.name = s.name
    def.lang = s.lang
    oneLanguage(def, s.lang)
    await sitemapOpens(def)
    const why = await check(def)
    if (why) {
      console.log(`✗ ${s.name} (${h}): ${why}`)
      skip.set(
        h,
        why.startsWith('ADULT') ? 'adult' : /verify you are human/.test(why) ? 'check' : 'fail'
      )
    } else {
      console.log(`✓ ${s.name} (${h})`)
      skip.delete(h)
      keep.set(h, { ...def, lang: s.lang })
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.log(`✗ ${s.name} (${h}): ${msg}`)
    skip.set(h, /verify you are human/.test(msg) ? 'check' : 'fail')
  }
}
const out = [...keep.values()].sort(
  (a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)
)
// (left out of the phone's Popular sites list: adult content, a check it can't pass, or a failed test)
writeFileSync(
  SKIP,
  JSON.stringify(Object.fromEntries([...skip].sort()), null, 2) + String.fromCharCode(10)
)
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n')
console.log(`${out.length} sites written to ${OUT}`)
