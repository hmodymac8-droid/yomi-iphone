import { app } from 'electron'
import { join } from 'path'
import { isUnreadable, readJson, writeAtomic, writeAtomicAsync } from './safefile'
import { betterCount } from '../core/chapterCounts'

/*
 * How many chapters each title has on each site, by address (chapter-counts.json; see core/chapterCounts.ts for what
 * the numbers mean). It is read when it is first needed. Kept apart from the catalog, so a new number doesn't save the
 * whole catalog again.
 */

let path = '' // (asked for once: a sort looks up hundreds of thousands of numbers)
const file = (): string => (path ||= join(app.getPath('userData'), 'chapter-counts.json'))
const SAVE_EVERY_MS = 45 * 1000
let data: Map<string, number> | null = null
let timer: NodeJS.Timeout | undefined
let version = 0

function load(): Map<string, number> {
  if (data && !isUnreadable(file())) return data
  const saved = readJson<Record<string, number>>(file(), data ? 1 : 8)
  // (numbers learnt while the file couldn't be read are kept)
  data = new Map([...Object.entries(saved ?? {}), ...(data ?? [])])
  return data
}

/** The number for an address: 0 = not known, negative = only a rough one. */
export function savedCount(url: string): number {
  return load().get(url) ?? 0
}

/** Changes when numbers do (at most every 45 seconds): lists sorted by chapters are then sorted again. */
export function countsVersion(): number {
  return version
}

export function rememberCounts(list: { url: string; chapters?: number }[], rough: boolean): void {
  const all = load()
  let changed = false
  for (const { url, chapters } of list) {
    const v = chapters ? betterCount(all.get(url), chapters, rough) : undefined
    if (v === undefined) continue
    all.set(url, v)
    changed = true
  }
  if (!changed) return
  timer ??= setTimeout(() => {
    timer = undefined
    version++
    void writeAtomicAsync(file(), text()).catch(() => undefined)
  }, SAVE_EVERY_MS)
}

/** A site was deleted: its numbers go with it. */
export function forgetCounts(urls: string[]): void {
  const all = load()
  for (const url of urls) all.delete(url)
  version++
  void writeAtomicAsync(file(), text()).catch(() => undefined)
}

const text = (): string => JSON.stringify(Object.fromEntries(load()))

/** Saves what is not saved yet (when Yomi closes). */
export function flushCounts(): void {
  if (!timer) return
  clearTimeout(timer)
  timer = undefined
  try {
    writeAtomic(file(), text())
  } catch {
    /* learnt again later */
  }
}
