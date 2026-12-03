/*
 * The title lists of the phone's own sites (sites.ts), collected on the phone and kept in its database (IndexedDB),
 * the way the Windows app scans a site: its list pages one after another (or its data feed, or its sitemap).
 *
 * Kept light: one site at a time, a short pause between pages, only while Yomi is open and on screen, and only what
 * robots.txt allows. A scan goes on where it stopped next time; a finished site is looked at again every few days for
 * new titles (only its first pages).
 */
import type { CrawlProgress, SearchHit } from '../preload/index.d'
import type { GetPage } from '../core/series'
import { parseSeriesList, upgradeCover } from '../core/staticParse'
import { feedList } from '../core/feed'
import { titleFromUrl } from '../core/chapters'
import { normalizeTitle } from '../core/repair'
import { readSitemap, robotsAllow } from '../core/siteFind'
import { isNavUrl, tidyTitle } from '../core/titleTidy'
import * as store from '../web/store'
import { browserGet, plainGet } from './native'
import { phoneSites, type PhoneSite } from './sites'
import { loadNames, nameIsOut } from './filter'

export interface Title {
  url: string
  site: string
  title: string
  cover: string
  /** The title is only a guess from the address (a sitemap): its page is read for the real one when shown. */
  guessed?: boolean
  chapters?: number
  /** Its place in the site's own list. */
  pos: number
}

const PAUSE = 900
const MAX_PAGES = 400
const REFRESH_EVERY = 3 * 24 * 3600_000
const REFRESH_PAGES = 5
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

// ---- the database ----
let dbP: Promise<IDBDatabase> | null = null
function db(): Promise<IDBDatabase> {
  dbP ??= new Promise<IDBDatabase>((ok, no) => {
    const req = indexedDB.open('yomi-phone', 1)
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore('titles', { keyPath: 'url' })
      s.createIndex('site', 'site')
    }
    req.onsuccess = () => ok(req.result)
    req.onerror = () => no(req.error)
  }).catch((e) => {
    dbP = null
    throw e
  })
  return dbP
}
const done = (t: IDBTransaction): Promise<void> =>
  new Promise((ok, no) => {
    t.oncomplete = () => ok()
    t.onerror = t.onabort = () => no(t.error)
  })

/** Every title, in memory once read (a few MB at most), grouped by site. */
let memP: Promise<Map<string, Map<string, Title>>> | null = null
function mem(): Promise<Map<string, Map<string, Title>>> {
  memP ??= (async () => {
    await loadNames() // (what the content filter leaves out is known before any title is shown)
    const out = new Map<string, Map<string, Title>>()
    try {
      const d = await db()
      const all = await new Promise<Title[]>((ok, no) => {
        const r = d.transaction('titles').objectStore('titles').getAll()
        r.onsuccess = () => ok(r.result as Title[])
        r.onerror = () => no(r.error)
      })
      for (const t of all) {
        if (nameIsOut(t.title)) continue
        if (!out.has(t.site)) out.set(t.site, new Map())
        out.get(t.site)!.set(t.url, t)
      }
    } catch {
      /* no database (very rare): titles are kept only while Yomi is open */
    }
    return out
  })()
  return memP
}

async function put(list: Title[]): Promise<number> {
  const m = await mem()
  const fresh: Title[] = []
  for (const t of list) {
    // adult content, Boys' Love and Girls' Love are left out (see filter.ts)
    if (nameIsOut(t.title)) {
      if (m.get(t.site)?.delete(t.url)) void dropSaved(t.url)
      continue
    }
    const site = m.get(t.site) ?? new Map<string, Title>()
    m.set(t.site, site)
    const old = site.get(t.url)
    if (old) {
      // a real name or cover beats a guessed one; the newest chapter number is kept up to date
      const better =
        (old.guessed && !t.guessed && !!t.title) ||
        (!old.cover && !!t.cover) ||
        (t.chapters !== undefined && t.chapters !== old.chapters)
      if (!better) continue
      const merged: Title = {
        ...old,
        ...(old.guessed && !t.guessed && t.title ? { title: t.title, guessed: false } : {}),
        ...(!old.cover && t.cover ? { cover: t.cover } : {}),
        ...(t.chapters !== undefined ? { chapters: t.chapters } : {})
      }
      site.set(t.url, merged)
      fresh.push(merged)
    } else {
      const n = { ...t, pos: site.size }
      site.set(t.url, n)
      fresh.push(n)
    }
  }
  if (fresh.length > 0) {
    try {
      const d = await db()
      const tx = d.transaction('titles', 'readwrite')
      const s = tx.objectStore('titles')
      for (const t of fresh) s.put(t)
      await done(tx)
    } catch {
      /* kept in memory */
    }
  }
  searchCache = null
  return fresh.length
}

