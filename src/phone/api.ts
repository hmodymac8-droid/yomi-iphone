/*
 * window.api for the iPhone app: the web version's (src/web/api.ts) — reading progress, follows, saved chapters,
 * accounts — with the parts that need the Windows app done on the phone instead:
 *   - sites are read by the phone itself (any site, no shared helper in between), like a browser when they need it
 *   - sites can be added (pasted or from the "Popular sites" list) and removed; their titles are collected on the phone
 *   - search covers the online catalog's sites and the phone's own, together
 */
import type {
  MangaApi,
  SearchHit,
  SearchResult,
  SeriesDetail,
  SourceInfo
} from '../preload/index.d'
import { pageSlots } from '../core/mergePages'
import type { GetPage } from '../core/series'
import { newestChapters, wholeSeries } from '../core/wholeSeries'
import { plainChapter } from '../core/chapter'
import { feedChapter, feedSeries, webFeed } from '../core/feed'
import { titleFromUrl } from '../core/chapters'
import { normalizeTitle } from '../core/repair'
import { parseSeriesMeta, upgradeCover } from '../core/staticParse'
import { isChallenge } from '../core/siteFind'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../web/config'
import { webApi } from '../web/api'
import type * as downloads from '../web/downloads'
import type * as news from '../web/updates'
import * as store from '../web/store'
import { browserGet, browserRead, phoneImage, plainGet } from './native'
import * as sites from './sites'
import * as catalog from './catalog'
import { loadNames, seriesIsOut } from './filter'

const slugOf = (url: string): string =>
  titleFromUrl(url)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
const originOf = (url: string): string => new URL(url).origin
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const GONE = 'This site was removed. Add it again in Discover to open this series.'
const UNREADABLE =
  "This series' chapters couldn't be read from this site right now. Try again, or another site."
const OUT = "This title isn't available in Yomi."
const CHECK =
  'This site shows a "verify you are human" check, so Yomi can\'t read it on this device.'

async function siteFor(sourceId: string, url: string): Promise<sites.PhoneSite> {
  const s = (await sites.siteById(sourceId)) ?? (await sites.siteForUrl(url))
  if (!s) throw new Error(GONE)
  return s
}

/** A series' page and chapters: read as sent, and like a browser when that shows nothing. */
async function readSeries(
  sourceId: string,
  url: string,
  newestOnly = false
): Promise<SeriesDetail> {
  const site = await siteFor(sourceId, url)
  const feed = site.api ? { def: site.api, origin: originOf(site.baseUrl) } : webFeed(url)
  if (feed) return feedSeries(plainGet, feed.def, feed.origin, url, newestOnly)
  const src = { chapterRe: site.chapterRe }
  let d: SeriesDetail | null = null
  let failure: unknown = null
  let challenged = false
  // (a page that is only "verify you are human" is noted, not worked around)
  const watch =
    (get: GetPage): GetPage =>
    async (u, m) => {
      const r = await get(u, m)
      if (isChallenge(r.html)) challenged = true
      return r
    }
  if (!site.browser)
    d = await wholeSeries(watch(plainGet), src, url, slugOf(url)).catch((e) => {
      failure = e
      return null
    })
  if (!d || d.chapters.length === 0) {
    const b = await wholeSeries(watch(browserGet), src, url, slugOf(url)).catch((e) => {
      failure ??= e
      return null
    })
    if (b && b.chapters.length > 0) {
      d = b
      if (!site.cloud) sites.needsBrowser(site.id)
    }
  }
  if (!d || d.chapters.length === 0) {
    if (challenged) throw new Error(CHECK)
    throw failure instanceof Error && /not on the site/.test(failure.message)
      ? failure
      : new Error(UNREADABLE)
  }
  // adult content, Boys' Love and Girls' Love: not shown, and gone from the lists (see filter.ts)
  await loadNames()
  if (seriesIsOut(d.title, d.genres, site.baseUrl)) {
    void catalog.dropTitle(url)
    throw new Error(OUT)
  }
  if (d.title || d.cover) void catalog.fixTitle(url, d.title, d.cover)
  return d
}

async function readChapter(
  url: string,
  sourceId?: string
): Promise<{ title: string; pages: string[] }> {
  const site = sourceId ? await sites.siteById(sourceId) : await sites.siteForUrl(url)
  const feed = site?.api ? { def: site.api, origin: originOf(site.baseUrl) } : webFeed(url)
  if (feed) {
    const c = await feedChapter(plainGet, feed.def, feed.origin, url)
    if (c.pages.length === 0) throw new Error('No pages were found in this chapter')
    return c
  }
  let first = site?.browser ? null : await plainChapter(plainGet, url).catch(() => null)
  if (!first?.chapter || first.chapter.pages.length === 0) {
    // like a browser, scrolled down (pictures that only load when seen)
    const b = await plainChapter((u) => browserRead(u, true), url).catch(() => null)
    if (b?.chapter && (b.chapter.pages.length > 0 || b.chapter.locked)) first = b
    else first ??= b
  }
  if (!first)
    throw new Error(
      'This chapter could not be opened. Check your internet connection and try again.'
    )
  const { chapter, fault } = first
  if (fault) throw new Error(fault.detail)
  if (!chapter) throw new Error('This chapter has no pages')
  if (chapter.locked) throw new Error(chapter.locked)
  if (chapter.pages.length === 0) throw new Error('No pages were found in this chapter')
  return { title: chapter.title, pages: chapter.pages }
}

