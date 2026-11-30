// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Reads a page: slice by slice (a webtoon page can be ten screens tall), the slice at the reader's place first, telling
 * what it found after each one.
 */
import {
  groupLines,
  hasHangul,
  makeLine,
  soundEffects,
  worthTranslating,
  type Group,
  type TextLine
} from '../../../core/translation/bubbles'
import type { Bubble, ReadPage, Rect } from '../../../core/translation/types'
import { DETECT_SIDE } from './boxes'
import type { Models, Reading } from './models'
import { cutOut, resizeCubic, rows, shrink, type Picture, type Point } from './picture'
import { colourAround, readableOn, shapeAround } from './room'

const SLICE_SHAPE = 1.5 // a page taller than this many times its width is read slice by slice
const SLICE_OVERLAP = 0.25 // of a slice's height, so no bubble is cut in both slices
const MAX_ENLARGE = 2 // small pictures are enlarged up to this much first
const MIN_SCORE = 0.6 // a reading less sure than this is a drawing, not text
const KOREAN_BELOW = 0.85 // less sure than this: perhaps Korean, which the main model does not know
const LONG_WORD = 8 // letters: perhaps two words run together, when the line is lettered large
const SMALL_LINE = 26 // px: such a line is read again this small, where the spaces show better

export interface Slice {
  top: number
  bottom: number
  /** The rows whose text is taken from this slice: the middle of each overlap divides two slices. */
  first: number
  last: number
}

export function slicesOf(width: number, height: number): Slice[] {
  const tall = Math.trunc(width * SLICE_SHAPE)
  if (height <= tall * 1.3) return [{ top: 0, bottom: height, first: 0, last: height }]
  const step = Math.max(Math.trunc(tall * (1 - SLICE_OVERLAP)), 1)
  const tops: number[] = []
  for (let top = 0; top < height - tall; top += step) tops.push(top)
  tops.push(height - tall)
  return tops.map((top, i) => ({
    top,
    bottom: top + tall,
    first: i === 0 ? 0 : Math.trunc((top + tops[i - 1] + tall) / 2),
    last: i === tops.length - 1 ? height : Math.trunc((tops[i + 1] + top + tall) / 2)
  }))
}

export interface ReadOptions {
  /** Where the reader is, from the top (0) to the bottom (1) of the page. Asked again before each slice. */
  focus?: () => number
  cancelled?: () => boolean
  /** Bubbles found so far. Provisional: the page that is returned replaces all of them. */
  onPartial?: (page: ReadPage) => void
}

/** The next slice to read: where the reader is, then on down the page, then what is above. */
export function nextSlice(
  slices: Slice[],
  done: Set<number>,
  focus: number,
  height: number
): number {
  const at = Math.min(Math.max(focus, 0), 1) * height
  const here = slices.findIndex((s) => at < s.last)
  const from = here < 0 ? slices.length - 1 : here
  for (let i = from; i < slices.length; i++) if (!done.has(i)) return i
  for (let i = from - 1; i >= 0; i--) if (!done.has(i)) return i
  return -1
}

/** Null when it was cancelled. */
export async function readPage(
  picture: Picture,
  models: Models,
  options: ReadOptions = {}
): Promise<ReadPage | null> {
  const { width, height } = picture
  if (width < 16 || height < 16) return { width, height, bubbles: [] }
  const slices = slicesOf(width, height)
  const done = new Set<number>()
  const lines: TextLine[] = []
  const bubbles = new Map<string, Bubble>() // worked out once: later slices do not change them
  for (;;) {
    if (options.cancelled?.()) return null
    const next = nextSlice(slices, done, options.focus?.() ?? 0, height)
    if (next < 0) break
    const s = slices[next]
    for (const { text, corners } of await readSlice(rows(picture, s.top, s.bottom), models)) {
      const placed = corners.map(([x, y]): Point => [x, y + s.top])
      const middle = placed.reduce((sum, c) => sum + c[1], 0) / 4
      if (middle >= s.first && (middle < s.last || s.last === height))
        lines.push(makeLine(text, placed))
    }
    done.add(next)
    if (options.onPartial && done.size < slices.length) {
      const whole = groupLines(lines).filter((g) => isWhole(g, slices, done))
      options.onPartial(describe(picture, whole, bubbles))
    }
  }
  if (options.cancelled?.()) return null
  return describe(picture, groupLines(lines), bubbles)
}