export async function countOf(site: string): Promise<number> {
  return (await mem()).get(site)?.size ?? 0
}

export async function forgetSite(site: string): Promise<void> {
  const m = await mem()
  m.delete(site)
  searchCache = null
  stopped.add(site)
  store.remove('scan.' + site)
  try {
    const d = await db()
    const tx = d.transaction('titles', 'readwrite')
    const idx = tx.objectStore('titles').index('site')
    const req = idx.openKeyCursor(IDBKeyRange.only(site))
    req.onsuccess = () => {
      const c = req.result
      if (!c) return
      tx.objectStore('titles').delete(c.primaryKey)
      c.continue()
    }
    await done(tx)
  } catch {
    /* nothing saved */
  }
}

async function dropSaved(url: string): Promise<void> {
  searchCache = null
  try {
    const d = await db()
    const tx = d.transaction('titles', 'readwrite')
    tx.objectStore('titles').delete(url)
    await done(tx)
  } catch {
    /* gone from memory at least */
  }
}

/** Takes a title out of the lists (the content filter found it out once its page was read). */
export async function dropTitle(url: string): Promise<void> {
  for (const site of (await mem()).values()) site.delete(url)
  await dropSaved(url)
}

/** A title's real name and cover, read from its page (for ones only known from a sitemap). */
export async function fixTitle(url: string, title: string, cover: string): Promise<void> {
  const m = await mem()
  for (const site of m.values()) {
    const t = site.get(url)
    if (!t) continue
    await put([
      { ...t, title: title || t.title, cover: cover || t.cover, guessed: !title && t.guessed }
    ])
    return
  }
}

// ---- scanning ----
interface Scan {
  /** Which list (search letter) and page come next. */
  list: number
  page: number
  finished: boolean
  at: number
}
const stopped = new Set<string>()
const watchers = new Set<(p: CrawlProgress) => void>()
let scanning: string | null = null
const pending = new Set<string>()

export function onProgress(cb: (p: CrawlProgress) => void): () => void {
  watchers.add(cb)
  return () => watchers.delete(cb)
}
const tell = (p: CrawlProgress): void => watchers.forEach((w) => w(p))
export const isScanning = (site: string): boolean => scanning === site || pending.has(site)

const awake = (): boolean => document.visibilityState === 'visible' && navigator.onLine !== false
const getFor = (s: PhoneSite): GetPage => (s.browser ? browserGet : plainGet)
const cleanName = (t: string): string => t.replace(/\s+/g, ' ').trim()

async function listPage(s: PhoneSite, url: string): Promise<Title[]> {
  const read = async (get: GetPage): Promise<Title[]> => {
    const r = await get(url)
    if (r.status >= 400) throw new Error(`The site answered ${r.status}`)
    return parseSeriesList(r.html, r.finalUrl || url, s.seriesRe)
      .filter((x) => !isNavUrl(x.url))
      .map((x) => ({
        url: x.url,
        site: s.id,
        title: tidyTitle(cleanName(x.title), x.url) || titleFromUrl(x.url),
        guessed: !x.title,
        cover: x.cover ? upgradeCover(x.cover) : '',
        ...(x.chapters ? { chapters: -x.chapters } : {}),
        pos: 0
      }))
  }
  return read(getFor(s))
}

