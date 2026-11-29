/*
 * Noticing new chapters of a followed series on the web: the same rules as the Windows app's checks
 * (src/main/updates.ts), with what has been seen kept small enough for a browser. No storage or network here.
 */
import type { NewChapter } from '../preload/index.d'
import { chapterNum } from './chapters'
import { nameHash } from './contentFilter'

/** What a check found out last time. */
export interface Seen {
  /** short fingerprints of every chapter's name and address */
  known: string[]
  /** the highest chapter number seen (0: none) */
  top: number
}

type Ch = { title: string; url: string; alts?: string[] }

const print = (s: string): string => nameHash(s).toString(36)
/** A chapter is known by its name and by its address: a site that changes one of them doesn't make old ones new. */
function printsOf(c: Ch): string[] {
  const name = c.title.toLowerCase().replace(/\s+/g, ' ').trim()
  return [
    ...(name ? [print('n ' + name)] : []),
    ...[c.url, ...(c.alts ?? [])].map((u) => print('u ' + u))
  ]
}

export function topOf(chapters: Ch[]): number {
  let top = 0
  for (const c of chapters) {
    const n = chapterNum(c)
    if (n !== null && n < 100_000 && n > top) top = n
  }
  return top
}

/** The first look at a series: everything in its list counts as seen. */
export function firstLook(chapters: Ch[]): Seen {
  return { known: [...new Set(chapters.flatMap(printsOf))], top: topOf(chapters) }
}

/**
 * Is this quick look (one page of the list) not the newest part of it? Some sites list the oldest chapters first; then
 * the whole list has to be read.
 */
export const notNewest = (seen: Seen, quick: Ch[]): boolean =>
  quick.length === 0 || (seen.top > 0 && topOf(quick) < seen.top)

/** Compares a list with what was seen. */
export function compare(
  seen: Seen,
  chapters: Ch[],
  now: number
): { seen: Seen; fresh: NewChapter[] } {
  const known = new Set(seen.known)
  const fresh = chapters.filter((c) => !printsOf(c).some((p) => known.has(p)))
  for (const c of chapters) for (const p of printsOf(c)) known.add(p)
  const next: Seen = { known: [...known], top: Math.max(seen.top, topOf(chapters)) }
  // A sudden flood means the site changed how it lists its chapters, not that 50 came out at once.
  const flood = fresh.length > 20 && fresh.length > chapters.length * 0.5
  return {
    seen: next,
    fresh: flood
      ? []
      : fresh.map((c) => ({
          title: c.title,
          url: c.url,
          ...(c.alts?.length ? { alts: c.alts } : {}),
          at: now
        }))
  }
}

/** The new chapters kept for a series, newest found first, each once (at most 60). */
export function keepNew(have: NewChapter[], fresh: NewChapter[]): NewChapter[] {
  const urls = new Set<string>()
  return [...fresh, ...have].filter((c) => !urls.has(c.url) && urls.add(c.url)).slice(0, 60)
}

/** Which series to check now: the ones waiting longest, not more often than `every`, at most `most` of them. */
export function dueNow<T extends { lastChecked: number; category?: string }>(
  follows: T[],
  now: number,
  every: number,
  most: number
): T[] {
  return follows
    .filter(
      (f) =>
        f.category !== 'finished' &&
        f.category !== 'dropped' &&
        // (a time in the future: this device's clock was wrong then)
        (f.lastChecked > now || now - f.lastChecked >= every)
    )
    .sort((a, b) => a.lastChecked - b.lastChecked)
    .slice(0, most)
}
