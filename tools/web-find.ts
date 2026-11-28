/*
 * First step for adding sites to the web version: for every site the app knows (its Popular sites list, plus the
 * addresses given), can it be read with plain requests at all, where is its list of series, and which 8 series should
 * the strict test (tools/web-strict.ts) try?
 *
 *   npm run web:find -- <out.json> [extra site address ...]
 */
import { writeFileSync } from 'node:fs'
import { SITE_DIRECTORY } from '../src/renderer/src/siteDirectory.ts'
import { bestSeriesShape } from '../src/core/sitemapLogic.ts'
import { allowed, getText, isChallenge, sitemapSeries, sleep } from './webNet.ts'

export interface Candidate {
  id: string
  name: string
  lang: 'ar' | 'en'
  base: string
  note: string
  seriesRe?: string
  /** how many series its sitemap lists (0: no sitemap, only what its first page links to) */
  total: number
  urls: string[]
}

const [out, ...extra] = process.argv.slice(2)
const host = (u: string): string => new URL(u).hostname.replace(/^www\d*\./, '')
const list = [
  ...(process.env.ONLY_GIVEN ? [] : SITE_DIRECTORY),
  ...extra.map((x) => {
    const [url, lang] = x.split('|')
    return { name: host(url), url, lang: (lang === 'ar' ? 'ar' : 'en') as 'ar' | 'en' }
  })
].filter(
  (s, i, a) => a.findIndex((x) => host(x.url) === host(s.url)) === i && !/comix/i.test(s.url)
)

async function look(s: { name: string; url: string; lang: 'ar' | 'en' }): Promise<Candidate> {
  const c: Candidate = {
    id: host(s.url).replace(/\./g, '-'),
    name: s.name,
    lang: s.lang,
    base: new URL(s.url).origin + '/',
    note: '',
    total: 0,
    urls: []
  }
  try {
    const home = await getText(s.url)
    if (isChallenge(home.status, home.html)) return { ...c, note: 'human check' }
    if (home.status !== 200) return { ...c, note: 'home ' + home.status }
    c.base = new URL(home.finalUrl).origin + '/'
    const origin = c.base.slice(0, -1)
    const sm = await sitemapSeries(origin)
    let urls = sm?.rows.map((r) => r.loc) ?? []
    c.seriesRe = sm?.seriesRe
    c.total = urls.length
    if (urls.length < 20) {
      const links = [...home.html.matchAll(/href=["']([^"'#]+)/g)].flatMap((m) => {
        try {
          return [new URL(m[1].replace(/&amp;/g, '&'), c.base).href.split(/[?#]/)[0]]
        } catch {
          return []
        }
      })
      const uniq = [...new Set(links)].filter(
        (u) => !/genre|[/]tag|author|artist|categor|chapter|[/]page[/]/i.test(new URL(u).pathname)
      )
      const shape = bestSeriesShape(origin, uniq)
      if (shape) {
        c.seriesRe = shape.re
        urls = uniq.filter((u) => new RegExp(shape.re).test(u))
      }
      c.note = 'no sitemap'
      c.total = 0
    }
    if (!urls.length) return { ...c, note: 'no series found' }
    if (!(await allowed(urls[0]))) return { ...c, note: 'robots.txt says no' }
    const count = Number(process.env.COUNT ?? 8)
    const step = Math.max(1, Math.floor(urls.length / count))
    c.urls = urls.filter((_, i) => i % step === step >> 1).slice(0, count)
    return c
  } catch (e) {
    return { ...c, note: (e instanceof Error ? e.message : String(e)).slice(0, 60) }
  }
}

const found: Candidate[] = []
const queue = [...list]
await Promise.all(
  Array.from({ length: 10 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const c = await Promise.race([
        look(s),
        sleep(120000).then((): Candidate => ({
          id: host(s!.url).replace(/\./g, '-'),
          name: s!.name,
          lang: s!.lang,
          base: s!.url,
          note: 'too slow',
          total: 0,
          urls: []
        }))
      ])
      found.push(c)
      console.log(
        `${c.name.padEnd(22)} ${c.lang} ${String(c.total).padStart(6)} ${c.urls.length ? c.urls[0] : '-'} ${c.note}`
      )
    }
  })
)
writeFileSync(out, JSON.stringify(found, null, 1))
console.log(`${found.length} sites, ${found.filter((c) => c.urls.length).length} to test`)
process.exit(0)