/** Scans one site until it is done, Yomi goes out of sight, or the site is removed. */
async function scan(s: PhoneSite, fresh: boolean): Promise<void> {
  const key = 'scan.' + s.id
  const state: Scan = fresh
    ? { list: 0, page: 1, finished: false, at: Date.now() }
    : store.read<Scan>(key, { list: 0, page: 1, finished: false, at: 0 })
  // a finished site is only looked at again for new titles, on its first pages
  const refreshing = state.finished
  if (refreshing) Object.assign(state, { list: 0, page: 1 })
  const origin = new URL(s.baseUrl).origin
  let pages = 0
  const progress = async (): Promise<void> =>
    tell({ sourceId: s.id, pages, found: await countOf(s.id), done: false })
  const save = (): void => {
    store.write(key, state)
  }
  try {
    if (s.api) {
      for (;;) {
        if (!awake() || stopped.has(s.id)) return
        const l = await feedList(plainGet, s.api, origin, state.page)
        await put(
          l.items
            .filter((i) => !i.novel)
            .map((i) => ({
              url: i.url,
              site: s.id,
              title: i.title,
              cover: i.cover,
              ...(i.chapters ? { chapters: i.chapters } : {}),
              pos: 0
            }))
        )
        pages++
        await progress()
        if (!l.hasNext || (refreshing && state.page >= REFRESH_PAGES) || state.page >= 200) break
        state.page++
        save()
        await sleep(PAUSE)
      }
    } else if (s.maxPages > 0) {
      const lists = s.listTemplates ?? [s.listTemplate]
      const cap = Math.min(s.maxPages, MAX_PAGES)
      for (; state.list < lists.length; state.list++, state.page = 1) {
        const tpl = lists[state.list]
        const numbered = tpl.includes('{n}')
        let empty = 0
        for (; state.page <= (numbered ? cap : 1); state.page++) {
          if (!awake() || stopped.has(s.id)) return
          const url = tpl.replace('{n}', String(state.page))
          if (!(await robotsAllow(plainGet, url))) break
          let found: Title[] = []
          try {
            found = await listPage(s, url)
          } catch (e) {
            if (state.page === 1 && state.list === 0) throw e
            break // (past the last page, or the site stumbled: what was found stays)
          }
          const added = await put(found)
          pages++
          save()
          await progress()
          // the end of the list: a page with nothing, or nothing new twice in a row (some sites repeat their last page)
          if (found.length === 0) break
          if (added === 0 && ++empty >= 2) break
          if (added > 0) empty = 0
          if (refreshing && state.page >= REFRESH_PAGES) break
          await sleep(PAUSE)
        }
        if (refreshing) break
      }
    }
    if (s.sitemaps?.length && !refreshing) {
      const re = new RegExp(s.seriesRe)
      for (const f of s.sitemaps.slice(0, 200)) {
        if (!awake() || stopped.has(s.id)) return
        const rows = await readSitemap(plainGet, f).catch(() => [])
        await put(
          rows
            .filter((r) => re.test(r.loc) && !isNavUrl(r.loc))
            .map((r) => ({
              url: r.loc,
              site: s.id,
              title: titleFromUrl(r.loc),
              guessed: true,
              cover: r.image ?? '',
              pos: 0
            }))
        )
        pages++
        await progress()
        await sleep(PAUSE)
      }
    }
    state.finished = true
    state.at = Date.now()
    save()
    tell({ sourceId: s.id, pages, found: await countOf(s.id), done: true })
  } catch (e) {
    tell({
      sourceId: s.id,
      pages,
      found: await countOf(s.id),
      done: true,
      error: e instanceof Error ? e.message : String(e)
    })
  }
}

/** Scans what needs it, one site at a time. */
let loop: Promise<void> | null = null
export function scanSoon(only?: string, fresh = false): void {
  if (only) {
    pending.add(only)
    stopped.delete(only)
    if (fresh) store.remove('scan.' + only)
  }
  loop ??= (async () => {
    try {
      // sites an update of the app reads differently now (sites.ts): their old title lists go, and are collected again
      phoneSites() // (applies the update first, if it hasn't been yet)
      const redo = store.read<string[]>('phoneRescan', [])
      if (redo.length > 0) {
        for (const id of redo) {
          await forgetSite(id)
          stopped.delete(id)
          pending.add(id)
        }
        store.remove('phoneRescan')
      }
      for (;;) {
        if (!awake()) return
        const sites = phoneSites()
        const due =
          sites.find((s) => pending.has(s.id)) ??
          sites.find((s) => {
            const st = store.read<Scan | null>('scan.' + s.id, null)
            return !st || !st.finished || Date.now() - st.at > REFRESH_EVERY
          })
        if (!due) return
        pending.delete(due.id)
        scanning = due.id
        try {
          await scan(due, false)
        } finally {
          scanning = null
        }
        const st = store.read<Scan | null>('scan.' + due.id, null)
        // (cut short by going out of sight: the loop starts again when Yomi is back)
        if (!st?.finished && !awake()) return
        if (!st?.finished && !stopped.has(due.id)) {
          // it failed: not tried again until the next start, so one broken site can't hold up the others
          store.write('scan.' + due.id, {
            list: 0,
            page: 1,
            finished: true,
            at: Date.now() - REFRESH_EVERY + 3600_000
          })
        }
        await sleep(PAUSE)
      }
    } finally {
      loop = null
    }
  })()
}

