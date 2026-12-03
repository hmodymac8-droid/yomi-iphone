/*
 * Working out how to read a site from its address, without a browser window: the iPhone version's way of adding a site
 * (the Windows app does the same in src/main/sources.ts, with hidden windows). Everything here is given the page reader
 * to use, so it can be tested on its own and run anywhere:
 *   - `get` reads a page as it is sent (fast)
 *   - `browser`, if there is one, reads it as a browser shows it, after its scripts ran (for sites built in JavaScript)
 * The order is the app's: the site's data feed, its sitemap, then its list pages and how they are numbered. robots.txt
 * is kept to for the sitemap and for scanning the list.
 */
import * as cheerio from 'cheerio'
import type { FeedApiDef } from '../preload/index.d'
import type { GetPage } from './series'
import { parseRobots, type Robots, type Rule } from '../main/robotsLogic'
import {
  bestSeriesShape,
  NOT_SERIES_FILE,
  sitemapFiles,
  sitemapRows,
  type SitemapRow
} from './sitemapLogic'

export const CHAPTER_RE = '(?:chapter|chap|ch|episode|ep|read)[-_/ ]?\\d'

/** How a site is read: what the Windows app keeps in a SourceDef, without what only the app needs. */
export interface SiteDef {
  id: string
  name: string
  baseUrl: string
  lang?: 'ar' | 'en' | 'other'
  /** A list page with {n} for its number (or the page itself when it isn't numbered). */
  listTemplate: string
  /** One list per search letter, for sites only listed through their search. */
  listTemplates?: string[]
  seriesRe: string
  chapterRe: string
  /** How many list pages to read; 0: none (the sitemap or the feed is used). */
  maxPages: number
  sitemaps?: string[]
  api?: FeedApiDef
  /** Its pages are only complete after their scripts ran. */
  browser?: boolean
}

export const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function slugId(url: string): string {
  return new URL(url).hostname
    .replace(/^www\./, '')
    .replace(/[^a-z0-9]+/gi, '-')
    .toLowerCase()
}

export function prettyName(url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, '')
  const base = host.split('.').slice(0, -1).join('.') || host
  return base.charAt(0).toUpperCase() + base.slice(1)
}

/**
 * A "verify you are human" page (nothing can be read there; it is never worked around). Ordinary pages can carry
 * Cloudflare's background script (/cdn-cgi/challenge-platform/scripts/jsd/…) or a captcha on a comment form: those
 * alone don't make a page a check, only a check page's own marks do (or a captcha on a page with almost nothing else).
 */
export function isChallenge(html: string): boolean {
  const head = html.slice(0, 20000)
  if (
    /<title>\s*(?:just a moment|attention required|security verification|ddos-guard|please wait)/i.test(head) ||
    /cf-chl-|cf_chl_|challenge-platform\/(?:h\/|orchestrate)/i.test(head)
  )
    return true
  return html.length < 15000 && /turnstile\/v0|g-recaptcha|hcaptcha\.com/i.test(head)
}

