/*
 * A series' whole chapter list with plain requests only, for where there is no browser window to fall back on (the
 * web version). First the quick way (series.ts); when that says the page holds only part of the list, the rest is
 * asked for the way the site's own page does: its "full list" address, or its numbered pages. A list that still looks
 * cut short is never shown as if it were complete: the answer is null.
 */
import * as cheerio from 'cheerio'
import type { SeriesDetail } from '../preload/index.d'
import { dataChapters, parseMeta, parseSeries } from './staticParse'
import { finalizeChapters, looksIncomplete } from './chapters'
import { staticSeries, type GetPage } from './series'

/**
 * What was found out about a site by reading it in full (tools/web-strict.ts), where the general checks would refuse a
 * list that is fine:
 *   whole   its series page always holds every chapter it has (older ones were taken down), so a list that starts at
 *           chapter 131 is complete
 *   opaque  its chapter addresses don't name the series (…/chapter/660d8c1b163…), and its series page links to no
 *           other series' chapters
 */
const KNOWN_SITES: Record<string, { whole?: true; opaque?: true }> = {
  'flamecomics.xyz': { whole: true },
  'lagoonscans.com': { whole: true },
  'rokaricomics.com': { whole: true },
  'genztoons.org': { opaque: true },
  'timelesstoons.org': { opaque: true },
  'demonicscans.org': { opaque: true }
}

