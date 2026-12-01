import { app } from 'electron'
import { join } from 'path'
import type { SearchHit, SearchResult } from '../preload/index.d'
import { listSources } from './catalog'
import { readJson, writeAtomicAsync } from './safefile'
import { getSettings } from './settings'
import { parseSort, sortText } from '../core/sortOrder'

/*
 * What Discover showed last (home-cache.json): its first page of titles, the suggestions and the top lists. Shown as
 * soon as Yomi opens, while today's are put together. Another version of Yomi starts without it (what it leaves out of
 * the lists may have changed), and titles whose sites are gone or hidden are dropped.
 */

type Because = { title: string; hits: SearchHit[] }[]
type Top = { hit: SearchHit; score: string; rank: number }[]
interface Home {
  version: string
  grid?: { key: string; result: SearchResult }
  because?: Because
  top?: Record<string, Top>
}

const file = (): string => join(app.getPath('userData'), 'home-cache.json')
let home: Home | null = null
let timer: NodeJS.Timeout | undefined

function load(): Home {
  if (home) return home
  const saved = readJson<Home>(file(), 1)
  home = saved?.version === app.getVersion() ? saved : { version: app.getVersion() }
  return home
}

function saveSoon(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    void writeAtomicAsync(file(), JSON.stringify(load())).catch(() => undefined)
  }, 2000)
}

/** Only the sites you have and see now; null when none of the title's sites is left. */
function still(): (h: SearchHit) => SearchHit | null {
  const here = new Set(
    listSources()
      .filter((s) => !s.hidden)
      .map((s) => s.id)
  )
  return (h) => {
    const entries = h.entries.filter((e) => here.has(e.sourceId))
    return entries.length === h.entries.length ? h : entries.length > 0 ? { ...h, entries } : null
  }
}

const gridKey = (sourceIds: string[], sort: string): string =>
  sourceIds.join(',') + '|' + sortText(parseSort(sort))

/** The first page, as it was shown last with the same sites and order. */
export function savedGrid(sourceIds: string[], sort: string): SearchResult | null {
  const g = load().grid
  if (!g || g.key !== gridKey(sourceIds, sort)) return null
  const keep = still()
  const hits = g.result.hits.map(keep).filter((h): h is SearchHit => !!h)
  return hits.length > 0 ? { ...g.result, hits } : null
}

export function keepGrid(sourceIds: string[], sort: string, result: SearchResult): void {
  if (result.hits.length === 0) return
  load().grid = { key: gridKey(sourceIds, sort), result }
  saveSoon()
}

export function savedBecause(): Because {
  if (getSettings().recommendations === false) return []
  const keep = still()
  return (load().because ?? [])
    .map((r) => ({ ...r, hits: r.hits.map(keep).filter((h): h is SearchHit => !!h) }))
    .filter((r) => r.hits.length > 0)
}

export function keepBecause(rows: Because): Because {
  load().because = rows
  saveSoon()
  return rows
}

export function savedTop(kind: string): Top {
  if (getSettings().myanimelist === false) return []
  const keep = still()
  return (load().top?.[kind] ?? []).flatMap((r) => {
    const hit = keep(r.hit)
    return hit ? [{ ...r, hit }] : []
  })
}

export function keepTop(kind: string, rows: Top): Top {
  ;(load().top ??= {})[kind] = rows
  saveSoon()
  return rows
}
