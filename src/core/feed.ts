/*
 * Reading a site's data feed (a JSON API): its title list, a series with its chapters, a chapter's pages. Shared by the
 * Windows app (src/main/feedapi.ts, which also finds feeds) and the web version; each gives its own way to fetch.
 */
import type { FeedApiDef, SeriesDetail } from '../preload/index.d'
import { canonGenres, type SeriesType } from './staticParse'
import type { GetPage } from './series'

/** The feeds the web version reads (the app finds them by itself; a web page can't look through a site's scripts). */
export const WEB_FEEDS: Record<string, FeedApiDef> = {
  'meshmanga.com': { kind: 'series-feed', base: 'https://appswat.com/v2/api/v2/' }
}
export function webFeed(url: string): { def: FeedApiDef; origin: string } | null {
  const u = new URL(url)
  return Object.hasOwn(WEB_FEEDS, u.hostname)
    ? { def: WEB_FEEDS[u.hostname], origin: u.origin }
    : null
}

const PAGE = 200 // the feed gives at most 200 per page
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface FeedItem {
  url: string
  title: string
  cover: string
  type?: SeriesType
  genres: string[]
  /** how many chapters it has, when the feed says so */
  chapters?: number
  /** a novel (text, no pictures): not listed */
  novel?: boolean
}

async function getJson<T>(get: GetPage, def: FeedApiDef, path: string): Promise<T> {
  let last: unknown
  for (let i = 0; i < 3; i++) {
    try {
      const r = await get(def.base + path)
      const data = r.status === 200 ? (JSON.parse(r.html) as T | null) : null
      if (data) return data
      if (r.status === 404) throw new Error('This page is not on the site any more.')
      last = new Error(`The site's data feed answered with an error (${r.status}).`)
    } catch (e) {
      if (/not on the site/.test(String(e))) throw e
      last = e
    }
    await sleep(700 * (i + 1))
  }
  throw last instanceof Error ? last : new Error(String(last))
}

interface Named {
  name?: string
}
interface RawSeries {
  id: number
  title?: string
  type?: Named | null
  status?: Named | null
  genres?: Named[] | null
  poster?: { thumbnail?: string; medium?: string } | null
  chapters_count?: number
}

function mapType(name: string): SeriesType | undefined {
  if (/كوري|كورية|ويبتون|manhwa|webtoon|korean/i.test(name)) return 'manhwa'
  if (/صيني|صينية|مانها|manhua|chinese/i.test(name)) return 'manhua'
  if (/ياباني|يابانية|مانجا|manga|japanese/i.test(name)) return 'manga'
  return undefined
}

function mapStatus(name: string): SeriesDetail['status'] {
  if (/متوقف|hiatus/i.test(name)) return 'hiatus'
  if (/ملغ|cancel|drop/i.test(name)) return 'cancelled'
  if (/مكتمل|complete|finished/i.test(name)) return 'completed'
  if (/مستمر|ongoing|publishing/i.test(name)) return 'ongoing'
  return undefined
}

const seriesUrl = (origin: string, id: number | string): string => `${origin}/series/${id}`
const chapterUrl = (origin: string, id: number | string): string => `${origin}/chapter/${id}`
const poster = (p: RawSeries['poster']): string => p?.medium || p?.thumbnail || ''

/** One page (200) of the site's title list, with each title's type and genres. */
export async function feedList(
  get: GetPage,
  def: FeedApiDef,
  origin: string,
  page: number
): Promise<{ items: FeedItem[]; total: number; hasNext: boolean }> {
  const j = await getJson<{ count?: number; next?: string | null; results?: RawSeries[] }>(
    get,
    def,
    `series/?page=${page}&page_size=${PAGE}`
  )
  const items: FeedItem[] = (j.results ?? [])
    .filter((r) => r && typeof r.id === 'number' && r.title)
    .map((r) => ({
      url: seriesUrl(origin, r.id),
      title: String(r.title).replace(/\s+/g, ' ').trim(),
      cover: poster(r.poster),
      type: r.type?.name ? mapType(r.type.name) : undefined,
      genres: canonGenres((r.genres ?? []).map((g) => g.name ?? '').filter(Boolean)),
      chapters: r.chapters_count,
      novel: !!r.type?.name && /رواية|novel/i.test(r.type.name)
    }))
  return { items, total: j.count ?? items.length, hasNext: !!j.next }
}

interface RawChapter {
  id: number
  title?: string
  chapter?: string | number | null
}

