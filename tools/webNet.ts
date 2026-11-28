/*
 * Plain requests for the web catalog tools: one site is asked slowly (a pause between requests), its robots.txt is
 * kept, and a "verify you are human" page is never got around (the site is simply left out).
 */
import { gunzipSync } from 'node:zlib'
import { parseRobots, type Robots } from '../src/main/robotsLogic.ts'
import {
  bestSeriesShape,
  NOT_SERIES_FILE,
  sitemapFiles,
  sitemapRows,
  type SitemapRow
} from '../src/core/sitemapLogic.ts'

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const CHALLENGE =
  /<title>[^<]*(just a moment|attention required|checking your browser|verify you are human|ddos-guard|security verification)/i
export const isChallenge = (status: number, html: string): boolean =>
  CHALLENGE.test(html.slice(0, 5000)) ||
  ((status === 403 || status === 503) && /cf-chl|challenge-platform|cf-ray/i.test(html))

export async function getRaw(
  url: string,
  timeout = 20000,
  method: 'GET' | 'POST' = 'GET'
): Promise<{ status: number; buf: Buffer; finalUrl: string }> {
  const r = await fetch(url, {
    method,
    signal: AbortSignal.timeout(timeout),
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xml;q=0.9,*/*;q=0.8',
      // (Madara sites answer their chapter-list requests only when they look like the page's own)
      ...(method === 'POST'
        ? { 'X-Requested-With': 'XMLHttpRequest', Referer: new URL(url).origin + '/' }
        : {})
    }
  })
  return { status: r.status, buf: Buffer.from(await r.arrayBuffer()), finalUrl: r.url || url }
}
export async function getText(
  url: string,
  method: 'GET' | 'POST' = 'GET'
): Promise<{ status: number; html: string; finalUrl: string }> {
  const r = await getRaw(url, 20000, method)
  return { status: r.status, html: r.buf.toString('utf8'), finalUrl: r.finalUrl }
}

const robotsOf = new Map<string, Promise<Robots>>()
export function robots(origin: string): Promise<Robots> {
  let p = robotsOf.get(origin)
  if (!p) {
    p = getText(origin + '/robots.txt')
      .then((r) =>
        r.status === 200 && !/<html/i.test(r.html.slice(0, 300))
          ? parseRobots(r.html)
          : { rules: [], sitemaps: [] }
      )
      .catch(() => ({ rules: [], sitemaps: [] }))
    robotsOf.set(origin, p)
  }
  return p
}
/** The pause a site asks for between requests (robots.txt "Crawl-delay" for everyone), in ms; 0 when it asks none. */
export async function crawlDelay(origin: string): Promise<number> {
  const r = await getText(origin + '/robots.txt').catch(() => null)
  if (!r || r.status !== 200 || /<html/i.test(r.html.slice(0, 300))) return 0
  let mine = false
  let inRules = false
  for (const line of r.html.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    if (key === 'user-agent') {
      if (inRules) mine = false
      inRules = false
      if (m[2].trim() === '*') mine = true
    } else {
      inRules = true
      if (key === 'crawl-delay' && mine) return Math.min(60, Number(m[2]) || 0) * 1000
    }
  }
  return 0
}

/** Longest matching rule wins; Allow beats Disallow on a tie (as in the app). */
export async function allowed(url: string): Promise<boolean> {
  const u = new URL(url)
  let best: Robots['rules'][number] | null = null
  for (const r of (await robots(u.origin)).rules) {
    if (!r.re.test(u.pathname + u.search)) continue
    if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r
  }
  return best ? best.allow : true
}

async function xml(url: string): Promise<string | null> {
  try {
    const r = await getRaw(url, 30000)
    if (r.status !== 200) return null
    const text = (r.buf[0] === 0x1f && r.buf[1] === 0x8b ? gunzipSync(r.buf) : r.buf).toString(
      'utf8'
    )
    return /<(urlset|sitemapindex)[\s>]/.test(text) ? text : null
  } catch {
    return null
  }
}

/** A site's series from its sitemap: what their addresses look like, and every one of them. */
export async function sitemapSeries(
  origin: string
): Promise<{ seriesRe: string; rows: SitemapRow[] } | null> {
  const r = await robots(origin)
  const starts = [
    ...new Set([
      ...r.sitemaps,
      origin + '/sitemap.xml',
      origin + '/sitemap_index.xml',
      origin + '/wp-sitemap.xml'
    ])
  ].slice(0, 6)
  let best: { seriesRe: string; files: string[]; first: string; n: number } | null = null
  for (const start of starts) {
    if (!/^https:/.test(start) || !(await allowed(start))) continue
    const top = await xml(start)
    if (!top) continue
    const files = sitemapFiles(top) ?? [start]
    const groups = new Map<string, string[]>()
    for (const f of files.slice(0, 400)) {
      const key = f.replace(/\d+/g, '#')
      groups.set(key, [...(groups.get(key) ?? []), f])
    }
    for (const [key, group] of [...groups].slice(0, 12)) {
      if (NOT_SERIES_FILE.test(key.slice(origin.length))) continue
      await sleep(300)
      const text = group[0] === start ? top : await xml(group[0])
      if (!text) continue
      const shape = bestSeriesShape(
        origin,
        sitemapRows(text).map((x) => x.loc)
      )
      if (shape && (!best || shape.count * group.length > best.n))
        best = { seriesRe: shape.re, files: group, first: text, n: shape.count * group.length }
    }
    if (best) break
  }
  if (!best) return null
  const re = new RegExp(best.seriesRe)
  const rows = new Map<string, SitemapRow>()
  for (const [i, f] of best.files.entries()) {
    if (i > 0) await sleep(300)
    const text = i === 0 ? best.first : await xml(f)
    for (const row of text ? sitemapRows(text) : [])
      if (re.test(row.loc) && !rows.has(row.loc)) rows.set(row.loc, row)
  }
  return { seriesRe: best.seriesRe, rows: [...rows.values()] }
}
