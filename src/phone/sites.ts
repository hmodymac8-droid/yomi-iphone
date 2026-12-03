/*
 * The iPhone app's sites. Two kinds, shown together:
 *   - catalog sites: the web version's sites, whose whole title list is already in Yomi's online catalog (instant search)
 *   - phone sites: read by the phone itself. Many come already added (presets.json: tested with tools/phone-sites.ts),
 *     the rest of the "Popular sites" list is one tap away, and any other address can be pasted. Their title lists
 *     are collected on the phone (catalog.ts).
 * Any of them can be removed; a removed ready-made site comes back from the "Popular sites" list or by its address.
 */
import type { SourceInfo } from '../preload/index.d'
import { findSite, type SiteDef } from '../core/siteFind'
import { SITE_DIRECTORY } from '../renderer/src/siteDirectory'
import * as store from '../web/store'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../web/config'
import { browserGet, plainGet } from './native'
import { BUILTIN_SOURCES } from '../core/builtinSites'
import presetList from './presets.json'
import { ADULT_SITES } from './filter'

export interface CloudRow {
  id: string
  name: string
  base_url: string
  lang: 'ar' | 'en' | 'other'
  chapter_re: string
  image_proxy: boolean
  title_count: number
}
export interface PhoneSite extends SiteDef {
  /** Its titles are in the online catalog. */
  cloud?: boolean
  /** Titles in the online catalog. */
  cloudCount?: number
  addedAt: number
}

/** Every site tools/phone-sites.ts tested and found working on the phone (how to read each one). */
const PRESETS = presetList as SiteDef[]
/**
 * The ones that come already added, besides every Arabic site (kept few, so a new phone isn't busy collecting title
 * lists); the other tested sites are one tap away in "Popular sites".
 */
const STARTERS = new Set([
  '3asq.online',
  'fastestmanga.com',
  'azorafly.com',
  'lavascans.com',
  'asurascans.com',
  'tcbonepiecechapters.com',
  'manhuaplus.org',
  'mangareader.site',
  'mangayi.com',
  'rizzfables.com',
  'mangasushi.org',
  'madarascans.net',
  'manhwanex.com',
  'manhuabuddy.com'
])
/** Sites the Windows app knows how to read (worked out by hand), used as they are when added. */
const KNOWN: SiteDef[] = BUILTIN_SOURCES.map((b) => ({
  id: b.id,
  name: b.name,
  baseUrl: b.baseUrl,
  listTemplate: b.listTemplate,
  ...(b.listTemplates ? { listTemplates: b.listTemplates } : {}),
  seriesRe: b.seriesRe,
  chapterRe: b.chapterRe,
  maxPages: b.maxPages
}))
export const bare = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

// ---- the online catalog's sites ----
let cloudP: Promise<CloudRow[]> | null = null
export function cloudSites(): Promise<CloudRow[]> {
  cloudP ??= fetch(
    SUPABASE_URL +
      '/rest/v1/web_sites?select=id,name,base_url,lang,chapter_re,image_proxy,title_count&order=sort_order',
    {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        Accept: 'application/json'
      }
    }
  )
    .then(async (r) => {
      if (!r.ok) throw new Error(`The catalog didn't answer (${r.status})`)
      const list = (await r.json()) as CloudRow[]
      store.write('sites', list)
      return list
    })
    .catch((e) => {
      cloudP = null
      const last = store.read<CloudRow[]>('sites', [])
      if (last.length === 0) throw e
      return last
    })
  return cloudP
}

// ---- the phone's own sites ----
const removedIds = (): string[] => store.read<string[]>('phoneRemoved', [])

/** How a site is read (what an update of the app can correct). */
const HOW = ['listTemplate', 'listTemplates', 'seriesRe', 'chapterRe', 'maxPages', 'sitemaps', 'api', 'lang'] as const
const howOf = (s: SiteDef): string => JSON.stringify(HOW.map((k) => s[k] ?? null))

/**
 * Ready-made sites already on the phone take the way of reading them that this version of the app brings (a fix, for
 * example Arabic lists only for a site that has both). Their title lists are then collected again (catalog.ts reads
 * 'phoneRescan'), so nothing read the old way stays.
 */
function refreshed(mine: PhoneSite[]): PhoneSite[] {
  const redo: string[] = []
  const list = mine.map((s) => {
    const p = PRESETS.find((x) => bare(x.baseUrl) === bare(s.baseUrl))
    if (!p || howOf(p) === howOf(s)) return s
    redo.push(s.id)
    const next: PhoneSite = { ...s }
    for (const k of HOW) {
      if (p[k] === undefined) delete next[k]
      else (next as unknown as Record<string, unknown>)[k] = p[k]
    }
    return next
  })
  if (redo.length === 0) return mine
  store.write('phoneSites', list)
  store.write('phoneRescan', [...new Set([...store.read<string[]>('phoneRescan', []), ...redo])])
  return list
}

/**
 * The phone's own sites. Ready-made sites are added once each: the first time, and a new one when an update of the app
 * brings it (one you removed stays removed).
 */
