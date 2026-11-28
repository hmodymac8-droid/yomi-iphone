import type { FeedApiDef, SeriesDetail, SourceDef } from '../preload/index.d'
import type { GrabResult } from './grabber'
import { fetchHtml, fetchJson } from './http'
import * as core from '../core/feed'
import type { GetPage } from '../core/series'

/*
 * Sites that are JavaScript apps (Next.js and the like) draw their pages from a data feed, a JSON API, so their web
 * pages hold no chapter lists and no pictures until the page's code has run. Yomi reads the feed instead: the whole
 * title list with genres, type and status in a handful of requests, a series' chapter list and a chapter's pages in
 * one request each. No browser window, no waiting for the page to build itself.
 *
 * It is found by itself: the site's home page names its feed in its scripts, and a feed that answers like a
 * 'series-feed' (a paged list of series, and a list of chapters per series) is used. Any site built on such a feed
 * works with no further setup; a feed with another shape needs its own small reader added here.
 *
 * Series live at <site>/series/<id> and chapters at <site>/chapter/<id> (the addresses the site's own pages use).
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export type { FeedItem } from '../core/feed'

// ---- which sites have a feed (by host, so a chapter address finds its feed) --------------------------------------

const feeds = new Map<string, { def: FeedApiDef; origin: string }>()
const hostKey = (u: string): string => new URL(u).hostname.replace(/^www\./, '')

export function registerFeedSources(list: SourceDef[]): void {
  for (const s of list) {
    if (!s.api) continue
    try {
      feeds.set(hostKey(s.baseUrl), { def: s.api, origin: new URL(s.baseUrl).origin })
    } catch {
      /* not an address */
    }
  }
}

/** Drop the old host after a source moves, and register the feed at its new address. */
export function reregisterFeed(src: SourceDef, previousBaseUrl?: string): void {
  if (previousBaseUrl) {
    try {
      feeds.delete(hostKey(previousBaseUrl))
    } catch {
      /* not an address */
    }
  }
  registerFeedSources([src])
}

export function feedFor(url: string): { def: FeedApiDef; origin: string } | undefined {
  try {
    return feeds.get(hostKey(url))
  } catch {
    return undefined
  }
}

// ---- reading the feed --------------------------------------------------------------------------------------------

const get: GetPage = async (url) => {
  const r = await fetchJson<unknown>(url)
  return { status: r.status, html: JSON.stringify(r.data), finalUrl: url }
}
export const feedList = (
  def: FeedApiDef,
  origin: string,
  page: number
): ReturnType<typeof core.feedList> => core.feedList(get, def, origin, page)
export const feedSeries = (
  def: FeedApiDef,
  origin: string,
  url: string,
  newestOnly = false
): Promise<SeriesDetail> => core.feedSeries(get, def, origin, url, newestOnly)
export const feedChapter = (def: FeedApiDef, origin: string, url: string): Promise<GrabResult> =>
  core.feedChapter(get, def, origin, url)

// ---- finding the feed of a site ----------------------------------------------------------------------------------

/** Does this address answer like a 'series-feed'? (a paged list of series, and a chapter list for one of them) */
async function probe(base: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await probeOnce(base)) return true
    await sleep(900)
  }
  return false
}

async function probeOnce(base: string): Promise<boolean> {
  try {
    const r = await fetchJson<{ count?: number; results?: { id?: unknown; title?: unknown }[] }>(
      base + 'series/?page=1&page_size=1',
      12000
    )
    const d = r.data
    if (r.status !== 200 || !d || typeof d.count !== 'number' || !Array.isArray(d.results))
      return false
    const first = d.results[0]
    if (!first || typeof first.id !== 'number' || typeof first.title !== 'string') return false
    const c = await fetchJson<{ count?: number; results?: unknown[] }>(
      base + `chapters/?serie=${first.id}&page_size=1`,
      12000
    )
    return (
      c.status === 200 &&
      !!c.data &&
      typeof c.data.count === 'number' &&
      Array.isArray(c.data.results)
    )
  } catch {
    return false
  }
}

/**
 * Looks for a feed behind a JavaScript-app site: the home page's scripts name the address their data comes from.
 * Null for an ordinary site (checked from its first page alone, so it costs one quick request).
 */
export async function detectFeedApi(origin: string): Promise<FeedApiDef | null> {
  const started = Date.now() // (reading scripts stops after ~10 s: a site with no feed must not slow adding it)
  let html = ''
  for (let attempt = 0; attempt < 3 && !html; attempt++) {
    try {
      const r = await fetchHtml(origin + '/', 15000)
      if (r.status === 200) html = r.html
      else if (r.status >= 400 && r.status < 500 && r.status !== 429) return null // a closed door, not a hiccup
    } catch {
      /* a hiccup: try again */
    }
    if (!html) await sleep(900 * (attempt + 1))
  }
  if (!html) return null
  // only sites built as JavaScript apps (an ordinary page lists its own titles and chapters)
  if (
    !/\/_next\/static\/|__NUXT__|\/_nuxt\/|__sveltekit|ng-version=|\/static\/js\/[^"']+\.js/i.test(
      html
    )
  )
    return null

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
      if (await probe(base)) return { kind: 'series-feed', base }
    }
    return null
  }

  collect(html)
  let hit = await tryFound()
  if (hit) return hit

  const host = hostKey(origin)
  const scripts = [
    ...new Set(
      [...html.matchAll(/(?:src|href)=["']([^"']+\.js)(?:\?[^"']*)?["']/g)].map((m) => m[1])
    )
  ]
    .map((s) => {
      try {
        return new URL(s, origin + '/').href
      } catch {
        return ''
      }
    })
    .filter((u) => u && hostKey(u) === host)
    .slice(0, 40)
  for (let i = 0; i < scripts.length && !hit && Date.now() - started < 10000; i += 8) {
    const texts = await Promise.all(
      scripts.slice(i, i + 8).map((u) =>
        fetchHtml(u, 10000)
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
