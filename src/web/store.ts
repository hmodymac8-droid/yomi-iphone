/*
 * What the web version remembers for you, kept in this browser only (like the app keeps it on your PC): reading
 * progress, followed series, settings and recently opened chapter lists. Nothing of it is sent anywhere, unless you
 * sign in to an account (account.ts), which then keeps it the same on your devices.
 */
import type {
  AppSettings,
  FollowCategory,
  FollowInfo,
  FollowMeta,
  NewChapter,
  ProgressPatch,
  ProgressRecord,
  SeriesDetail
} from '../preload/index.d'
import type { Follow, Value } from '../core/syncLogic'
import { firstLook, type Seen } from '../core/newChapters'

export const PREFIX = 'yomi.web.'

let changed: (kind: 'progress' | 'follow', key: string) => void = () => undefined
/** Called with everything you change (not with what arrives from another device). */
export function onChange(cb: (kind: 'progress' | 'follow', key: string) => void): void {
  changed = cb
}

export function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

/** False: this browser didn't keep it. */
export function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value))
    return true
  } catch {
    // storage full: drop the saved chapter lists (they can be read again) and try once more
    try {
      localStorage.removeItem(PREFIX + 'series')
      localStorage.setItem(PREFIX + key, JSON.stringify(value))
      return true
    } catch {
      return false // not remembered this time
    }
  }
}

export function remove(key: string): void {
  try {
    localStorage.removeItem(PREFIX + key)
  } catch {
    /* storage blocked */
  }
}

// ---- reading progress ----
type Progress = Record<string, ProgressRecord>

export function progressGet(url: string): ProgressRecord | null {
  return read<Progress>('progress', {})[url] ?? null
}

export function progressSave(p: ProgressPatch): void {
  const all = read<Progress>('progress', {})
  const old = all[p.seriesUrl]
  const readSet = new Set(old?.read ?? [])
  if (p.markRead) readSet.add(p.markRead)
  const rest: ProgressPatch = { ...p }
  delete rest.markRead
  all[p.seriesUrl] = {
    ...rest,
    read: [...readSet].slice(-5000),
    updatedAt: Date.now(),
    hidden: false
  }
  write('progress', newest(all))
  changed('progress', p.seriesUrl)
}

/** A few hundred series at most: the oldest go first (from this browser; an account keeps them). */
function newest(all: Progress): Progress {
  const keys = Object.keys(all)
  if (keys.length > 500)
    for (const k of keys
      .sort((a, b) => all[a].updatedAt - all[b].updatedAt)
      .slice(0, keys.length - 500))
      delete all[k]
  return all
}

export function progressRecent(limit: number): ProgressRecord[] {
  return Object.values(read<Progress>('progress', {}))
    .filter((r) => !r.hidden)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(0, Math.min(limit, 1000)))
}

export function progressHide(url: string): void {
  const all = read<Progress>('progress', {})
  if (all[url]) {
    all[url].hidden = true
    write('progress', all)
    changed('progress', url)
  }
}

// ---- followed series ----
type Follows = Record<string, Follow>

const asInfo = (f: Follow, news: NewsShelf, progress: Progress): FollowInfo => {
  const mine = news[f.seriesUrl]
  const newChapters = mine?.fresh ?? []
  const done = new Set(progress[f.seriesUrl]?.read ?? [])
  const unreadChapters = newChapters.filter(
    (c) => ![c.url, ...(c.alts ?? [])].some((u) => done.has(u))
  )
  return {
    ...f,
    newChapters,
    lastChecked: mine?.at ?? 0,
    unread: unreadChapters.length,
    unreadChapters
  }
}

export function followList(): FollowInfo[] {
  const news = read<NewsShelf>('news', {})
  const progress = read<Progress>('progress', {})
  return (
    Object.values(read<Follows>('follows', {}))
      .filter((f) => f.following)
      .map((f) => ({ at: f.at, info: asInfo(f, news, progress) }))
      // series with something new first, as in the app
      .sort((a, b) => Number(b.info.unread > 0) - Number(a.info.unread > 0) || b.at - a.at)
      .map((x) => x.info)
  )
}

export function followGet(url: string): FollowInfo | null {
  const all = read<Follows>('follows', {})
  return Object.hasOwn(all, url)
    ? asInfo(all[url], read<NewsShelf>('news', {}), read<Progress>('progress', {}))
    : null
}

// ---- new chapters of followed series (updates.ts; only on this device) ----
interface News {
  fresh: NewChapter[]
  /** when it was last looked at */
  at: number
}
type NewsShelf = Record<string, News>
type SeenShelf = Record<string, Seen>

