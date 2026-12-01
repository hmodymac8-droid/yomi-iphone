/*
 * How many chapters a title has. Opening a title gives the real number (its list). Until then, the newest chapter's
 * number that a site's list pages show next to the title is used as a rough one.
 *
 * Saved as one number per address: the list's length, or the newest chapter's number as a negative one.
 */

/** Above this it is a date or an id, not a chapter. */
export const MOST_CHAPTERS = 5000

const LABEL =
  /^\s*(?:chapter|chap|ch|episode|ep|الفصل|فصل)\s*[.:#-]?\s*(\d{1,5})(?:\.\d+)?(?!\d)/i

/** The number in "Chapter 120", "Ch. 12.5" or "الفصل 7" (the start of a short text), else null. */
export function chapterLabel(text: string): number | null {
  const m = text.length <= 80 ? LABEL.exec(text) : null
  const n = m ? Number(m[1]) : 0
  return n >= 1 && n <= MOST_CHAPTERS ? n : null
}

/** What to keep after learning something new, or undefined when nothing changes. */
export function betterCount(
  old: number | undefined,
  n: number,
  rough: boolean
): number | undefined {
  const v = Math.floor(n)
  if (!(v >= 1) || v > MOST_CHAPTERS) return undefined
  // a real list is never replaced by a rough number
  if (rough && old !== undefined && old > 0) return undefined
  const next = rough ? -v : v
  return next === old ? undefined : next
}

/**
 * One number for a title on several sites: the most any of them has (negative when it is a rough one, 0 when none is
 * known). With three or more numbers, a rough one that is far above all the others (a site that counts differently, or a
 * misread page) is left out.
 */
export function titleCount(counts: readonly number[]): number {
  const all = counts.filter((n) => n !== 0).sort((a, b) => Math.abs(b) - Math.abs(a) || b - a)
  while (all.length > 2 && all[0] < 0 && Math.abs(all[0]) > Math.abs(all[1]) * 3) all.shift()
  return all[0] ?? 0
}
