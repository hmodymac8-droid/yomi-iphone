import { session } from 'electron'
import {
  ensureSession,
  grabChapter,
  grabChapterLight,
  NEEDS_ACCOUNT,
  refererHints,
  type GrabResult
} from './grabber'
import { fetchHtml } from './http'
import { feedChapter, feedFor } from './feedapi'
import { plainChapter } from '../core/chapter'
import { flavorCdnPages } from './sealed'
import { getMode, setMode } from './hostmode'
import {
  classifyFailure,
  outageError,
  type FailureKind
} from '../core/repair'

const TTL = 20 * 60 * 1000
const cache = new Map<string, { at: number; res: GrabResult }>()
const inflight = new Map<string, Promise<GrabResult>>()

const usable = (r: GrabResult | null): r is GrabResult => !!r && r.pages.length >= 2

const FAULT_RANK: Record<FailureKind, number> = {
  none: 0,
  timeout: 1,
  network: 2,
  http: 3,
  cloudflare: 4,
  moved: 5
}
const faults = new Map<string, { kind: FailureKind; detail: string }>()

function rememberFault(url: string, kind: FailureKind, detail: string): void {
  if (kind === 'none') return
  const prev = faults.get(url)
  if (!prev || FAULT_RANK[kind] >= FAULT_RANK[prev.kind]) {
    faults.set(url, { kind, detail: detail.slice(0, 160) })
  }
}

/** Pages win. An empty result after a real outage (5xx, timeout, block, dead host) is reported as one. */
function finish(url: string, res: GrabResult): GrabResult {
  const fault = faults.get(url)
  faults.delete(url)
  if (res.pages.length > 0) return res
  if (fault) throw new Error(outageError(fault.kind, fault.detail))
  return res
}

export interface SourceSignal {
  url: string
  ok: boolean
  landed?: string
  error?: string
}

let signal: (s: SourceSignal) => void = () => undefined
/** The repair record hears about chapter fetches without this file knowing the catalog. */
export function setSourceSignal(fn: (s: SourceSignal) => void): void {
  signal = fn
}