// ---- the online catalog's search ----
async function cloudSearch(body: object): Promise<SearchResult> {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/web_search_titles', {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(body)
  })
  if (!r.ok) throw new Error(`The catalog didn't answer (${r.status})`)
  const res = (await r.json()) as SearchResult
  for (const h of res.hits) if (h.coverFallback) h.cover = upgradeCover(h.coverFallback)
  return res
}

/** How many titles the catalog has for a search (asked once a minute at most: turning pages needs it). */
type Totals = Pick<SearchResult, 'total' | 'counts' | 'genres' | 'noGenre'>
const totals = new Map<string, { t: Totals; at: number }>()

const search: MangaApi['search'] = async (q, sourceIds, sort, offset, limit, kind, genre) => {
  const all = await sites.allSites()
  // (no sites given: all of them)
  const wanted = new Set(sourceIds.length > 0 ? sourceIds : all.map((s) => s.id))
  const cloudIds = all.filter((s) => s.cloud && wanted.has(s.id)).map((s) => s.id)
  const mineIds = new Set(all.filter((s) => !s.cloud && wanted.has(s.id)).map((s) => s.id))
  const names = new Map(all.map((s) => [s.id, { name: s.name, baseUrl: s.baseUrl }]))
  // (the phone's titles have no known type or genres yet: not in those filters)
  const mine = kind || genre ? [] : await catalog.searchLocal(q, mineIds, sort, names)
  const by = sort.split('+')[0]
  // mixed orders take turns; A to Z and the others show the phone's titles first, each list in its own order
  const how = by === 'site' || by === 'genre' ? 'mix' : 'first'
  const body = {
    q: normalizeTitle(q).slice(0, 100),
    only_sites: cloudIds.slice(0, 40),
    sort:
      by === 'genre' ||
      by === 'chapters' ||
      (by === 'site' && (q.trim() !== '' || cloudIds.length !== 1))
        ? 'mix'
        : by,
    want_kind: kind ?? null,
    want_genre: genre ?? null
  }
  const key = JSON.stringify(body)
  let unreachable = false
  let cloud: SearchResult | null = null
  let meta: Totals = { total: 0 }
  if (cloudIds.length > 0) {
    try {
      const known = totals.get(key)
      if (known && Date.now() - known.at < 60_000) meta = known.t
      else {
        // (the first page of a search is asked for whole: that answer also says how many there are)
        cloud = await cloudSearch({ ...body, off: 0, lim: limit })
        meta = {
          total: cloud.total,
          counts: cloud.counts,
          genres: cloud.genres,
          noGenre: cloud.noGenre
        }
        totals.set(key, { t: meta, at: Date.now() })
        if (totals.size > 50) totals.delete(totals.keys().next().value!)
      }
    } catch {
      unreachable = true
    }
  }
  const { slots, cloudFrom, cloudTo } = pageSlots(offset, limit, mine.length, meta.total, how)
  let cloudHits: SearchHit[] = []
  let cloudStart = 0
  if (cloudTo > cloudFrom) {
    try {
      if (cloud && cloudFrom >= 0 && cloudTo <= cloud.hits.length) cloudHits = cloud.hits
      else {
        cloud = await cloudSearch({ ...body, off: cloudFrom, lim: cloudTo - cloudFrom })
        cloudHits = cloud.hits
        cloudStart = cloudFrom
      }
    } catch {
      unreachable = true
    }
  }
  // the same series in both lists on one page: one card with all its sites
  const page: SearchHit[] = []
  const shown = new Map<string, SearchHit>()
  for (const slot of slots) {
    let h: SearchHit | undefined
    if (slot.from === 'mine') {
      const m = mine[slot.i]
      // (a copy: merging a same-name title below must not change the phone's saved list)
      if (m) h = { ...m, entries: [...m.entries] }
    } else h = cloudHits[slot.i - cloudStart]
    if (!h) continue
    const norm = normalizeTitle(h.title)
    const here = shown.get(norm)
    if (here) {
      const seen = new Set(here.entries.map((e) => e.url))
      here.entries = [...here.entries, ...h.entries.filter((e) => !seen.has(e.url))]
      if (!here.cover && h.cover)
        Object.assign(here, {
          cover: h.cover,
          coverFallback: h.coverFallback,
          coverReferer: h.coverReferer
        })
      continue
    }
    shown.set(norm, h)
    page.push(h)
  }
  return {
    total: mine.length + meta.total,
    hits: page,
    counts: meta.counts ?? { manga: 0, manhwa: 0, manhua: 0 },
    genres: meta.genres ?? [],
    noGenre: meta.noGenre,
    ...(unreachable && mine.length === 0 ? { unreachable: true } : {})
  }
}

