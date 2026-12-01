/*
 * window.api for the web version: the same functions the app's screens use, answered in the browser.
 *   - the catalog search and site list come from Supabase (read-only, see supabase/migrations)
 *   - series pages and chapters are fetched through the Worker (web/worker) and read here with the app's own code
 *     (src/core), so they are understood exactly as in the app
 *   - progress, follows and settings stay in this browser (store.ts)
 *   - chapters saved for reading without the internet are in this browser too (downloads.ts)
 * What only the Windows app can do (the mini window, Discord, updates, adding sites) answers "nothing" and
 * its buttons are hidden on the web (see isWeb).
 */
import type {
  AppUpdateState,
  MangaApi,
  SearchResult,
  SeriesDetail,
  SourceInfo
} from '../preload/index.d'
import type { TranslationSettings } from '../core/translation/api'
import type { GetPage } from '../core/series'
import { newestChapters, wholeSeries } from '../core/wholeSeries'
import { plainChapter } from '../core/chapter'
import { feedChapter, feedSeries, webFeed } from '../core/feed'
import { titleFromUrl } from '../core/chapters'
import { normalizeTitle } from '../core/repair'
import { upgradeCover } from '../core/staticParse'
import { SUPABASE_ANON_KEY, SUPABASE_URL, WORKER_URL } from './config'
import { pictureSite } from '../core/pictureHosts'
import { whenSynced } from './account'
import * as downloads from './downloads'
import * as news from './updates'
import * as store from './store'

const noop = (): void => undefined
const off = (): (() => void) => noop

// ---- Supabase (read-only) ----
async function rest<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`The catalog didn't answer (${res.status})`)
  return (await res.json()) as T
}

interface SiteRow {
  id: string
  name: string
  base_url: string
  lang: 'ar' | 'en' | 'other'
  chapter_re: string
  image_proxy: boolean
  title_count: number
}
let sitesP: Promise<SiteRow[]> | null = null
function sites(): Promise<SiteRow[]> {
  sitesP ??= rest<SiteRow[]>(
    'web_sites?select=id,name,base_url,lang,chapter_re,image_proxy,title_count&order=sort_order'
  ).then(
    (list) => {
      store.write('sites', list)
      return list
    },
    (e) => {
      sitesP = null
      // without the internet: the list from last time
      const last = store.read<SiteRow[]>('sites', [])
      if (last.length === 0) throw e
      return last
    }
  )
  return sitesP
}
/**
 * The address a picture is loaded from on the web: straight from where it is (the page sends no referrer, which most
 * sites accept), or through the Worker for the few picture servers that refuse that. The picture's own server decides,
 * not the site it belongs to: some Mangapill covers live elsewhere and load by themselves.
 */
export function webImage(img: string): string {
  const site = pictureSite(img)
  return site
    ? `${WORKER_URL}/img?u=${encodeURIComponent(img)}&r=${encodeURIComponent(`https://${site}/`)}`
    : img
}

// ---- the Worker: a site's page, read here ----
const get: GetPage = async (url, method = 'GET') => {
  const res = await fetch(
    `${WORKER_URL}/page?u=${encodeURIComponent(url)}${method === 'POST' ? '&m=post' : ''}`
  )
  const body = (await res.json().catch(() => ({}))) as {
    status?: number
    html?: string
    finalUrl?: string
    error?: string
  }
  if (!res.ok || typeof body.html !== 'string') throw new Error(body.error ?? `HTTP ${res.status}`)
  return { status: body.status ?? 200, html: body.html, finalUrl: body.finalUrl ?? url }
}

/** The same for saving chapters, not faster than a site's robots.txt asks (reading one yourself doesn't wait). */
const GAP: Record<string, number> = { 'weebcentral.com': 10_000 }
const nextAt: Record<string, number> = {}
const calmGet: GetPage = async (url, method) => {
  const host = new URL(url).hostname
  const gap = GAP[host]
  if (gap) {
    const at = Math.max(Date.now(), nextAt[host] ?? 0)
    nextAt[host] = at + gap
    await new Promise((r) => setTimeout(r, at - Date.now()))
  }
  return get(url, method)
}