async function viaHttp(url: string): Promise<GrabResult | null> {
  // the page itself is read by the shared code (core/chapter.ts), through the app's own session
  const { chapter: c, fault } = await plainChapter((u, method = 'GET') => fetchHtml(u, 15000, method), url)
  // A dead host, a 5xx or a browser check is remembered, then the browser ways still get a turn.
  if (fault) {
    rememberFault(url, fault.kind, fault.detail)
    return null
  }
  if (!c) return null
  try {
    if (c.locked) lockedNotes.set(url, c.locked)
    // encrypted pictures (Stellar Saber): their addresses carry the chapter's key, see sealed.ts
    const sealed = await flavorCdnPages(c.html, url)
    const pages = sealed ?? c.pages
    return {
      url,
      title: c.title,
      pages,
      landed: c.landed,
      ...(sealed || c.exact ? { fromSite: true } : {})
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    rememberFault(url, classifyFailure(message), message)
    return null
  }
}

/**
 * The address a page says it is (its canonical link or og:url), else the one it was fetched from. A redirect isn't
 * always visible in the response, but a site's home page still names itself as the home page.
 */
async function viaLight(url: string): Promise<GrabResult | null> {
  try {
    return await grabChapterLight(url)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (message === NEEDS_ACCOUNT) {
      lockedNotes.set(url, message) // members only: say so, like a chapter the site sells
      return null
    }
    rememberFault(url, classifyFailure(message), message)
    return null
  }
}

function sameList(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false
  const set = new Set(b)
  const overlap = a.filter((u) => set.has(u)).length
  const ratio = a.length / b.length
  return overlap >= 0.9 * Math.min(a.length, b.length) && ratio >= 0.9 && ratio <= 1.1
}

/**
 * Is a fast result trustworthy compared with the slow full-browser result? The full browser can MISS
 * lazy-loaded pages but doesn't invent them, so a fast result may have more pages than it, never far fewer.
 */
function agreesWithFull(fast: GrabResult | null, full: GrabResult): boolean {
  if (!usable(fast)) return false
  const set = new Set(fast.pages)
  const overlap = full.pages.filter((u) => set.has(u)).length
  return fast.pages.length >= 0.8 * full.pages.length && overlap >= 0.9 * full.pages.length
}

/**
 * Three ways to get a chapter's page list, fastest first:
 *   static  plain HTTP + HTML parsing            (no browser at all)
 *   light   hidden browser without images        (for sites that build the list with JavaScript)
 *   browser hidden browser loading every image   (last resort: slow, and lazy pages can be missed)
 * Per site we remember the fastest one that agreed with the others.
 */
async function grab(url: string): Promise<GrabResult> {
  try {
    return finish(url, await grabInner(url))
  } catch (e) {
    faults.delete(url)
    throw e
  } finally {
    lockedNotes.delete(url)
  }
}

/**
 * Chapters the site sells (see lockedChapterNote) or shows only to logged-in members (NEEDS_ACCOUNT): what to tell the
 * reader instead of showing coin pictures or waiting for pages that never come.
 */
const lockedNotes = new Map<string, string>()
function stopIfLocked(url: string): void {
  const note = lockedNotes.get(url)
  if (note) throw new Error(note)
}

/** Fetches the plain page to see whether the chapter is sold or members-only; throws that message if it is. */
async function lockCheck(url: string): Promise<void> {
  if (!lockedNotes.has(url)) {
    // (only the lock box is wanted here: a plain request the site refuses says nothing about the chapter)
    const before = faults.get(url)
    await viaHttp(url)
    if (before) faults.set(url, before)
    else faults.delete(url)
  }
  stopIfLocked(url)
}

async function grabInner(url: string): Promise<GrabResult> {
  const key = new URL(url).hostname + '|chapter'
  const mode = getMode(key)

  let single: GrabResult | null = null // the plain page's answer when it found exactly one picture
  if (mode === 'static') {
    const s = await viaHttp(url)
    stopIfLocked(url)
    if (s?.pages.length === 1) single = s
    if (usable(s)) return s
  }
  if (mode === 'static' || mode === 'light') {
    const l = await viaLight(url)
    stopIfLocked(url)
    const lonePage = l?.pages.length === 1 ? l.pages[0] : null
    if (usable(l)) return l
    // A chapter of one picture (KingOfShojo): both ways agree on it, so it is the chapter, not a failed read. (The full
    // browser would go looking for big pictures and could bring the sidebar's covers.)
    if (single && lonePage === single.pages[0]) return single
  }
  // No pages the site's usual way: a chapter the site sells shows its lock box instead (Violet Scans). Only the plain
  // page is checked for that box, and a site read through the browser never fetched it: look before giving up.
  if (mode === 'light') await lockCheck(url)
  if (mode === 'browser') {
    const b = await grabChapter(url)
    if (b.pages.length === 0) await lockCheck(url)
    return b
  }

  if (mode === undefined) {
    // First chapter opened on this site. Run all three ways side by side. The full browser is slow, so when
    // the fast ways agree on a healthy-looking list we show it right away and let the check finish in the
    // background; if it later shows the fast list was incomplete, that site is switched to the browser.
    const fullP = grabChapter(url).catch(() => null)
    const sP = viaHttp(url)
    const lP = viaLight(url)
    const healthy = (r: GrabResult | null): r is GrabResult => usable(r) && r.pages.length >= 3

    const verify = async (): Promise<GrabResult | null> => {
      const [s, l, full] = await Promise.all([sP, lP, fullP])
      // A list the site handed out itself (encrypted pictures, or one asked for by chapter number) is the site's own
      // word: a browser sees decrypted pictures as ones it made itself, or the sidebar's covers before the list.
      if (usable(s) && s.fromSite) {
        setMode(key, 'static')
        return full
      }
      if (!full || full.pages.length < 2) {
        // nothing to compare with: trust the fast ways only if they agree with each other
        if (usable(s) && usable(l) && sameList(s.pages, l.pages)) setMode(key, 'static')
        else if (usable(l)) setMode(key, 'light')
        return full
      }
      const mode: 'static' | 'light' | 'browser' = agreesWithFull(s, full)
        ? 'static'
        : agreesWithFull(l, full)
          ? 'light'
          : 'browser'
      setMode(key, mode)
      if (mode === 'browser') cache.delete(url) // whatever we showed from the fast ways was incomplete
      return full
    }

    // Answer as soon as the cheapest healthy result is in; the slower checks carry on in the background.
    const s = await sP
    // A sold chapter says nothing about how this site's chapters load: stop here, without settling a way for the site
    // (the other two ways finish on their own and are ignored).
    if (lockedNotes.has(url)) {
      void fullP
      lP.catch(() => null)
      stopIfLocked(url)
    }
    if (healthy(s)) {
      track(verify())
      return s
    }
    const l = await lP
    stopIfLocked(url) // members only (the site sent the light window to its login page)
    if (healthy(l)) {
      track(verify())
      return l
    }
    const full = await verify()
    if (full && full.pages.length >= 2) return full
    if (usable(s)) return s
    if (usable(l)) return l
    return full ?? { url, title: '', pages: [] }
  }
  return grabChapter(url)
}

// Background site checks still running (the dev smoke tests wait for these before quitting).
const pending = new Set<Promise<unknown>>()
function track(p: Promise<unknown>): void {
  pending.add(p)
  void p.finally(() => pending.delete(p))
}
export const settleVerifications = (): Promise<unknown> => Promise.allSettled([...pending])

/**
 * Some readers show ONE page per screen (…/read/<series>/<chapter>/1, /2...) and only that page's image is in the
 * address you can read. The images themselves are numbered (…/001, …/002), so once one numbered image is known the
 * next ones are asked for (a quick HEAD request each, a few at a time) until the site says there are no more.
 */
const NUMBERED = /^(.*\/)(\d{1,4})((?:\.[a-z0-9]{2,4})?\??[^/]*)$/i

async function exists(url: string, referer: string): Promise<boolean> {
  const ses = session.fromPartition('persist:sources')
  ensureSession()
  refererHints.set(url, referer)
  try {
    const r = await ses.fetch(url, { method: 'HEAD' })
    const type = (r.headers.get('content-type') ?? '').toLowerCase()
    return r.status === 200 && type.startsWith('image/')
  } catch {
    return false
  } finally {
    refererHints.delete(url)
  }
}

async function extendSequence(res: GrabResult): Promise<GrabResult> {
  const numbered = res.pages.filter((u) => NUMBERED.test(u))
  if (numbered.length !== 1 || res.pages.length > 4) return res // already a real list (or nothing to follow)
  const m = numbered[0].match(NUMBERED)!
  const [, head, digits, tail] = m
  const referer = new URL(res.url).origin + '/'
  const start = Number(digits)
  const zeros = digits.length - String(start).length // leading zeros of the first number (001 -> 2)
  // Sites do not always pad the same way: 001..009 then 010 (padded), 10 (plain) or 0010 (always two zeros first).
  const variants = (n: number): string[] =>
    [
      ...new Set([
        String(n).padStart(digits.length, '0'),
        String(n),
        '0'.repeat(Math.max(0, zeros)) + n
      ])
    ].map((d) => head + d + tail)
  const find = async (n: number): Promise<string | null> => {
    for (const u of variants(n)) if (await exists(u, referer)) return u
    return null
  }
  const found: string[] = [numbered[0]]
  const BATCH = 6
  for (let n = start + 1; n < start + 400; n += BATCH) {
    const got = await Promise.all(Array.from({ length: BATCH }, (_, i) => find(n + i)))
    let stop = false
    for (const u of got) {
      if (!u) {
        stop = true
        break
      }
      found.push(u)
    }
    if (stop) break
  }
  if (found.length < 2) return res
  return { ...res, pages: found }
}

/** Page list for a chapter: memory cache -> fastest verified method for the site. */
/**
 * A chapter address that ended up on the site's home page (the chapter is gone or moved). Its pictures are the home
 * page's banners, not the chapter, so it counts as "no pages": the reader then looks for the chapter on another site.
 */
export function sentHome(asked: string, landed: string | undefined): boolean {
  if (!landed) return false
  try {
    const a = new URL(asked)
    const l = new URL(landed)
    const home = (p: string): boolean => /^\/?(index\.(php|html?))?$|^\/home\/?$/i.test(p)
    return !home(a.pathname) && home(l.pathname)
  } catch {
    return false
  }
}

export function grabChapterFast(url: string): Promise<GrabResult> {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < TTL) return Promise.resolve(hit.res)
  const running = inflight.get(url)
  if (running) return running
  const feed = feedFor(url)
  const read: Promise<GrabResult> = feed
    ? feedChapter(feed.def, feed.origin, url) // a site with a data feed: its page list is one request
    : grab(url)
        .then((res) => (sentHome(url, res.landed) ? { url, title: res.title, pages: [] } : res))
        .then((res) => extendSequence(res).catch(() => res))
  const p = read
    .then((res) => {
      if (res.pages.length > 0) {
        signal({ url, ok: true, landed: res.landed })
        cache.set(url, { at: Date.now(), res })
      }
      return res
    })
    .catch((err: unknown) => {
      signal({ url, ok: false, error: err instanceof Error ? err.message : String(err) })
      throw err
    })
    .finally(() => inflight.delete(url))
  inflight.set(url, p)
  return p
}

let prefetchingLight = false
/**
 * The same for a chapter the mouse rests on: one at a time, and only where it is a plain request (moving down a long
 * list must not open one hidden browser after another).
 */
export async function prefetchLight(url: string): Promise<string[]> {
  if (prefetchingLight) return []
  if (!feedFor(url) && getMode(new URL(url).hostname + '|chapter') !== 'static') return []
  prefetchingLight = true
  try {
    return await prefetchChapter(url)
  } finally {
    prefetchingLight = false
  }
}

/** Warms the cache for a chapter the reader is likely to open next. Returns its first page URLs. */
export async function prefetchChapter(url: string): Promise<string[]> {
  try {
    return (await grabChapterFast(url)).pages.slice(0, 3)
  } catch {
    return []
  }
}
