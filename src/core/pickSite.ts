import { titleCount } from './chapterCounts'

/*
 * Which site a title opens from when you haven't picked one or read it yet: of the sites that have (nearly) all its
 * chapters, the one that opens chapters fastest.
 */

export interface SiteChoice {
  url: string
  /** see core/chapterCounts.ts (0 = not known, negative = rough) */
  chapters: number
  /** how long a chapter takes to open there, when it has been timed */
  speedMs?: number
}

/** A site this close to the most chapters has "all" of them: a chapter that came out today shouldn't decide. */
const NEARLY = 0.95

/** Is another site's list enough longer to leave this one? (Yes when this one isn't counted: it is still being read.) */
export function shouldMove(current: number, other: number): boolean {
  return current <= 0 || (current < other * NEARLY && current < other - 2)
}

/** The list, best first (sites that are equal keep their places). */
export function rankSites<T extends SiteChoice>(list: readonly T[]): T[] {
  const most = Math.abs(titleCount(list.map((x) => x.chapters)))
  // 0 = nearly all the chapters, 1 = not known, 2 = fewer, 3 = a number that is far off
  const group = (x: T): number => {
    const n = Math.abs(x.chapters)
    if (n === 0) return 1
    if (n > most) return 3
    return n >= most * NEARLY || n >= most - 2 ? 0 : 2
  }
  return [...list].sort((a, b) => {
    const ga = group(a)
    const d = ga - group(b)
    if (d !== 0) return d
    // among sites that have fewer, more chapters matter more than speed
    if (ga === 2 && a.chapters !== b.chapters) return Math.abs(b.chapters) - Math.abs(a.chapters)
    const sa = a.speedMs ?? Infinity
    const sb = b.speedMs ?? Infinity
    if (sa !== sb) return sa < sb ? -1 : 1
    return Math.abs(b.chapters) - Math.abs(a.chapters)
  })
}
