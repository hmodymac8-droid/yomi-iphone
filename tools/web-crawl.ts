/*
 * Collects a site's titles for the web version: every series it lists (its sitemap, its numbered list pages or its data
 * feed), then each series' own page for its real name, cover, type and genres, and whether its whole chapter list
 * can be read: one that can't is left out, so every title on the website opens. (Names guessed from addresses, missing
 * covers and titles that don't open are what this avoids.)
 *
 *   npm run web:crawl -- <data folder> <site id> [site id ...]
 *
 * One file per site, <data folder>/<id>.json. Run again to go on where it stopped. At most a few requests a second per
 * site, or as slowly as its robots.txt asks (Crawl-delay); only what robots.txt allows; it stops when a site refuses.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as cheerio from 'cheerio'
import {
  canonGenres,
  parseMeta,
  parseSeriesList,
  parseSeriesMeta
} from '../src/core/staticParse.ts'
import { feedChapter, feedList, feedSeries } from '../src/core/feed.ts'
import { plainChapter } from '../src/core/chapter.ts'
import { wholeSeries } from '../src/core/wholeSeries.ts'
import { titleFromUrl } from '../src/core/chapters.ts'
import type { GetPage } from '../src/core/series.ts'
import { CHAPTER, WEB_SITES, type SiteFile, type SiteTitle, type WebSite } from './webCatalog.ts'
import { allowed, crawlDelay, getText, isChallenge, sitemapSeries, sleep } from './webNet.ts'

const [dir, ...ids] = process.argv.slice(2)
if (!dir || ids.length === 0) {
  console.error('npm run web:crawl -- <data folder> <site id> [site id ...]')
  process.exit(1)
}
mkdirSync(dir, { recursive: true })

class Refused extends Error {}

// a site that asks for a pause between requests gets it, whoever here is asking
const delays = new Map<string, Promise<number>>()
const turns = new Map<string, Promise<void>>()
async function waitTurn(url: string): Promise<void> {
  const origin = new URL(url).origin
  if (!delays.has(origin)) delays.set(origin, crawlDelay(origin))
  const ms = await delays.get(origin)!
  if (!ms) return
  const turn = (turns.get(origin) ?? sleep(ms)).then(() => undefined)
  turns.set(
    origin,
    turn.then(() => sleep(ms))
  )
  await turn
}

/** WeebCentral's own list: 32 titles at a time with cover, type and tags (so their pages needn't be read). */
function weebCentralTitles(html: string, pageUrl: string): SiteTitle[] {
  const $ = cheerio.load(html)
  const found = new Map<string, SiteTitle>()
  $('section').each((_, sec) => {
    const href = $(sec).find('a[href*="/series/"]').first().attr('href')
    if (!href) return
    const url = new URL(href, pageUrl).href
    const t = found.get(url) ?? { url, title: '', cover: '', done: true }
    const img = $(sec).find('picture').first()
    if (img.length && !t.cover) {
      t.title = (img.find('img').attr('alt') ?? '').replace(/\s+cover$/i, '').trim()
      t.cover = img.find('source').first().attr('srcset') ?? img.find('img').attr('src') ?? ''
    }
    $(sec)
      .find('strong')
      .each((_, st) => {
        const label = $(st)
          .text()
          .replace(/[:\s]+$/, '')
          .toLowerCase()
        const values = $(st)
          .parent()
          .find('span')
          .toArray()
          .map((x) => $(x).text().replace(/,\s*$/, '').trim())
          .filter(Boolean)
        const kind = /^(manga|manhwa|manhua)$/i.exec(values[0] ?? '')?.[1].toLowerCase()
        if (label === 'type' && kind) t.kind = kind as SiteTitle['kind']
        if (label === 'tag(s)') t.genres = canonGenres(values)
      })
    found.set(url, t)
  })
  return [...found.values()].filter((t) => t.title)
}
/** A page, waiting when the site says it is asked too often. */
async function ask(
  url: string,
  method: 'GET' | 'POST' = 'GET'
): Promise<{ status: number; html: string; finalUrl: string }> {
  for (let i = 0; ; i++) {
    let r: Awaited<ReturnType<typeof getText>> | null = null
    await waitTurn(url)
    try {
      r = await getText(url, method)
    } catch (e) {
      if (i >= 3) throw e
    }
    if (r && isChallenge(r.status, r.html)) throw new Refused('a human check')
    if (r && r.status !== 429 && r.status < 500) return r
    if (i >= 4) {
      if (r && r.status >= 500) return r
      throw new Refused('too many requests')
    }
    await sleep(r?.status === 429 ? 30000 : 3000 * (i + 1))
  }
}