export function startScans(): void {
  setTimeout(() => scanSoon(), 4000)
  document.addEventListener('visibilitychange', () => {
    if (awake()) setTimeout(() => scanSoon(), 2000)
  })
  window.addEventListener('online', () => scanSoon())
}

// ---- searching ----
let searchCache: { groups: Map<string, Title[]>; order: string[] } | null = null

/** Titles grouped by name (one group = one series, wherever it is), with a mixed order of the sites' own lists. */
async function grouped(): Promise<{ groups: Map<string, Title[]>; order: string[] }> {
  if (searchCache) return searchCache
  const m = await mem()
  const groups = new Map<string, Title[]>()
  const order: string[] = []
  // mixed: the sites' lists side by side (first of each, then second of each…)
  const lists = [...m.values()].map((s) => [...s.values()].sort((a, b) => a.pos - b.pos))
  const longest = Math.max(0, ...lists.map((l) => l.length))
  for (let i = 0; i < longest; i++)
    for (const l of lists) {
      const t = l[i]
      if (!t) continue
      const k = normalizeTitle(t.title) || t.url
      if (!groups.has(k)) {
        groups.set(k, [])
        order.push(k)
      }
      groups.get(k)!.push(t)
    }
  searchCache = { groups, order }
  return searchCache
}

export interface LocalHit extends SearchHit {
  /** For matching a catalog title with the same name. */
  norm: string
}

/** The phone sites' titles matching a search, in the order asked for. */
export async function searchLocal(
  q: string,
  siteIds: Set<string>,
  sort: string,
  names: Map<string, { name: string; baseUrl: string }>
): Promise<LocalHit[]> {
  const { groups, order } = await grouped()
  const want = normalizeTitle(q)
  const hits: LocalHit[] = []
  for (const k of order) {
    const g = groups.get(k)!.filter((t) => siteIds.has(t.site))
    if (g.length === 0) continue
    if (want && !k.includes(want)) continue
    const best = g.find((t) => !t.guessed && t.cover) ?? g.find((t) => !t.guessed) ?? g[0]
    const cover = g.find((t) => t.cover)?.cover ?? ''
    const site = names.get(best.site)
    const most = g.reduce((n, t) => {
      const c = t.chapters ?? 0
      return Math.abs(c) > Math.abs(n) ? c : n
    }, 0)
    hits.push({
      key: 'p:' + k,
      norm: k,
      title: best.title,
      cover,
      coverFallback: cover,
      needsInfo: best.guessed === true || !cover,
      coverReferer: site?.baseUrl ?? '',
      ...(most ? { chapters: most } : {}),
      entries: g.map((t) => ({
        sourceId: t.site,
        sourceName: names.get(t.site)?.name ?? t.site,
        url: t.url
      }))
    })
  }
  const by = sort.split('+')[0]
  const az = (a: LocalHit, b: LocalHit): number => a.title.localeCompare(b.title)
  if (by === 'az') hits.sort(az)
  else if (by === 'za') hits.sort((a, b) => az(b, a))
  else if (by === 'sites') hits.sort((a, b) => b.entries.length - a.entries.length)
  else if (by === 'chapters')
    hits.sort((a, b) => Math.abs(b.chapters ?? 0) - Math.abs(a.chapters ?? 0))
  // a search: titles that start with what was typed come first
  if (want && (by === 'site' || by === 'genre')) {
    const starts = (h: LocalHit): number => (h.norm.startsWith(want) ? 0 : 1)
    hits.sort((a, b) => starts(a) - starts(b))
  }
  return hits
}