/** The chapter list, newest first. `newestOnly` reads just the last ~50-100 chapters (for update checks). */
async function feedChapters(
  get: GetPage,
  def: FeedApiDef,
  origin: string,
  id: string,
  newestOnly: boolean
): Promise<{ title: string; url: string }[]> {
  const raw: RawChapter[] = []
  const first = await getJson<{ count?: number; results?: RawChapter[] }>(
    get,
    def,
    `chapters/?serie=${id}&page=1&page_size=${newestOnly ? 1 : PAGE}`
  )
  const count = first.count ?? first.results?.length ?? 0
  if (!newestOnly) {
    raw.push(...(first.results ?? []))
    const pages = Math.ceil(count / PAGE)
    for (let p = 2; p <= pages; p++) {
      raw.push(
        ...((
          await getJson<{ results?: RawChapter[] }>(
            get,
            def,
            `chapters/?serie=${id}&page=${p}&page_size=${PAGE}`
          )
        ).results ?? [])
      )
    }
  } else if (count > 0) {
    // the feed lists oldest first: the newest chapters are on the last pages
    const last = Math.ceil(count / 50)
    for (const p of [last, last - 1].filter((n) => n >= 1)) {
      raw.push(
        ...((
          await getJson<{ results?: RawChapter[] }>(
            get,
            def,
            `chapters/?serie=${id}&page=${p}&page_size=50`
          )
        ).results ?? [])
      )
    }
  }
  // A chapter's number: the "chapter" field when it is a plain number; otherwise the number written in it
  // ("FREE115", "el.115", "166 FREE") or in the chapter's title.
  const numberIn = (t: string): number => {
    const m = /(\d+(?:\.\d+)?)/.exec(t)
    return m ? Number(m[1]) : NaN
  }
  const rows = raw.map((c) => {
    const text = c.chapter == null ? '' : String(c.chapter).trim()
    let n = text === '' ? NaN : Number(text)
    if (!Number.isFinite(n)) n = numberIn(text)
    if (!Number.isFinite(n)) n = numberIn(String(c.title ?? ''))
    return {
      id: c.id,
      n,
      title: Number.isFinite(n)
        ? `Chapter ${n}`
        : String(c.title || (text ? `Chapter ${text}` : 'Chapter')).trim(),
      url: chapterUrl(origin, c.id)
    }
  })
  rows.sort((a, b) => {
    const fa = Number.isFinite(a.n)
    const fb = Number.isFinite(b.n)
    if (fa && fb && a.n !== b.n) return b.n - a.n
    if (fa !== fb) return fa ? -1 : 1
    return b.id - a.id
  })
  // two chapters with the same number (a re-upload, a "FREE" copy): the later one is told apart, not hidden
  const used = new Map<string, number>()
  for (const r of rows) {
    const k = r.title.toLowerCase()
    const times = (used.get(k) ?? 0) + 1
    used.set(k, times)
    if (times > 1) r.title = `${r.title} (${times})`
  }
  const seen = new Set<string>()
  return rows
    .filter((r) => !seen.has(r.url) && seen.add(r.url))
    .map((r) => ({ title: r.title, url: r.url }))
}

/** A series page: its details and the whole chapter list. */
export async function feedSeries(
  get: GetPage,
  def: FeedApiDef,
  origin: string,
  url: string,
  newestOnly = false
): Promise<SeriesDetail> {
  const id = /\/series\/(\d+)/.exec(url)?.[1]
  if (!id) throw new Error('This is not a series address of that site.')
  const [info, chapters] = await Promise.all([
    getJson<RawSeries & { story?: string; alternative?: string | null }>(
      get,
      def,
      `series/${id}/`
    ),
    feedChapters(get, def, origin, id, newestOnly)
  ])
  return {
    url,
    title: String(info.title ?? '')
      .replace(/\s+/g, ' ')
      .trim(),
    cover: poster(info.poster),
    description: String(info.story ?? '')
      .replace(/\r/g, '')
      .trim(),
    type: info.type?.name ? mapType(info.type.name) : undefined,
    genres: canonGenres((info.genres ?? []).map((g) => g.name ?? '').filter(Boolean)),
    status: info.status?.name ? mapStatus(info.status.name) : undefined,
    chapters
  }
}

/** A chapter's pictures, in order. */
export async function feedChapter(
  get: GetPage,
  def: FeedApiDef,
  origin: string,
  url: string
): Promise<{ url: string; title: string; pages: string[] }> {
  const id = /\/chapter\/(\d+)/.exec(url)?.[1]
  if (!id) throw new Error('This is not a chapter address of that site.')
  void origin
  const c = await getJson<{
    title?: string
    serie?: { title?: string } | null
    images?: { image?: string; order?: number }[]
  }>(get, def, `chapters/${id}/`)
  const pages = (c.images ?? [])
    .filter((i) => i.image)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((i) => String(i.image))
  return { url, title: [c.serie?.title, c.title].filter(Boolean).join(' · '), pages }
}
