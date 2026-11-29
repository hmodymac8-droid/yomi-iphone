/*
 * New chapters of the series you follow, on the web: checked in your browser while Yomi is open, through the site
 * reader (the rules are in core/newChapters.ts).
 *
 * The site reader's free plan is shared by everyone, so this is careful: usually one request a series, a series at most
 * every three hours, 20 at a time with pauses, only while Yomi is on screen, and it stops when anything looks wrong.
 */
import type { NewChapter, UpdateStatus } from '../preload/index.d'
import { compare, dueNow, firstLook, keepNew, notNewest } from '../core/newChapters'
import * as store from './store'

type Ch = { title: string; url: string; alts?: string[] }
export interface Reader {
  /** The newest part of a series' chapter list, as cheaply as its site allows. */
  newest(sourceId: string, url: string): Promise<Ch[]>
  /** The whole list. */
  whole(sourceId: string, url: string): Promise<Ch[]>
}

const EVERY = 3 * 3600_000
const MANUAL_EVERY = 5 * 60_000
const FIRST_AFTER = 15_000
const LOOK_EVERY = 20 * 60_000
const PAUSE = 1500

let reader: Reader | null = null
let checking = false
const watchers = new Set<(s: UpdateStatus) => void>()

export const status = (): UpdateStatus => ({
  checking,
  lastChecked: store.read<number>('newsAt', 0),
  autoDownload: false,
  following: store.followList().length
})
export function onStatus(cb: (s: UpdateStatus) => void): () => void {
  watchers.add(cb)
  return () => watchers.delete(cb)
}
/** Tells the screens, and the number on the installed app's icon. */
export function tell(): void {
  const s = status()
  watchers.forEach((w) => w(s))
  const n = store.followList().reduce((sum, f) => sum + f.unread, 0)
  const nav = navigator as Navigator & {
    setAppBadge?: (n: number) => Promise<void>
    clearAppBadge?: () => Promise<void>
  }
  void (n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => undefined)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const visible = (): boolean => document.visibilityState === 'visible' && navigator.onLine !== false

/** Looks at one series. False: its site didn't answer. */
async function look(r: Reader, sourceId: string, url: string): Promise<boolean> {
  let list: Ch[]
  try {
    const seen = store.seenGet(url)
    list = seen ? await r.newest(sourceId, url) : await r.whole(sourceId, url)
    if (seen && notNewest(seen, list)) list = await r.whole(sourceId, url)
  } catch {
    // (asked again later like any other, not at once)
    if (store.followGet(url)) store.newsSet(url, null)
    return false
  }
  // things may have changed while waiting: unfollowed, signed out, or checked in another tab
  if (!store.followGet(url)) return true
  const seen = store.seenGet(url)
  const now = Date.now()
  if (list.length === 0) store.newsSet(url, null)
  else if (!seen) {
    store.seenSet(url, firstLook(list))
    store.newsSet(url, [])
  } else {
    const found = compare(seen, list, now)
    store.seenSet(url, found.seen)
    if (found.fresh.length > 0) store.seriesForget(url)
    const have: NewChapter[] = store.newsGet(url).fresh
    store.newsSet(url, keepNew(have, found.fresh))
  }
  return true
}

async function round(manual: boolean): Promise<void> {
  if (!reader || checking || !visible()) return
  const due = dueNow(
    store.followList(),
    Date.now(),
    manual ? MANUAL_EVERY : EVERY,
    manual ? 60 : 20
  )
  if (due.length === 0) {
    if (manual) {
      store.write('newsAt', Date.now())
      tell()
    }
    return
  }
  checking = true
  tell()
  let failed = 0
  let done = 0
  try {
    for (const f of due) {
      if (!visible()) break
      if (await look(reader, f.sourceId, f.seriesUrl)) {
        failed = 0
        done++
      } else if (++failed >= 3) break // offline, or too many requests: later
      tell()
      await sleep(PAUSE)
    }
  } finally {
    checking = false
    if (done > 0) store.write('newsAt', Date.now())
    tell()
  }
}

/** Checks now. One tab at a time: a second one leaves it to the first. */
export async function check(manual: boolean): Promise<void> {
  if (!navigator.locks) return round(manual)
  await navigator.locks.request('yomi-news', { ifAvailable: true }, async (lock) => {
    if (lock) await round(manual)
  })
}

export function startUpdates(r: Reader): void {
  reader = r
  tell()
  setTimeout(() => void check(false), FIRST_AFTER)
  setInterval(() => void check(false), LOOK_EVERY)
  document.addEventListener('visibilitychange', () => {
    if (visible()) setTimeout(() => void check(false), FIRST_AFTER)
  })
  // another tab found something, or read something
  window.addEventListener('storage', (e) => {
    if (e.key === store.PREFIX + 'news' || e.key === store.PREFIX + 'progress') tell()
  })
}