/** The language a page is written in, from its own markup and text. */
export function langOfPage(html: string): 'ar' | 'en' | 'other' {
  const tag = /<html[^>]*\blang=["']?([a-z]{2})/i.exec(html.slice(0, 3000))?.[1]?.toLowerCase()
  if (tag === 'ar') return 'ar'
  const text = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ')
    .slice(0, 60000)
  const arabic = (text.match(/[؀-ۿ]/g) ?? []).length
  const latin = (text.match(/[a-z]/gi) ?? []).length
  if (arabic > 200 && arabic > latin * 0.3) return 'ar'
  if (tag === 'en' || latin > 200) return 'en'
  return 'other'
}

// ---- one page: its series cards, links, how it is numbered ----

export interface Snapshot {
  cards: string[]
  all: string[]
  title: string
  search: { name: string; action: string } | null
}

/** What the Windows app reads off a page in its window, read from the page's markup instead. */
export function snapshotOf(html: string, pageUrl: string): Snapshot {
  const $ = cheerio.load(html)
  const abs = (h: string | undefined): string => {
    if (!h) return ''
    try {
      const u = new URL(h, pageUrl)
      return /^https?:$/.test(u.protocol) ? u.href.split('#')[0] : ''
    } catch {
      return ''
    }
  }
  const cards: string[] = []
  const all = new Set<string>()
  $('a[href]').each((_, a) => {
    const h = abs($(a).attr('href'))
    if (!h) return
    all.add(h)
    if ($(a).find('img').length > 0) cards.push(h)
  })
  const box = $(
    'input[type=search], input[name=q], input[name=s], input[name=query], input[name=keyword], input[name=search]'
  ).first()
  const name = box.attr('name')
  const form = box.closest('form')
  const search = name ? { name, action: abs(form.attr('action')) || pageUrl } : null
  return { cards, all: [...all], title: $('title').first().text().trim(), search }
}

export interface Analysis {
  cards: number
  cardUrls: string[]
  seriesRe: string
  listTemplate: string
  paged: boolean
  links: string[]
  searchForm: { name: string; action: string } | null
}

const isPage2 = (p: URL): boolean =>
  /[?&](page|p|paged)=2(?:&|$)/.test(p.search) || /\/(?:page\/)?2\/?$/.test(p.pathname)

/** How many series a page shows, what their addresses look like and how the page is numbered (as in the app). */
export function analyzeSnapshot(snap: Snapshot, pageUrl: string): Analysis {
  const u = new URL(pageUrl)
  const host = u.hostname
  const groups = new Map<string, Set<string>>()
  for (const href of snap.cards) {
    let p: URL
    try {
      p = new URL(href)
    } catch {
      continue
    }
    if (p.hostname !== host) continue
    const segs = p.pathname.split('/').filter(Boolean)
    if (segs.length === 0) continue
    const key = segs.length === 1 ? `1|*` : `${segs.length}|${segs[0]}`
    if (!groups.has(key)) groups.set(key, new Set())
    groups.get(key)!.add(p.origin + p.pathname)
  }
  // chapter cards ("latest chapters") are not series
  const chapterish = /(chapter|chap|episode|ep|read)[-_/ ]?\d|\/chapters?\//i
  const numberTail = (path: string): boolean => {
    const s = path.split('/').filter(Boolean)
    return (
      s.length >= 3 && /^\d+(?:[._-]\d+)?$/.test(s[s.length - 1]) && !/^\d+$/.test(s[s.length - 2])
    )
  }
  const isChapterGroup = (set: Set<string>): boolean =>
    [...set].filter((x) => {
      const p = new URL(x).pathname
      return chapterish.test(p) || numberTail(p)
    }).length >
    set.size * 0.4
  const best = [...groups.entries()]
    .filter(([, set]) => !isChapterGroup(set))
    .sort((a, b) => b[1].size - a[1].size)[0]
  const empty: Analysis = {
    cards: 0,
    cardUrls: [],
    seriesRe: '',
    listTemplate: pageUrl,
    paged: false,
    links: snap.all,
    searchForm: snap.search
  }
  if (!best) return empty

  const [countStr, first] = best[0].split('|')
  const count = Number(countStr)
  const origin = escapeRe(u.origin)
  const seriesRe =
    count === 1
      ? `^${origin}/[^/?#]+/?$`
      : `^${origin}/${escapeRe(first)}/${Array(count - 1)
          .fill('[^/?#]+')
          .join('/')}/?$`
  const seriesTest = new RegExp(seriesRe)
  const next = snap.all
    .map((h) => {
      try {
        const p = new URL(h)
        if (p.hostname !== host || !isPage2(p)) return null
        if (/[?&](page|p|paged)=2(?:&|$)/.test(p.search) || /\/page\/2\/?$/.test(p.pathname))
          return { h, rank: 2 }
        const parent = p.origin + p.pathname.replace(/\/?2\/?$/, '')
        if (
          (count > 1 && seriesTest.test(parent)) ||
          best[1].has(parent) ||
          best[1].has(parent + '/')
        )
          return null
        return { h, rank: 1 }
      } catch {
        return null
      }
    })
    .filter((x): x is { h: string; rank: number } => !!x)
    .sort((a, b) => b.rank - a.rank)[0]?.h
  let listTemplate = pageUrl
  if (next) {
    const p = new URL(next)
    listTemplate = /[?&](page|p|paged)=2(?:&|$)/.test(p.search)
      ? next.replace(/([?&](?:page|p|paged)=)2(?=&|$)/, '$1{n}')
      : next.replace(/2(\/?)$/, '{n}$1')
  }
  return {
    cards: best[1].size,
    cardUrls: [...best[1]],
    seriesRe,
    listTemplate,
    paged: !!next,
    links: snap.all,
    searchForm: snap.search
  }
}

const LIST_PAGE =
  /^\/(browse|browser|all|list|manga-?list|mangas?|manhwas?|manhuas?|webtoons?|series|index|directory|library|catalog|comics?|titles|latest|search|explore|advanced-search|genres?|az|a-z)(\/|$)/i

export function derivedListUrl(seriesUrls: string[], origin: string): string | null {
  for (const s of seriesUrls) {
    try {
      const segs = new URL(s).pathname.split('/').filter(Boolean)
      if (segs.length >= 2) return `${origin}/${segs[0]}/`
    } catch {
      /* skip */
    }
  }
  return null
}

export function listCandidates(links: string[], host: string, current: string): string[] {
  const out = new Map<string, string>()
  for (const h of links) {
    let p: URL
    try {
      p = new URL(h)
    } catch {
      continue
    }
    if (p.hostname !== host) continue
    if (!LIST_PAGE.test(p.pathname)) continue
    if (p.pathname.split('/').filter(Boolean).length > 1) continue
    const clean = p.origin + p.pathname.replace(/\/$/, '')
    if (clean === current.replace(/\/$/, '')) continue
    if (!out.has(clean)) out.set(clean, p.search ? clean : h)
  }
  return [...out.values()]
}

/** The usual forms of "page 2" of a list whose numbers are buttons, not links. */
export function pageTwoGuesses(pageUrl: string): { url: string; template: string }[] {
  const u = new URL(pageUrl)
  const withParam = new URL(pageUrl)
  withParam.searchParams.set('page', '2')
  return [
    { url: withParam.toString(), template: withParam.toString().replace(/([?&]page=)2/, '$1{n}') },
    {
      url: u.origin + u.pathname.replace(/\/$/, '') + '/page/2/',
      template: u.origin + u.pathname.replace(/\/$/, '') + '/page/{n}/'
    }
  ]
}

// ---- robots.txt ----

const robotsCache = new Map<string, Promise<Robots>>()
export function robotsOf(get: GetPage, origin: string): Promise<Robots> {
  let p = robotsCache.get(origin)
  if (!p) {
    p = get(origin + '/robots.txt')
      .then((r) =>
        r.status === 200 && !/<html/i.test(r.html.slice(0, 300))
          ? parseRobots(r.html)
          : { rules: [], sitemaps: [] }
      )
      .catch(() => ({ rules: [], sitemaps: [] }))
    robotsCache.set(origin, p)
  }
  return p
}
export async function robotsAllow(get: GetPage, url: string): Promise<boolean> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const { rules } = await robotsOf(get, u.origin)
  const path = u.pathname + u.search
  let best: Rule | null = null
  for (const r of rules) {
    if (!r.re.test(path)) continue
    if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r
  }
  return best ? best.allow : true
}