const detectWatchers = new Set<(msg: string) => void>()

/** How chapters are saved for reading without the internet (src/web/downloads.ts, with phone storage). */
export const chapterReader: downloads.Reader = {
  pages: async (url) => (await readChapter(url)).pages,
  image: (img) => phoneImage(img)
}

/** How new chapters of followed series are looked for (src/web/updates.ts). */
export const newsReader: news.Reader = {
  newest: async (sourceId, url) => {
    const site = await siteFor(sourceId, url)
    const feed = site.api ? { def: site.api, origin: originOf(site.baseUrl) } : webFeed(url)
    if (feed) return (await feedSeries(plainGet, feed.def, feed.origin, url, true)).chapters
    const list = await newestChapters(
      site.browser ? browserGet : plainGet,
      { chapterRe: site.chapterRe },
      url,
      slugOf(url)
    )
    return list.length > 0 ? list : (await readSeries(sourceId, url)).chapters
  },
  whole: async (sourceId, url) => (await readSeries(sourceId, url)).chapters
}

const chapterCache = new Map<string, Promise<string[]>>()

export const phoneApi: MangaApi & { isWeb: true; isPhone: true } = {
  ...webApi,
  isPhone: true,

  // A title opens from the site you last read it on, else from a site in the language chosen on Discover (Arabic
  // chosen: an Arabic site, never an English one while an Arabic one has it); that language's sites are listed first.
  seriesStart: async (_title, entries, lang) => {
    const langOf = new Map((await sites.allSites()).map((s) => [s.id, s.lang]))
    const mine = (e: { sourceId: string }): boolean => langOf.get(e.sourceId) === lang
    const ordered = [...entries.filter(mine), ...entries.filter((e) => !mine(e))]
    const read = entries
      .map((e) => store.progressGet(e.url))
      .filter((p) => p !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return { entries: ordered, start: read?.seriesUrl ?? ordered[0]?.url ?? '', speeds: {} }
  },

  // ---- sites ----
  listSources: async () =>
    Promise.all(
      (await sites.allSites()).map(async (s): Promise<SourceInfo> =>
        sites.toInfo(
          s,
          s.cloud ? (s.cloudCount ?? 0) : await catalog.countOf(s.id),
          catalog.isScanning(s.id)
        )
      )
    ),
  addSite: async (url) => {
    try {
      const s = await sites.addSite(url, (msg) => detectWatchers.forEach((w) => w(msg)))
      if (!s.cloud) catalog.scanSoon(s.id, true)
      return { ok: true, data: sites.toInfo(s, await catalog.countOf(s.id), !s.cloud) }
    } catch (e) {
      return { ok: false, error: message(e) }
    }
  },
  removeSite: async (id) => {
    sites.removeSite(id)
    await catalog.forgetSite(id)
  },
  onDetect: (cb) => {
    detectWatchers.add(cb)
    return () => detectWatchers.delete(cb)
  },
  crawl: async (id) => {
    const s = await sites.siteById(id)
    if (s && !s.cloud) catalog.scanSoon(id, true)
  },
  cancelCrawl: async () => undefined,
  onProgress: catalog.onProgress,
  sourceState: async (id) => {
    const s = await sites.siteById(id)
    return { availability: 'ok', name: s?.name ?? id, baseUrl: s?.baseUrl ?? '' }
  },

  // ---- the catalog ----
  search,
  enrich: async (urls) => {
    const out = await Promise.all(
      urls.slice(0, 24).map(async (url) => {
        try {
          const site = await sites.siteForUrl(url)
          if (!site) return null
          const r = await (site.browser ? browserGet : plainGet)(url)
          if (r.status >= 400) return null
          const m = parseSeriesMeta(r.html, r.finalUrl || url)
          if (!m.title && !m.cover) return null
          await catalog.fixTitle(url, m.title, m.cover)
          return { url, title: m.title, cover: m.cover }
        } catch {
          return null
        }
      })
    )
    return out.filter((x): x is { url: string; title: string; cover: string } => !!x)
  },

  // ---- series and chapters ----
  getSeries: async (sourceId, url) => {
    try {
      const data = await readSeries(sourceId, url)
      store.seriesSave(data)
      return { ok: true, data }
    } catch (e) {
      return { ok: false, error: message(e) }
    }
  },
  grabChapter: async (url) => {
    try {
      const c = await readChapter(url)
      return { ok: true, data: { url, title: c.title, pages: c.pages } }
    } catch (e) {
      return { ok: false, error: message(e) }
    }
  },
  prefetchChapter: (url) => {
    let p = chapterCache.get(url)
    if (!p) {
      p = readChapter(url)
        .then((c) => c.pages.slice(0, 3))
        .catch(() => {
          chapterCache.delete(url)
          return []
        })
      chapterCache.set(url, p)
      if (chapterCache.size > 20) chapterCache.delete(chapterCache.keys().next().value!)
    }
    return p
  }
}
