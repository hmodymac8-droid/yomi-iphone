/*
 * Which picture servers let the website read their pictures (needed to save a chapter for reading offline). A web page
 * may show any picture, but can only keep one its server allows it to read (CORS).
 *
 *   npm run web:cors          every site, three chapters each, through the real Worker
 */
import { readFileSync } from 'node:fs'
import { wholeSeries } from '../src/core/wholeSeries.ts'
import { plainChapter } from '../src/core/chapter.ts'
import { feedChapter, feedSeries, webFeed } from '../src/core/feed.ts'
import { titleFromUrl } from '../src/core/chapters.ts'
import { pictureSite } from '../src/core/pictureHosts.ts'
import type { GetPage } from '../src/core/series.ts'
import { WEB_SITES } from './webCatalog.ts'

const ORIGIN = 'https://read.yomi-reader.workers.dev'
const WORKER = 'https://yomi-web-api.yomi-reader.workers.dev'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const get: GetPage = async (url, method = 'GET') => {
  await sleep(url.includes('weebcentral.com') ? 10_000 : 1000) // (its robots.txt asks for 10 s)
  const r = await fetch(
    `${WORKER}/page?u=${encodeURIComponent(url)}${method === 'POST' ? '&m=post' : ''}`,
    { headers: { Origin: ORIGIN } }
  )
  const b = (await r.json()) as {
    html?: string
    status?: number
    finalUrl?: string
    error?: string
  }
  if (typeof b.html !== 'string') throw new Error(b.error ?? 'HTTP ' + r.status)
  return { status: b.status ?? 200, html: b.html, finalUrl: b.finalUrl ?? url }
}

/** What a browser would see, following redirects (every hop must allow it). */
async function look(u: string): Promise<string> {
  const r = await fetch(u, {
    headers: { Origin: ORIGIN, 'User-Agent': 'Mozilla/5.0 Chrome/142.0.0.0 Safari/537.36' },
    signal: AbortSignal.timeout(20_000)
  })
  const size = (await r.arrayBuffer()).byteLength
  const allow = r.headers.get('access-control-allow-origin')
  return `${r.status} ${allow === '*' || allow === ORIGIN ? 'CORS' : 'no'}${r.redirected ? ' redirected' : ''} ${r.headers.get('content-type')} ${Math.round(size / 1024)}KB`
}

const only = process.argv.slice(2)
for (const s of WEB_SITES) {
  if (only.length > 0 && !only.includes(s.id)) continue
  try {
    const raw = JSON.parse(readFileSync(`web-data/${s.id}.json`, 'utf8')) as {
      series: { url: string }[]
    }
    const list = raw.series
    const seen = new Map<string, string>()
    let chapters = 0
    for (const at of [0.05, 0.4, 0.75]) {
      const url = list[Math.floor(list.length * at)]?.url
      if (!url) continue
      try {
        const feed = webFeed(url)
        const d = feed
          ? await feedSeries(get, feed.def, feed.origin, url)
          : await wholeSeries(
              get,
              { chapterRe: (s as { chapterRe?: string }).chapterRe ?? '' },
              url,
              titleFromUrl(url)
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '')
            )
        const c = d?.chapters[Math.floor(d.chapters.length / 2)]
        if (!c) continue
        const pages = feed
          ? (await feedChapter(get, feed.def, feed.origin, c.url)).pages
          : ((await plainChapter(get, c.url)).chapter?.pages ?? [])
        if (pages.length > 0) chapters++
        for (const p of new Set([pages[0], pages[Math.floor(pages.length / 2)], pages.at(-1)!])) {
          if (!p) continue
          const host = new URL(p).host
          const key = host + (seen.has(host) ? '#' + seen.size : '')
          seen.set(
            key,
            (pictureSite(p) ? '[Worker] ' : '') +
              (await look(p).catch((e) => String(e))) +
              ` (${pages.length} pages)`
          )
        }
      } catch (e) {
        seen.set('error ' + url, String(e))
      }
    }
    console.log(`\n${s.id}: ${chapters} chapters`)
    for (const [h, v] of seen) console.log(`  ${h.replace(/#\d+$/, '')}  ${v}`)
  } catch (e) {
    console.log(`\n${s.id}: ${String(e)}`)
  }
}