// ---- sitemaps ----

async function readXml(get: GetPage, url: string): Promise<string | null> {
  const r = await get(url).catch(() => null)
  if (!r || r.status !== 200) return null
  return /<(urlset|sitemapindex)[\s>]/.test(r.html.slice(0, 5000)) ? r.html : null
}
export async function readSitemap(get: GetPage, url: string): Promise<SitemapRow[]> {
  const xml = await readXml(get, url)
  return xml ? sitemapRows(xml) : []
}

/** The site's sitemap files that list its series, and what a series address looks like there. */
export async function findSitemap(
  get: GetPage,
  origin: string
): Promise<{ files: string[]; seriesRe: string } | null> {
  const base = new URL(origin).origin
  const robots = await robotsOf(get, base)
  const cands = [
    ...new Set([
      ...robots.sitemaps,
      base + '/sitemap.xml',
      base + '/sitemap_index.xml',
      base + '/wp-sitemap.xml'
    ])
  ]
    .filter((c) => !/\.gz(?:$|\?)/i.test(c)) // (packed files can't be read as text here)
    .slice(0, 5)
  const one = async (
    cand: string
  ): Promise<{ files: string[]; seriesRe: string; score: number } | null> => {
    if (!(await robotsAllow(get, cand))) return null
    const xml = await readXml(get, cand)
    if (!xml) return null
    const files = (sitemapFiles(xml) ?? [cand]).filter((f) => !/\.gz(?:$|\?)/i.test(f))
    const groups = new Map<string, string[]>()
    for (const f of files.slice(0, 400)) {
      const key = f.replace(/\d+/g, '#')
      groups.set(key, [...(groups.get(key) ?? []), f])
    }
    let best: { files: string[]; seriesRe: string; score: number } | null = null
    for (const [key, group] of [...groups.entries()].slice(0, 8)) {
      if (NOT_SERIES_FILE.test(key.slice(base.length))) continue
      const rows = group[0] === cand ? sitemapRows(xml) : await readSitemap(get, group[0])
      const shape = bestSeriesShape(
        base,
        rows.map((r) => r.loc)
      )
      if (!shape) continue
      const score = shape.count * group.length
      if (!best || score > best.score) best = { files: group, seriesRe: shape.re, score }
    }
    return best
  }
  const found = await Promise.race([
    Promise.all(cands.map((c) => one(c).catch(() => null))),
    sleep(15000).then(() => [] as null[])
  ])
  const hit = found.find((x) => x)
  return hit ? { files: hit.files, seriesRe: hit.seriesRe } : null
}