const MAX_PAGES = 40
const PAGE_LINK = /[?&](page|chapter_page|chapters_page|cpage)=(\d{1,3})(?=["\\&#])/gi

/** How many chapters the page itself says there are ("Showing 1 - 20 of 135", "Show all 35 chapters"), or 0. */
export function declaredTotal(html: string): number {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
  const m =
    /Showing\s+\d+\s*[–-]\s*\d+\s+of\s+(\d+)/i.exec(text) ??
    /(?:show|view|load|see|expand)\s+all\s+(\d+)\s+(?:chapters?|episodes?)/i.exec(text)
  return m ? Number(m[1]) : 0
}

/**
 * WeebCentral's own list, newest first, as it is: every link to a chapter is one of this series', whatever it is called
 * ("# 52", "S2 - Chapter 5", "Volume 3"). Its numbers start again each season, so chapters are never put together by
 * number.
 */
export function weebCentralChapters(
  html: string,
  pageUrl: string
): { title: string; url: string }[] {
  const $ = cheerio.load(html)
  const found = new Map<string, { title: string; url: string }>()
  $('a[href*="/chapters/"]').each((_, a) => {
    const at = new URL($(a).attr('href') ?? '', pageUrl)
    const title = $(a).find('span.grow > span').first().text().replace(/\s+/g, ' ').trim()
    if (at.origin === new URL(pageUrl).origin && title && !found.has(at.href))
      found.set(at.href, { title: title.slice(0, 80), url: at.href })
  })
  return [...found.values()]
}

/**
 * The newest part of a series' chapter list, for noticing new chapters: what its own page shows (usually one request),
 * or the whole list where that says nothing. It may be cut short, so it is never shown as the list.
 */
export async function newestChapters(
  fetchPage: GetPage,
  src: { chapterRe: string },
  url: string,
  slug: string
): Promise<{ title: string; url: string; alts?: string[] }[]> {
  let first: ReturnType<GetPage> | null = null
  const get: GetPage = (u, method = 'GET') =>
    u === url && method === 'GET' ? (first ??= fetchPage(u)) : fetchPage(u, method)
  const host = new URL(url).hostname.replace(/^www\./, '')
  const r = await get(url)
  if (r.status !== 200) throw new Error('HTTP ' + r.status)
  if (host === 'weebcentral.com') return weebCentralChapters(r.html, url)
  const quick = await staticSeries(get, src, url, slug)
  if (quick) return quick.chapters
  const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const shown = parseSeries(r.html, url, src.chapterRe).chapters
  const own = KNOWN_SITES[host]?.opaque ? shown : shown.filter((c) => flat(c.url).includes(slug))
  if (slug && own.length > 0) return finalizeChapters(own, slug, url)
  return (await wholeSeries(get, src, url, slug))?.chapters ?? []
}

export async function wholeSeries(
  fetchPage: GetPage,
  src: { chapterRe: string },
  url: string,
  slug: string
): Promise<SeriesDetail | null> {
  // the series page itself is needed by both ways: fetched once
  let first: ReturnType<GetPage> | null = null
  const get: GetPage = (u, method = 'GET') =>
    u === url && method === 'GET' ? (first ??= fetchPage(u)) : fetchPage(u, method)

  const weeb = new URL(url).hostname.replace(/^www\./, '') === 'weebcentral.com'
  const quick = weeb ? null : await staticSeries(get, src, url, slug)
  if (quick) return quick
  try {
    const r = await get(url)
    if (r.status !== 200) return null
    const page = parseSeries(r.html, url, src.chapterRe)
    const site = KNOWN_SITES[new URL(url).hostname.replace(/^www\./, '')] ?? {}
    const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
    const details = (): Omit<SeriesDetail, 'chapters'> => ({
      url,
      title: page.title,
      cover: page.cover,
      description: page.description,
      ...parseMeta(r.html, url)
    })
    const done = (list: { title: string; url: string }[], total: number): SeriesDetail | null => {
      const chapters = finalizeChapters(list, slug, url)
      if (chapters.length === 0 || (!site.whole && looksIncomplete(chapters))) return null
      if (total > 0 && chapters.length < total * 0.9) return null
      return { ...details(), chapters }
    }

    // WeebCentral: the page shows the newest few, a button asks …/full-chapter-list for all of them
    if (weeb) {
      const full = /hx-get="([^"]+\/full-chapter-list)"/.exec(r.html)?.[1]
      let html = r.html
      if (full) {
        const at = new URL(full, url)
        if (at.origin !== new URL(url).origin) return null
        const all = await get(at.href)
        if (all.status !== 200) return null
        html = all.html
      }
      const chapters = weebCentralChapters(html, url)
      return chapters.length > 0 ? { ...details(), chapters } : null
    }

    // "View all chapters" on a page of its own (MangaGeko)
    const allPage = [...r.html.matchAll(/href="([^"#?]+\/all-chapters\/?)"/gi)]
      .map((m) => new URL(m[1], url))
      .find((u) => u.origin === new URL(url).origin && u.pathname.startsWith(new URL(url).pathname))
    if (allPage) {
      const all = await get(allPage.href)
      if (all.status !== 200) return null
      return done(parseSeries(all.html, url, src.chapterRe).chapters, 0)
    }

    const total = declaredTotal(r.html)
    const acc = new Map(
      [...page.chapters, ...dataChapters(r.html, url, page.chapters)].map((c) => [c.url, c])
    )
    // the chapters some other series' box links to don't count as this series' own
    if (slug && !site.opaque && ![...acc.keys()].some((u) => flat(u).includes(slug))) return null

    // numbered pages of the same address (…?page=2): walk them all
    const links = [...r.html.replace(/&amp;/g, '&').matchAll(PAGE_LINK)]
    if (links.length > 0) {
      const name = links[0][1]
      const last = Math.max(...links.filter((m) => m[1] === name).map((m) => Number(m[2])))
      if (last > MAX_PAGES) return null
      const base = url.replace(/[?#].*$/, '')
      const read = async (n: number): Promise<number> => {
        const p = await get(`${base}?${name}=${n}`)
        if (p.status !== 200) throw new Error('a page of the list is missing')
        let fresh = 0
        for (const c of parseSeries(p.html, url, src.chapterRe).chapters)
          if (!acc.has(c.url)) {
            acc.set(c.url, c)
            fresh++
          }
        return fresh
      }
      for (let n = 2; n <= last; n += 4)
        await Promise.all(Array.from({ length: Math.min(4, last - n + 1) }, (_, i) => read(n + i)))
      // a pager that only names the next few pages: go on until one brings nothing new
      let n = last + 1
      while (last > 1 && n <= MAX_PAGES && (await read(n).catch(() => 0)) > 0) n++
      if (n > MAX_PAGES) return null
      return done([...acc.values()], total)
    }
    // "Show all 35 chapters", and all 35 are already in the page
    return total > 0 || site.whole || (site.opaque && !page.paged)
      ? done([...acc.values()], total)
      : null
  } catch {
    return null
  }
}