async function crawl(site: WebSite): Promise<void> {
  const file = join(dir, site.id + '.json')
  const data: SiteFile = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as SiteFile)
    : { id: site.id, listed: false, series: [] }
  const save = (): void => {
    writeFileSync(file + '.part', JSON.stringify(data))
    renameSync(file + '.part', file)
  }
  const say = (m: string): void => console.log(`${site.id}: ${m}`)
  const byUrl = new Map(data.series.map((s) => [s.url, s]))
  const add = (s: SiteTitle): void => {
    if (byUrl.has(s.url)) return
    byUrl.set(s.url, s)
    data.series.push(s)
  }

  if (!data.listed) {
    const origin = new URL(site.base).origin
    if (site.feed) {
      for (let page = 1; ; page++) {
        const l = await feedList(ask, site.feed, origin, page)
        for (const it of l.items)
          if (!it.novel)
            add({
              url: it.url,
              title: it.title,
              cover: it.cover,
              kind: it.type,
              genres: it.genres,
              // (one with no cover is looked at below)
              done: it.cover ? true : undefined
            })
        if (!l.hasNext) break
        await sleep(1500)
      }
    } else if (site.id === 'weebcentral-com') {
      for (let offset = 0; ; offset += 32) {
        const url = `${origin}/search/data?limit=32&offset=${offset}&sort=Alphabet&order=Ascending&official=Any&anime=Any&adult=Any&display_mode=Full%20Display`
        if (!(await allowed(url))) throw new Error('robots.txt says no: ' + url)
        const r = await ask(url)
        const found = r.status === 200 ? weebCentralTitles(r.html, url) : []
        if (r.status !== 200) throw new Error('list: HTTP ' + r.status)
        if (found.length === 0) break
        found.forEach(add)
        if (offset % 640 === 0) say(`${data.series.length} titles`)
      }
    } else if (site.list && site.seriesRe) {
      for (let page = 1, misses = 0; page <= (site.listPages ?? 500) && misses < 2; page++) {
        const url = site.list.replace('{n}', String(page))
        if (!(await allowed(url))) throw new Error('robots.txt says no: ' + url)
        const r = await ask(url)
        const before = data.series.length
        if (r.status === 200)
          for (const s of parseSeriesList(r.html, url, site.seriesRe))
            add({ url: s.url, title: s.title, cover: s.cover })
        misses = data.series.length === before ? misses + 1 : 0
        if (page % 25 === 0) say(`list page ${page}, ${data.series.length} titles`)
        await sleep(500)
      }
    } else {
      const sm = await sitemapSeries(origin)
      const re = site.seriesRe ? new RegExp(site.seriesRe) : null
      for (const row of sm?.rows ?? [])
        if (!re || re.test(row.loc)) add({ url: row.loc, title: '', cover: row.image ?? '' })
    }
    if (data.series.length === 0) throw new Error('no titles found')
    data.listed = true
    save()
    say(`${data.series.length} titles listed`)
  }

  // each series' own page (a list with everything in it, like a feed, is already done)
  const todo = data.series.filter((s) => !s.done && !s.gone)
  let n = 0
  let stop: Error | null = null
  const worker = async (): Promise<void> => {
    for (let s = todo.shift(); s && !stop; s = todo.shift()) {
      const t = Date.now()
      try {
        if (!(await allowed(s.url))) s.gone = true
        else if (site.feed) {
          const origin = new URL(site.base).origin
          const d = await feedSeries(ask, site.feed, origin, s.url)
          s.chapters = d.chapters.length
          const oldest = d.chapters.at(-1)
          if (!s.cover && oldest)
            s.cover = (await feedChapter(ask, site.feed, origin, oldest.url)).pages[0] ?? ''
          s.done = true
        } else {
          const r = await ask(s.url)
          if (r.status === 404 || r.status === 410) s.gone = true
          else if (r.status === 200) {
            const m = parseSeriesMeta(r.html, s.url)
            const meta = parseMeta(r.html, s.url)
            s.title = m.title || s.title
            s.cover = m.cover || s.cover
            s.kind = meta.type
            s.genres = canonGenres(meta.genres ?? [])
            // (the page is already here; anything else the list needs is asked for, with a pause)
            const get: GetPage = async (u, method) => {
              if (u === s.url && method !== 'POST') return r
              await sleep(300)
              return ask(u, method)
            }
            const slug = titleFromUrl(s.url)
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '')
            const d = await wholeSeries(get, { chapterRe: site.chapterRe ?? CHAPTER }, s.url, slug)
            s.chapters = d?.chapters.length ?? 0
            // the site has no cover for it: its first page stands in
            const oldest = d?.chapters.at(-1)
            if (!s.cover && oldest)
              s.cover = (await plainChapter(get, oldest.url)).chapter?.pages[0] ?? ''
            s.done = true
          }
        }
      } catch (e) {
        if (e instanceof Refused) stop = e
      }
      if (++n % 200 === 0) {
        save()
        say(`${n} read, ${todo.length} to go`)
      }
      await sleep(Math.max(0, 1000 - (Date.now() - t)))
    }
  }
  await Promise.all(Array.from({ length: site.slow ? 1 : 3 }, worker))
  save()
  const ok = data.series.filter((s) => s.done)
  say(
    `${stop ? 'STOPPED (' + (stop as Error).message + ')' : 'finished'}: ${ok.length} read of ${data.series.length}, ` +
      `${data.series.filter((s) => s.gone).length} gone, ${ok.filter((s) => !s.cover).length} without a cover, ` +
      `${ok.filter((s) => !s.title).length} without a name, ` +
      `${ok.filter((s) => s.chapters === 0).length} whose chapters can't be read (left out)`
  )
}

await Promise.all(
  ids.map((id) => {
    const site = WEB_SITES.find((s) => s.id === id)
    if (!site) return Promise.resolve(console.error('not in WEB_SITES: ' + id))
    return crawl(site).catch((e) => console.error(`${id}: ${e instanceof Error ? e.message : e}`))
  })
)