export function newsGet(url: string): News {
  const all = read<NewsShelf>('news', {})
  return Object.hasOwn(all, url) ? all[url] : { fresh: [], at: 0 }
}
/** Saves what was found (null: nothing could be read), and that it was looked at now. */
export function newsSet(url: string, fresh: NewChapter[] | null): void {
  const all = read<NewsShelf>('news', {})
  const had = Object.hasOwn(all, url) ? all[url].fresh : []
  all[url] = { fresh: fresh ?? had, at: Date.now() }
  write('news', all)
}
export function seenGet(url: string): Seen | null {
  const all = read<SeenShelf>('seen', {})
  return Object.hasOwn(all, url) ? all[url] : null
}
export function seenSet(url: string, seen: Seen): void {
  const all = read<SeenShelf>('seen', {})
  all[url] = seen
  write('seen', all)
}
/** "I've seen these": the new marks go, the chapters stay known. */
export function newsClear(url: string): void {
  const all = read<NewsShelf>('news', {})
  if (!Object.hasOwn(all, url)) return
  all[url].fresh = []
  write('news', all)
}
/** Forgets everything about a series that isn't followed any more. */
function newsForget(url: string): void {
  for (const shelf of ['news', 'seen']) {
    const all = read<Record<string, unknown>>(shelf, {})
    if (!Object.hasOwn(all, url)) continue
    delete all[url]
    write(shelf, all)
  }
}

export function followSet(meta: FollowMeta, following: boolean): void {
  const all = read<Follows>('follows', {})
  if (following)
    all[meta.seriesUrl] = {
      ...all[meta.seriesUrl],
      ...meta,
      following: true,
      at: Date.now(),
      changed: Date.now()
    }
  else delete all[meta.seriesUrl]
  if (!following) newsForget(meta.seriesUrl)
  else if (!seenGet(meta.seriesUrl)) {
    // the list you are looking at is where "new" starts
    const list = seriesCached(meta.seriesUrl)?.chapters ?? []
    if (list.length > 0) seenSet(meta.seriesUrl, firstLook(list))
  }
  write('follows', all)
  changed('follow', meta.seriesUrl)
}

export function followCategory(url: string, category: FollowCategory): void {
  const all = read<Follows>('follows', {})
  if (all[url]) {
    all[url].category = category
    all[url].changed = Date.now()
    write('follows', all)
    if (category === 'finished' || category === 'dropped') newsClear(url)
    changed('follow', url)
  }
}

// ---- for the account (account.ts): the same things, one at a time ----
const SHELF = { progress: 'progress', follow: 'follows' } as const

export function syncGet(kind: 'progress' | 'follow', key: string): Value | null {
  const all = read<Record<string, Value>>(SHELF[kind], {})
  return Object.hasOwn(all, key) ? all[key] : null
}
export function syncSet(kind: 'progress' | 'follow', key: string, value: Value | null): void {
  const all = read<Record<string, Value>>(SHELF[kind], {})
  if (value === null) delete all[key]
  else all[key] = value
  if (kind === 'follow' && value === null) newsForget(key)
  write(SHELF[kind], kind === 'progress' ? newest(all as Progress) : all)
}
export function syncAll(): { kind: 'progress' | 'follow'; key: string }[] {
  return (['progress', 'follow'] as const).flatMap((kind) =>
    Object.keys(read<Record<string, Value>>(SHELF[kind], {})).map((key) => ({ kind, key }))
  )
}
/** Forgets what was read and followed in this browser. */
export function clearThings(): void {
  remove('progress')
  remove('follows')
  remove('series')
  remove('news')
  remove('seen')
  remove('newsAt')
}

// ---- settings ----
const DEFAULTS: AppSettings = { showLibrary: true, recommendations: false, myanimelist: false }

export function getSettings(): AppSettings {
  return { ...DEFAULTS, ...read<Partial<AppSettings>>('settings', {}) }
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  write('settings', next)
  return next
}

// ---- recently opened chapter lists (so a series opens instantly the second time) ----
type SeriesCache = Record<string, { at: number; detail: SeriesDetail }>

export function seriesCached(url: string): SeriesDetail | null {
  return read<SeriesCache>('series', {})[url]?.detail ?? null
}

/** The saved list is out of date: the series is read again when it is opened. */
export function seriesForget(url: string): void {
  const all = read<SeriesCache>('series', {})
  if (!Object.hasOwn(all, url)) return
  delete all[url]
  write('series', all)
}

export function seriesSave(d: SeriesDetail): void {
  const all = read<SeriesCache>('series', {})
  all[d.url] = { at: Date.now(), detail: d }
  const keys = Object.keys(all)
  if (keys.length > 40)
    for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 40))
      delete all[k]
  write('series', all)
}