/** Nothing that could belong to the bubble is still unread: not within two lines above or below it. */
export function isWhole(g: Group, slices: Slice[], done: Set<number>): boolean {
  const margin = 2 * g.size
  return slices.every(
    (s, i) => done.has(i) || g.y + g.h + margin <= s.first || g.y - margin >= s.last
  )
}

function describe(picture: Picture, groups: Group[], known: Map<string, Bubble>): ReadPage {
  const { width, height } = picture
  const worth = groups.filter((g) => worthTranslating(g.text))
  // (from all of them: what is not worth translating still says how large the page is lettered)
  const sounds = soundEffects(groups)
  const share = (a: { x: number; y: number; w: number; h: number }): Rect => [
    a.x / width,
    a.y / height,
    a.w / width,
    a.h / height
  ]
  return {
    width,
    height,
    bubbles: worth.map((g) => {
      const key = [g.text, g.x, g.y, g.w, g.h].join('|')
      const kind = sounds.has(g) ? 'sound' : 'speech'
      const before = known.get(key)
      if (before) return before.kind === kind ? before : { ...before, kind }
      const background = colourAround(picture, g)
      const bubble: Bubble = {
        kind,
        box: share(g),
        erase: g.lines.flatMap((l) => l.parts.map(share)),
        shape: shapeAround(picture, g, background).map(([y, left, right]) => [
          y / height,
          left / width,
          right / width
        ]),
        size: g.size / width,
        background,
        colour: readableOn(background),
        text: g.text
      }
      known.set(key, bubble)
      return bubble
    })
  }
}

async function readSlice(
  slice: Picture,
  models: Models
): Promise<{ text: string; corners: Point[] }[]> {
  let part = slice
  let scale = Math.min(MAX_ENLARGE, DETECT_SIDE / Math.max(part.width, part.height))
  if (scale > 1.05)
    part = resizeCubic(part, Math.round(part.width * scale), Math.round(part.height * scale))
  else scale = 1
  const found = await models.find(part)
  if (found.length === 0) return []
  const cut = found.map((corners) => cutOut(part, corners))
  const readings = await models.read(cut, false)
  await readKorean(cut, readings, models)
  await findSpaces(cut, readings, models)
  return found.flatMap((corners, i) => {
    const text = readings[i].text.trim()
    if (readings[i].score < MIN_SCORE || !text) return []
    return [{ text, corners: corners.map(([x, y]): Point => [x / scale, y / scale]) }]
  })
}

async function readKorean(cut: Picture[], readings: Reading[], models: Models): Promise<void> {
  const unsure = readings.flatMap((r, i) => (r.score < KOREAN_BELOW || !r.text.trim() ? [i] : []))
  if (unsure.length === 0) return
  const again = await models.read(
    unsure.map((i) => cut[i]),
    true
  )
  unsure.forEach((i, at) => {
    const r = again[at]
    if (hasHangul(r.text) && r.score > Math.max(readings[i].score, MIN_SCORE) - 0.05)
      readings[i] = r
  })
}

/**
 * Large lettering sometimes loses a space ("THISUNDER"): such a line is read again smaller, and only its spaces are
 * taken, when the letters are the same.
 */
async function findSpaces(cut: Picture[], readings: Reading[], models: Models): Promise<void> {
  const doubtful = readings.flatMap((r, i) => {
    const large = cut[i].height > SMALL_LINE * 1.15 && cut[i].width > cut[i].height
    // eslint-disable-next-line no-control-regex -- (plain ASCII words only)
    const long = r.text.split(/\s+/).some((w) => w.length >= LONG_WORD && /^[\x00-\x7f]+$/.test(w))
    return large && long ? [i] : []
  })
  if (doubtful.length === 0) return
  const again = await models.read(
    doubtful.map((i) =>
      shrink(
        cut[i],
        Math.max(1, Math.round((cut[i].width * SMALL_LINE) / cut[i].height)),
        SMALL_LINE
      )
    ),
    false
  )
  const spaces = (s: string): number => s.split(' ').length
  const bare = (s: string): string => s.replaceAll(' ', '')
  doubtful.forEach((i, at) => {
    const before = readings[i].text
    const now = again[at].text
    if (spaces(now) > spaces(before) && bare(now) === bare(before))
      readings[i] = { text: now, score: readings[i].score }
  })
}
