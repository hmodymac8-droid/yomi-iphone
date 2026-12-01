import { app } from 'electron'
import { join } from 'path'
import type { SearchHit } from '../preload/index.d'
import { findTitle } from './catalog'
import { fetchHtml, fetchJson } from './http'
import { readJson, writeAtomic } from './safefile'
import { getSettings } from './settings'
import {
  TOP_URL,
  malNorm,
  parseMangaPage,
  parseTopPage,
  pickMatch,
  type MalInfo,
  type MalTopKind
} from './malLogic'

/*
 * MyAnimeList: a series' score and rank on its page, and MyAnimeList's top lists on Discover (only the titles that are
 * on your own sites, so every card opens). Read from MyAnimeList's public pages, no account. Yomi sends it the title
 * of the series you open; nothing else. Answers are kept (mal-cache.json): a week for a series, a day for a top list.
 * Off in Settings means nothing is asked.
 */

const WEEK = 7 * 24 * 60 * 60 * 1000
const DAY = 24 * 60 * 60 * 1000
const TOP_PAGES = 4

interface TopRow {
  at: number
  items: { title: string; score: string; rank: number }[]
}
interface Cache {
  info: Record<string, { at: number; info: MalInfo | null }>
  top: Record<string, TopRow>
}

const file = (): string => join(app.getPath('userData'), 'mal-cache.json')
let cache: Cache | null = null
let saveTimer: NodeJS.Timeout | undefined

function load(): Cache {
  cache ??= readJson<Cache>(file(), 2) ?? { info: {}, top: {} }
  cache.info ??= {}
  cache.top ??= {}
  return cache
}
function saveSoon(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      writeAtomic(file(), JSON.stringify(load()))
    } catch {
      /* asked again next time */
    }
  }, 1500)
}

export const malOn = (): boolean => getSettings().myanimelist !== false

// One question to MyAnimeList at a time, a second apart: it is a busy site and asks clients to go easy.
let queue: Promise<unknown> = Promise.resolve()
function polite<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job)
  queue = run.then(
    () => new Promise((r) => setTimeout(r, 1000)),
    () => new Promise((r) => setTimeout(r, 1000))
  )
  return run
}

/** Same request already on its way: share its answer. */
const inFlight = new Map<string, Promise<MalInfo | null>>()

/** MyAnimeList's score, rank and members for a series, or null when it can't be sure which entry it is. */
export async function malInfo(title: string): Promise<MalInfo | null> {
  if (!malOn()) return null
  const key = malNorm(title)
  if (!key) return null
  const c = load().info[key]
  // a title MyAnimeList didn't know is asked again after a day, a found one after a week
  if (c && Date.now() - c.at < (c.info ? WEEK : DAY)) return c.info
  const running = inFlight.get(key)
  if (running) return running
  const job = (async (): Promise<MalInfo | null> => {
    const q = encodeURIComponent(title.slice(0, 100))
    const found = await polite(() =>
      fetchJson<unknown>(
        `https://myanimelist.net/search/prefix.json?type=manga&keyword=${q}&v=1`,
        15000
      )
    )
    if (found.status !== 200) throw new Error('MyAnimeList answered ' + found.status)
    const hit = pickMatch(found.data, [title])
    let info: MalInfo | null = null
    if (hit) {
      info = { id: hit.id, url: hit.url, score: hit.score }
      try {
        const page = await polite(() => fetchHtml(`https://myanimelist.net/manga/${hit.id}`, 15000))
        if (page.status === 200) {
          const more = parseMangaPage(page.html)
          info = { ...info, ...more, score: more.score || hit.score }
        }
      } catch {
        /* the score from the search is enough */
      }
    }
    load().info[key] = { at: Date.now(), info }
    saveSoon()
    return info
  })()
  inFlight.set(key, job)
  try {
    return await job
  } finally {
    inFlight.delete(key)
  }
}

/** Reads a top list from MyAnimeList: its first 200 (4 pages of 50); only some of them are on your sites. */
const readingTop = new Map<MalTopKind, Promise<TopRow>>()
function readTop(kind: MalTopKind): Promise<TopRow> {
  let p = readingTop.get(kind)
  if (!p) {
    p = (async () => {
      const items: TopRow['items'] = []
      for (let from = 0; from < TOP_PAGES * 50; from += 50) {
        const url = TOP_URL[kind] + (from ? '&limit=' + from : '')
        const page = await polite(() => fetchHtml(url, 20000)).catch(() => null)
        const got = page?.status === 200 ? parseTopPage(page.html) : []
        if (got.length === 0) {
          if (from === 0) throw new Error('MyAnimeList top list did not answer')
          break // the rest of the list another day
        }
        items.push(...got.map((i) => ({ title: i.title, score: i.score, rank: i.rank })))
      }
      const row = { at: Date.now(), items }
      load().top[kind + ':200'] = row
      saveSoon()
      return row
    })().finally(() => readingTop.delete(kind))
    readingTop.set(kind, p)
  }
  return p
}

/** A MyAnimeList top list, kept to the titles on your sites (best first), with their score and rank. */
export async function malTop(
  kind: MalTopKind
): Promise<{ hit: SearchHit; score: string; rank: number }[]> {
  if (!malOn() || !TOP_URL[kind]) return []
  let row = load().top[kind + ':200']
  if (!row) row = await readTop(kind)
  // an older list is used as it is, and the new one next time (reading it takes several seconds)
  else if (Date.now() - row.at > DAY) readTop(kind).catch(() => undefined)
  const out: { hit: SearchHit; score: string; rank: number }[] = []
  const seen = new Set<string>()
  for (const i of row.items) {
    const hit = await findTitle(i.title)
    if (!hit || seen.has(hit.key)) continue
    seen.add(hit.key)
    out.push({ hit, score: i.score, rank: i.rank })
  }
  return out
}
