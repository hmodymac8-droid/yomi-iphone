// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Which page to translate next. Plain functions only (no Electron, no React), so the tests can import this file.
 */

export interface AheadPage {
  /** Anything that names the page, the same for the same picture (its mr-img:// address). */
  key: string
  /** How long this reader is expected to take on it, in seconds. */
  readSeconds: number
  /** Already translated, or failed for good: nothing left to do. */
  settled: boolean
}

export interface QueueInput {
  /** The pages of this chapter, in reading order. */
  pages: AheadPage[]
  /** Which of them are on screen now (several in a spread, or between two pages of a webtoon). */
  visible: number[]
  /** The first pages of the next chapter, when Yomi already knows them. */
  nextChapter: AheadPage[]
  /** What one page has really taken lately, in seconds. */
  translateSeconds: number
  /** A webtoon strip can be very long, so one of them ahead may be plenty. */
  longStrips: boolean
}

export const MIN_AHEAD_SECONDS = 30
export const MAX_AHEAD_SECONDS = 120
export const MAX_AHEAD_PAGES = 8

/** How many seconds of reading should always be ready. */
export function aheadSeconds(translateSeconds: number): number {
  return Math.min(MAX_AHEAD_SECONDS, Math.max(MIN_AHEAD_SECONDS, translateSeconds * 4))
}

/**
 * The pages still to translate, the most urgent first: what is on screen, then what comes next (on into the next
 * chapter), then the page before. An empty list means there is nothing to do and the reading process can rest.
 */
export function planQueue(q: QueueInput): string[] {
  const out: string[] = []
  const add = (p: AheadPage | undefined): void => {
    if (p && !p.settled && !out.includes(p.key)) out.push(p.key)
  }
  const shown = [...new Set(q.visible)]
    .filter((i) => i >= 0 && i < q.pages.length)
    .sort((a, b) => a - b)
  if (shown.length === 0) return out
  for (const i of shown) add(q.pages[i])

  const target = aheadSeconds(q.translateSeconds)
  const least = q.longStrips ? 1 : 3
  let seconds = 0
  let count = 0
  for (const p of [...q.pages.slice(shown[shown.length - 1] + 1), ...q.nextChapter]) {
    if (count >= MAX_AHEAD_PAGES || (count >= least && seconds >= target)) break
    add(p) // (pages already done count too: they are part of what is ready)
    seconds += Math.max(0, p.readSeconds)
    count++
  }
  add(q.pages[shown[0] - 1])
  return out
}

/** Seconds of reading that are ready right after the pages on screen: a low number means "hurry up". */
export function readySeconds(q: QueueInput): number {
  const last = Math.max(-1, ...q.visible)
  let seconds = 0
  for (const p of [...q.pages.slice(last + 1), ...q.nextChapter]) {
    if (!p.settled) break
    seconds += Math.max(0, p.readSeconds)
  }
  return seconds
}

/**
 * The reader's pace, from how long the last few pages took: the middle value, so a pause or a page skipped past
 * does not count. Under a second is skipping; over two minutes is a break.
 */
export function readingPace(times: number[], fallback = 10): number {
  const real = times.filter((t) => t >= 1 && t <= 120).slice(-5)
  if (real.length < 2) return fallback
  real.sort((a, b) => a - b)
  return real[Math.floor((real.length - 1) / 2)]
}