async function readSeries(sourceId: string, url: string): Promise<SeriesDetail> {
  const site = (await sites()).find((s) => s.id === sourceId)
  if (!site) throw new Error('This site is not on the web version yet')
  const feed = webFeed(url)
  const d = feed
    ? await feedSeries(get, feed.def, feed.origin, url)
    : await wholeSeries(get, { chapterRe: site.chapter_re }, url, slugOf(url))
  if (!d || d.chapters.length === 0)
    throw new Error("This series can't be read on the web yet. It opens in the Windows app.")
  return d
}

const chapterCache = new Map<string, Promise<string[]>>()
async function readChapter(
  url: string,
  ask: GetPage = get
): Promise<{ title: string; pages: string[] }> {
  const feed = webFeed(url)
  if (feed) {
    const c = await feedChapter(ask, feed.def, feed.origin, url)
    if (c.pages.length === 0) throw new Error('No pages were found in this chapter')
    return c
  }
  const { chapter, fault } = await plainChapter(ask, url)
  if (fault) throw new Error(fault.detail)
  if (!chapter) throw new Error('This chapter has no pages')
  if (chapter.locked) throw new Error(chapter.locked)
  if (chapter.pages.length === 0) throw new Error('No pages were found in this chapter')
  return { title: chapter.title, pages: chapter.pages }
}

const emptySearch: SearchResult = {
  total: 0,
  hits: [],
  counts: { manga: 0, manhwa: 0, manhua: 0 },
  genres: []
}
const idleUpdate: AppUpdateState = { state: 'none', current: 'web' }
const noTranslation: TranslationSettings = {
  enabled: false,
  target: 'en',
  translator: 'google',
  sounds: false,
  ahead: false,
  aheadOnBattery: false
}

const slugOf = (url: string): string =>
  titleFromUrl(url)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

/** How chapters are saved for reading without the internet (downloads.ts). */
export const chapterReader: downloads.Reader = {
  pages: async (url) => (await readChapter(url, calmGet)).pages,
  image: webImage
}

/** How new chapters are looked for (updates.ts). */
export const newsReader: news.Reader = {
  newest: async (sourceId, url) => {
    const site = (await sites()).find((s) => s.id === sourceId)
    if (!site) return []
    const feed = webFeed(url)
    return feed
      ? (await feedSeries(get, feed.def, feed.origin, url, true)).chapters
      : newestChapters(get, { chapterRe: site.chapter_re }, url, slugOf(url))
  },
  whole: async (sourceId, url) =>
    (await sites()).some((s) => s.id === sourceId) ? (await readSeries(sourceId, url)).chapters : []
}