export function phoneSites(): PhoneSite[] {
  const mine = refreshed(store.read<PhoneSite[]>('phoneSites', []))
  const offered = new Set(store.read<string[]>('phoneOffered', []))
  const fresh = PRESETS.filter(
    (p) => (p.lang === 'ar' || STARTERS.has(bare(p.baseUrl))) && !offered.has(bare(p.baseUrl))
  )
  if (fresh.length === 0) return mine
  const have = new Set(mine.map((s) => bare(s.baseUrl)))
  const now = Date.now()
  const added = fresh
    .filter((p) => !have.has(bare(p.baseUrl)))
    .map((p, i): PhoneSite => ({ ...p, addedAt: now + i }))
  const list = [...mine, ...added]
  store.write('phoneSites', list)
  store.write('phoneOffered', [...offered, ...fresh.map((p) => bare(p.baseUrl))])
  return list
}

/** Every site in use, catalog ones first (as Yomi orders them), then the phone's in the order they were added. */
export async function allSites(): Promise<PhoneSite[]> {
  const gone = new Set(removedIds())
  const mine = phoneSites()
  const taken = new Set(mine.map((s) => bare(s.baseUrl)))
  let cloud: CloudRow[] = []
  try {
    cloud = await cloudSites()
  } catch {
    /* no internet the first time: only the phone's sites */
  }
  // (Arabic sites come built in, read by the phone itself: the online catalog is for English ones)
  const fromCloud: PhoneSite[] = cloud
    .filter((c) => c.lang !== 'ar' && !gone.has(c.id) && !taken.has(bare(c.base_url)))
    .map((c) => ({
      id: c.id,
      name: c.name,
      baseUrl: c.base_url,
      lang: c.lang,
      chapterRe: c.chapter_re,
      listTemplate: '',
      seriesRe: '',
      maxPages: 0,
      cloud: true,
      cloudCount: c.title_count,
      addedAt: 0
    }))
  // (sites that are mostly adult content are never shown)
  return [...fromCloud, ...mine].filter((s) => !ADULT_SITES.has(bare(s.baseUrl)))
}

export async function siteById(id: string): Promise<PhoneSite | undefined> {
  return (await allSites()).find((s) => s.id === id)
}

/** The site a page belongs to (for a series opened from elsewhere: Following, a saved chapter). */
export async function siteForUrl(url: string): Promise<PhoneSite | undefined> {
  const h = bare(url)
  return (await allSites()).find((s) => bare(s.baseUrl) === h)
}

export function toInfo(s: PhoneSite, count: number, crawling: boolean): SourceInfo {
  return {
    id: s.id,
    name: s.name,
    baseUrl: s.baseUrl,
    listTemplate: s.listTemplate,
    listTemplates: s.listTemplates,
    seriesRe: s.seriesRe,
    chapterRe: s.chapterRe,
    maxPages: s.maxPages,
    lang: s.lang,
    sitemaps: s.sitemaps,
    api: s.api,
    count,
    crawling,
    hidden: false,
    ...(s.cloud ? { fixed: true } : {})
  }
}

/** Adds a site from its address (or a site of the "Popular sites" list). */
export async function addSite(input: string, stage: (msg: string) => void): Promise<PhoneSite> {
  let url = input.trim()
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error('That is not a website address.')
  }
  if (!u.hostname.includes('.')) throw new Error('That is not a website address.')
  const h = bare(url)
  if (ADULT_SITES.has(h)) throw new Error("This site is mostly adult content, so it isn't in Yomi.")
  // a catalog site that was removed: it simply comes back
  const cloud = await cloudSites().catch(() => [] as CloudRow[])
  const c = cloud.find((x) => bare(x.base_url) === h)
  if (c) {
    store.write(
      'phoneRemoved',
      removedIds().filter((id) => id !== c.id)
    )
    const back = (await allSites()).find((s) => s.id === c.id)
    if (back) return back
  }
  const mine = phoneSites()
  const have = mine.find((s) => bare(s.baseUrl) === h)
  if (have) throw new Error(`${have.name} is already in your sites.`)
  const def = await findSite(url, { get: plainGet, browser: browserGet, stage }, [
    ...PRESETS,
    ...KNOWN
  ])
  const named = SITE_DIRECTORY.find((d) => bare(d.url) === h)
  // (two sites can't share an id: a second one gets a number)
  const ids = new Set([...mine.map((s) => s.id), ...cloud.map((x) => x.id)])
  let id = def.id
  for (let n = 2; ids.has(id); n++) id = `${def.id}-${n}`
  const site: PhoneSite = {
    ...def,
    id,
    name: named?.name ?? def.name,
    lang: named?.lang ?? def.lang,
    addedAt: Date.now()
  }
  store.write('phoneSites', [...phoneSites(), site])
  return site
}

/** Removes a site (its saved title list goes too, in catalog.ts). */
export function removeSite(id: string): void {
  const mine = phoneSites()
  if (mine.some((s) => s.id === id))
    store.write(
      'phoneSites',
      mine.filter((s) => s.id !== id)
    )
  else store.write('phoneRemoved', [...new Set([...removedIds(), id])])
}

/** Marks a site as only readable like a browser (found out when its pages turned up empty when read as sent). */
export function needsBrowser(id: string): void {
  const mine = phoneSites()
  const s = mine.find((x) => x.id === id)
  if (!s || s.browser) return
  s.browser = true
  store.write('phoneSites', mine)
}