// ---- a data feed behind a JavaScript-app site ----

async function feedAnswers(get: GetPage, base: string): Promise<boolean> {
  try {
    const r = await get(base + 'series/?page=1&page_size=1')
    const d =
      r.status === 200
        ? (JSON.parse(r.html) as { count?: unknown; results?: { id?: unknown; title?: unknown }[] })
        : null
    const first = d && Array.isArray(d.results) ? d.results[0] : null
    if (
      !d ||
      typeof d.count !== 'number' ||
      !first ||
      typeof first.id !== 'number' ||
      typeof first.title !== 'string'
    )
      return false
    const c = await get(base + `chapters/?serie=${first.id}&page_size=1`)
    const cd =
      c.status === 200 ? (JSON.parse(c.html) as { count?: unknown; results?: unknown }) : null
    return !!cd && typeof cd.count === 'number' && Array.isArray(cd.results)
  } catch {
    return false
  }
}

export async function findFeed(
  get: GetPage,
  origin: string,
  home: string
): Promise<FeedApiDef | null> {
  if (
    !/\/_next\/static\/|__NUXT__|\/_nuxt\/|__sveltekit|ng-version=|\/static\/js\/[^"']+\.js/i.test(
      home
    )
  )
    return null
  const started = Date.now()
  const tried = new Set<string>()
  const found: string[] = []
  const collect = (text: string): void => {
    const add = (raw: string): void => {
      const base = raw.endsWith('/') ? raw : raw + '/'
      if (!tried.has(base)) {
        tried.add(base)
        found.push(base)
      }
    }
    for (const m of text.matchAll(/baseURL\s*:\s*["'`](https?:\/\/[^"'`]+)["'`]/g)) add(m[1])
    for (const m of text.matchAll(
      /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}\/(?:[a-z0-9_-]+\/){0,3}api\/(?:v\d+\/){0,2}/gi
    ))
      add(m[0])
  }
  const tryFound = async (): Promise<FeedApiDef | null> => {
    while (found.length > 0) {
      const base = found.shift()!
      if (await feedAnswers(get, base)) return { kind: 'series-feed', base }
    }
    return null
  }
  collect(home)
  let hit = await tryFound()
  if (hit) return hit
  const hostKey = (u: string): string => new URL(u).hostname.replace(/^www\./, '')
  const scripts = [
    ...new Set(
      [...home.matchAll(/(?:src|href)=["']([^"']+\.js)(?:\?[^"']*)?["']/g)].map((m) => m[1])
    )
  ]
    .map((s) => {
      try {
        return new URL(s, origin + '/').href
      } catch {
        return ''
      }
    })
    .filter((u) => u && hostKey(u) === hostKey(origin))
    .slice(0, 40)
  for (let i = 0; i < scripts.length && !hit && Date.now() - started < 10000; i += 8) {
    const texts = await Promise.all(
      scripts.slice(i, i + 8).map((u) =>
        get(u)
          .then((r) => r.html)
          .catch(() => '')
      )
    )
    for (const t of texts) collect(t.length > 4_000_000 ? '' : t)
    hit = await tryFound()
  }
  if (hit) return hit
  collect(`${origin}/api/`)
  return tryFound()
}

// ---- adding a site ----

export interface FindIo {
  /** Reads a page as sent. */
  get: GetPage
  /** Reads a page after its scripts ran (none: only what is sent is read). */
  browser?: GetPage
  stage?: (msg: string) => void
}

export const CHALLENGE_ERROR =
  'This site shows a "verify you are human" check, so Yomi can\'t read it on this device.'
export const NO_LIST_ERROR =
  "Couldn't find a list of series on that page. Paste the site's 'all series / browse' page address instead."

/**
 * How to read a site, from any of its addresses. `known` is checked first (sites Yomi already knows how to read).
 * Throws with a sentence for the person when the site can't be read.
 */
export async function findSite(input: string, io: FindIo, known: SiteDef[] = []): Promise<SiteDef> {
  const u = new URL(input)
  if (!/^https?:$/.test(u.protocol)) throw new Error('That is not a website address.')
  const host = u.hostname.replace(/^www\./, '')
  const ready = known.find((k) => new URL(k.baseUrl).hostname.replace(/^www\./, '') === host)
  if (ready) return ready
  const stage = io.stage ?? ((): void => undefined)
  const base = {
    id: slugId(input),
    name: prettyName(input),
    baseUrl: u.origin + '/',
    chapterRe: CHAPTER_RE
  }

  stage('Checking the site for a sitemap and reading its pages…')
  const planP = findSitemap(io.get, u.origin).catch(() => null)
  const homeR = await io.get(u.origin + '/').catch(() => null)
  const home = homeR && homeR.status < 400 ? homeR.html : ''
  const lang = home ? langOfPage(home) : undefined

  const feed = home ? await findFeed(io.get, u.origin, home).catch(() => null) : null
  if (feed)
    return {
      ...base,
      lang,
      listTemplate: u.origin + '/',
      seriesRe: '^' + escapeRe(u.origin) + '/series/[0-9]+/?$',
      chapterRe: '/chapter/[0-9]+',
      maxPages: 0,
      api: feed
    }

  // a page, read as sent; read like a browser when it shows no series that way (sites built in JavaScript)
  let browserNeeded = false
  let challenged = false
  const look = async (url: string): Promise<Analysis | null> => {
    const plain = !browserNeeded ? await io.get(url).catch(() => null) : null
    if (plain && plain.status < 400) {
      const a = analyzeSnapshot(snapshotOf(plain.html, plain.finalUrl || url), url)
      if (a.cards >= 5) return a
      if (isChallenge(plain.html)) challenged = true
    } else if (plain && (plain.status === 403 || plain.status === 503) && isChallenge(plain.html))
      challenged = true
    if (!io.browser) return null
    const r = await io.browser(url).catch(() => null)
    if (!r || r.status >= 400) return null
    if (isChallenge(r.html)) {
      challenged = true
      return null
    }
    const a = analyzeSnapshot(snapshotOf(r.html, r.finalUrl || url), url)
    if (a.cards >= 5) {
      browserNeeded = true
      challenged = false
    }
    return a
  }

  const score = (a: Analysis | null): number =>
    a && a.cards >= 5 ? (a.paged ? 1000 : 0) + a.cards : -1
  let pick: Analysis = (await look(input)) ?? {
    cards: 0,
    cardUrls: [],
    seriesRe: '',
    listTemplate: input,
    paged: false,
    links: home ? snapshotOf(home, u.origin + '/').all : [],
    searchForm: null
  }
  let listTemplates: string[] | undefined
  if (!(pick.cards >= 5 && pick.paged)) {
    stage('Looking for the site’s full list of series…')
    const derived = derivedListUrl(pick.cardUrls, u.origin)
    const cands = [
      ...(derived ? [derived] : []),
      ...listCandidates(pick.links, u.hostname, input).filter((c) => c !== derived)
    ].slice(0, 3)
    const found: { a: Analysis; url: string }[] = []
    for (const c of cands) {
      const a = await look(c)
      if (a && a.cards >= 5) found.push({ a, url: c })
    }
    if (found.some((x) => !x.a.paged)) stage('Checking how the list is paged…')
    for (const x of [{ a: pick, url: input }, ...found]) {
      if (x.a.paged || x.a.cards < 5) continue
      const known = new Set(x.a.cardUrls)
      for (const g of pageTwoGuesses(x.url)) {
        const a = await look(g.url)
        if (
          a &&
          a.cards >= 5 &&
          a.cardUrls.filter((c) => known.has(c)).length < a.cardUrls.length * 0.5
        ) {
          Object.assign(x.a, { listTemplate: g.template, paged: true })
          break
        }
      }
    }
    for (const x of found) if (score(x.a) > score(pick)) pick = x.a

    // some sites are only listed through their search ("a", "b", … one list per letter)
    if (!pick.paged) {
      const form = pick.searchForm
      if (form) {
        stage('Trying the site’s search as a list…')
        const s = new URL(form.action, input)
        s.searchParams.set(form.name, 'a')
        const a = await look(s.toString())
        if (a && a.cards >= 10 && a.seriesRe) {
          const known = new Set(a.cardUrls)
          for (const g of pageTwoGuesses(s.toString())) {
            const b = await look(g.url)
            if (
              b &&
              b.cards >= 5 &&
              b.cardUrls.filter((c) => known.has(c)).length < b.cardUrls.length * 0.5
            ) {
              const re = new RegExp('([?&]' + escapeRe(form.name) + '=)a(?=&|$)')
              listTemplates = 'abcdefghijklmnopqrstuvwxyz'
                .split('')
                .map((l) => g.template.replace(re, `$1${l}`))
              pick = { ...a, listTemplate: listTemplates[0], paged: true }
              break
            }
          }
        }
      }
    }
  }
  const plan = await planP
  if (pick.cards < 5 && !plan) throw new Error(challenged ? CHALLENGE_ERROR : NO_LIST_ERROR)
  const scanAllowed =
    pick.cards >= 5 && (await robotsAllow(io.get, pick.listTemplate.replace('{n}', '1')))
  return {
    ...base,
    lang,
    listTemplate: pick.listTemplate,
    ...(listTemplates ? { listTemplates } : {}),
    seriesRe: pick.cards >= 5 ? pick.seriesRe : plan!.seriesRe,
    maxPages: !scanAllowed ? 0 : listTemplates ? 120 : pick.paged ? 3000 : 1,
    ...(plan ? { sitemaps: plan.files } : {}),
    ...(browserNeeded ? { browser: true } : {})
  }
}