export const webApi = {
  isWeb: true,
  isMini: false,

  // ---- catalog ----
  listSources: async () =>
    (await sites()).map((s): SourceInfo => ({
      id: s.id,
      name: s.name,
      baseUrl: s.base_url,
      listTemplate: '',
      seriesRe: '',
      chapterRe: s.chapter_re,
      maxPages: 0,
      lang: s.lang,
      count: s.title_count,
      crawling: false,
      hidden: false
    })),
  searchSaved: async () => null,
  search: async (q, sourceIds, sort, offset, limit, kind, genre) => {
    try {
      const r = await rest<SearchResult>('rpc/web_search_titles', {
        q: normalizeTitle(q).slice(0, 100),
        only_sites: sourceIds.slice(0, 40),
        // "Mixed" is 'site' in the app; one site on its own (and no search) really is in the site's order
        sort:
          sort === 'genre' || (sort === 'site' && (q.trim() !== '' || sourceIds.length !== 1))
            ? 'mix'
            : sort,
        off: offset,
        lim: limit,
        want_kind: kind ?? null,
        want_genre: genre ?? null
      })
      // the catalog keeps the small cover: show the bigger original, the small one if it fails (as in the app)
      for (const h of r.hits) if (h.coverFallback) h.cover = upgradeCover(h.coverFallback)
      return r
    } catch {
      return { ...emptySearch, unreachable: true }
    }
  },
  enrich: async () => [],

  // ---- series and chapters ----
  getSeries: async (sourceId, url) => {
    try {
      const data = await readSeries(sourceId, url)
      store.seriesSave(data)
      return { ok: true, data }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  getSeriesCached: async (url) => store.seriesCached(url),
  prefetchSeries: async () => undefined,
  onSeriesPartial: off,
  grabChapter: async (url) => {
    try {
      const c = await readChapter(url)
      return { ok: true, data: { url, title: c.title, pages: c.pages } }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  },
  prefetchChapter: (url) => {
    let p = chapterCache.get(url)
    if (!p) {
      p = readChapter(url)
        .then((c) => c.pages.slice(0, 3))
        .catch(() => {
          chapterCache.delete(url) // (asked again next time: the internet may be back)
          return []
        })
      chapterCache.set(url, p)
      if (chapterCache.size > 20) chapterCache.delete(chapterCache.keys().next().value!)
    }
    return p
  },
  betterSite: async () => null,
  seriesStart: async (_title, entries) => ({ entries, start: entries[0]?.url ?? '', speeds: {} }),
  seriesStory: async (_t, _u, _s, description) => ({ text: description }),
  // (the app adds chapters other sites have that this one lacks; the web version shows the site's own list)
  fillGaps: async () => [],
  pinSite: async () => undefined,
  unpinSite: async () => undefined,
  pinnedSite: async () => null,
  fallbackSites: async () => [],
  sourceState: async (id) => {
    const s = (await sites()).find((x) => x.id === id)
    return { availability: 'ok', name: s?.name ?? id, baseUrl: s?.base_url ?? '' }
  },
  sourceFailed: async () => ({ kind: 'none', availability: 'ok', outOfRotation: false }),
  pageBytes: async () => null,
  coverBytes: async () => null,

  // ---- translation of pages: only in the Windows app (it reads them on the computer) ----
  translationStatus: async () => ({
    available: false,
    error: null,
    settings: noTranslation,
    translators: [],
    keys: [],
    saved: 0,
    installSize: 0,
    install: null,
    runtimeUrl: ''
  }),
  translationSettingsSet: async () => noTranslation,
  translationKeySet: async () => false,
  translationSeriesGet: async () => ({}),
  translationSeriesSet: async () => undefined,
  translationClear: async () => undefined,
  translationInstall: async () => 'cancelled',
  translationInstallCancel: noop,
  translationRecheck: async () => undefined,
  translationLicences: async () => undefined,
  onTranslationInstall: off,
  translationWarm: noop,
  translationOpen: noop,
  translationView: noop,
  translationClose: noop,
  translationRetry: noop,
  onTranslation: off,

  // ---- your reading, kept in this browser ----
  progressGet: async (url) => store.progressGet(url),
  progressSave: async (p) => {
    store.progressSave(p)
    if (p.markRead) news.tell() // (one new chapter less)
  },
  progressRecent: async (limit) => store.progressRecent(limit),
  progressHide: async (url) => store.progressHide(url),
  followList: async () => store.followList(),
  followGet: async (url) => store.followGet(url),
  followSet: async (meta, following) => {
    store.followSet(meta, following)
    news.tell()
  },
  followDismiss: async (url) => {
    store.newsClear(url)
    news.tell()
  },
  followCategory: async (url, c) => {
    store.followCategory(url, c)
    news.tell()
  },
  followAutoDownload: async () => undefined,
  updatesCheck: async () => news.check(true),
  updatesStatus: async () => news.status(),
  updatesSetAutoDownload: async () => undefined,
  // (the screens show again what they show from here when another device's changes arrive)
  onUpdates: (cb) => {
    const offSync = whenSynced(() => cb(news.status()))
    const offNews = news.onStatus(cb)
    return () => {
      offSync()
      offNews()
    }
  },
  getSettings: async () => store.getSettings(),
  setSettings: async (patch) => store.setSettings(patch),
  statsTime: async () => undefined,
  statsGet: async () => ({
    totalChapters: 0,
    totalMs: 0,
    weekChapters: 0,
    weekMs: 0,
    streak: 0,
    longestStreak: 0,
    daily: [],
    topGenres: [],
    topSeries: []
  }),
  recsSimilar: async () => [],
  recsBecause: async () => [],
  malInfo: async () => null,
  malTop: async () => [],

  // ---- chapters saved on this device ----
  downloadEnqueue: downloads.enqueue,
  downloadList: downloads.list,
  downloadGet: downloads.get,
  downloadCancel: downloads.cancel,
  downloadRemove: (id) => downloads.remove([id]),
  downloadRemoveMany: downloads.remove,
  downloadGetPaused: async () => downloads.paused(),
  downloadSetPaused: async (on) => downloads.setPaused(on),
  onDownload: downloads.onDownload,
  offlineGet: async () => navigator.onLine === false,

  // ---- only in the Windows app ----
  shareCreate: async () => {
    throw new Error('Sharing works in the Windows app')
  },
  downloadExportCbz: async () => null,
  downloadGetConcurrency: async () => 1,
  downloadSetConcurrency: async () => 1,
  offlineSet: async () => false,
  titleAdd: async () => ({ ok: false, error: 'Adding titles works in the Windows app' }),
  titleList: async () => [],
  titleRemove: async () => undefined,
  titleImport: async () => undefined,
  windowControl: noop,
  genreStatus: async () => ({ sites: {}, progress: {} }),
  genreScanNow: async () => false,
  genreJobs: async () => [],
  updateStatus: async () => null,
  updateInstall: async () => undefined,
  onUpdateReady: off,
  appUpdateState: async () => idleUpdate,
  appUpdateCheck: async () => idleUpdate,
  onAppUpdateState: off,
  mihonImport: async () => null,
  onMihonProgress: off,
  watchStatus: async () => ({ on: false, progress: null, sites: {} }),
  watchRun: async () => undefined,
  onWatch: off,
  catalogTrouble: async () => false,
  screenCrash: async () => null,
  restartApp: async () => false,
  catalogDiagnose: async () => '',
  clientLog: noop,
  siteHealth: async () => [],
  siteCheck: async (id) => ({ sourceId: id, ok: 0, incomplete: 0, failed: 0, lastAt: 0 }),
  addSite: async () => ({ ok: false, error: 'Adding sites works in the Windows app for now' }),
  removeSite: async () => undefined,
  setPresence: noop,
  crawl: async () => undefined,
  cancelCrawl: async () => undefined,
  onProgress: off,
  onDetect: off,
  anilistStatus: async () => ({ connected: false, clientId: '', hasClientId: false }),
  anilistSetClientId: async () => ({ connected: false, clientId: '', hasClientId: false }),
  anilistConnect: async () => ({ connected: false, clientId: '', hasClientId: false }),
  anilistDisconnect: async () => ({ connected: false, clientId: '', hasClientId: false }),
  anilistSearch: async () => ({ hits: [], suggested: null }),
  anilistLink: async () => {
    throw new Error('AniList works in the Windows app')
  },
  anilistUnlink: async () => undefined,
  anilistLinkFor: async () => null,
  anilistImport: async () => {
    throw new Error('AniList works in the Windows app')
  },
  miniOpen: async () => undefined,
  miniUpdate: async () => undefined,
  miniClose: async () => undefined,
  miniGet: async () => null,
  miniIs: async () => false,
  miniFocus: async () => undefined,
  miniReturn: async () => undefined,
  miniSetPinned: async () => false,
  miniPinned: async () => false,
  onMiniSession: off,
  onMiniOpened: off,
  onMiniClosed: off,
  onMiniReturn: off
} satisfies MangaApi & { isWeb: true }
