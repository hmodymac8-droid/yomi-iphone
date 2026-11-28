/*
 * Understanding sitemaps (which files list series, what a series address looks like). No fetching here: the Windows
 * app (src/main/sitemap.ts) and the web catalog tools (tools/) each read the files their own way.
 */

export interface SitemapRow {
  loc: string
  image?: string
}

const decode = (s: string): string =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim()

/** Entries of a sitemap: each address, plus its picture if the sitemap lists one. */
export function sitemapRows(xml: string): SitemapRow[] {
  const rows: SitemapRow[] = []
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>([^<]+)<\/loc>/)?.[1]
    if (!loc) continue
    const image = m[1].match(/<image:loc>([^<]+)<\/image:loc>/)?.[1]
    rows.push({ loc: decode(loc), image: image ? decode(image) : undefined })
  }
  return rows
}

/** The sitemap files an index names, or null when it is not an index. */
export function sitemapFiles(xml: string): string[] | null {
  if (!/<sitemapindex[\s>]/.test(xml)) return null
  return [...xml.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)<\/loc>/g)].map((m) => decode(m[1]))
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Words in a sitemap file's name that mean "not the series list".
export const NOT_SERIES_FILE = /(chapter|chap|episode|page|static|post|tag|categor|author|artist|user|genre|image|video|news|blog)/i
// First path segments that are never series pages.
const NOT_SERIES_SEGMENT = /^(genre|genres|tag|tags|author|authors|artist|artists|user|users|u|category|categories|page|pages|search|collections|collection|community|forum|blog|news|chapter|chapters|read|reader|account|login|register|group|groups|scanlator|scanlators)$/i
const CHAPTERISH = /(chapter|chap|episode|ep|read)[-_/ ]?\d|\/ch[-_]?\d/i

interface Shape {
  key: string
  urls: string[]
}

/** Groups URLs by "shape" (how many path parts + the first one) and returns the likeliest series group. */
export function bestSeriesShape(origin: string, urls: string[]): { re: string; count: number } | null {
  const host = new URL(origin).hostname
  const shapes = new Map<string, Shape>()
  for (const u of urls) {
    let p: URL
    try {
      p = new URL(u)
    } catch {
      continue
    }
    if (p.hostname !== host) continue
    const segs = p.pathname.split('/').filter(Boolean)
    if (segs.length === 0) continue
    if (NOT_SERIES_SEGMENT.test(segs[0])) continue
    const key = segs.length === 1 ? '1|*' : `${segs.length}|${segs[0]}`
    const s = shapes.get(key) ?? { key, urls: [] }
    s.urls.push(u)
    shapes.set(key, s)
  }
  let best: Shape | null = null
  for (const s of shapes.values()) {
    const chapterish = s.urls.filter((u) => CHAPTERISH.test(new URL(u).pathname)).length
    if (chapterish > s.urls.length * 0.4) continue // these are chapter pages
    if (s.urls.length < 20) continue
    if (!best || s.urls.length > best.urls.length) best = s
  }
  if (!best) return null
  const [count, first] = best.key.split('|')
  const n = Number(count)
  const o = escapeRe(new URL(origin).origin)
  const re = n === 1 ? `^${o}/[^/?#]+/?$` : `^${o}/${escapeRe(first)}/${Array(n - 1).fill('[^/?#]+').join('/')}/?$`
  return { re, count: best.urls.length }
}
