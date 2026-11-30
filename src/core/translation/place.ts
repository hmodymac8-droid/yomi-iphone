// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Where a translation goes on the page as it is shown: borders cut, bars beside the picture, boxes for what does not
 * fit in its bubble. Plain functions only. Pixels are those of the shown picture, from its top-left corner.
 */
import type { Bubble, Rect, ShapeRow } from './types'

/** What is cut off each side, as a share of the whole picture (Yomi's Insets). */
export interface Crop {
  t: number
  r: number
  b: number
  l: number
}

export const NO_CROP: Crop = { t: 0, r: 0, b: 0, l: 0 }

/** Lines are this many times the size of their letters, when they are laid out and when they are drawn. */
export const LINE_HEIGHT = 1.35

const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n))

/** Where the picture itself is inside its element: stretched over all of it, or whole with bars (object-fit: contain). */
export function pictureIn(w: number, h: number, ratio: number, contain: boolean): Rect {
  if (!contain || !(w > 0 && h > 0 && ratio > 0)) return [0, 0, w, h]
  const pw = Math.min(w, h * ratio)
  const ph = pw / ratio
  return [(w - pw) / 2, (h - ph) / 2, pw, ph]
}

const shownX = (x: number, crop: Crop, w: number): number =>
  ((x - crop.l) / (1 - crop.l - crop.r)) * w
const shownY = (y: number, crop: Crop, h: number): number =>
  ((y - crop.t) / (1 - crop.t - crop.b)) * h

/** A rectangle of the whole picture on the shown one. It can stick out, or be outside, where the borders are cut. */
export function shownRect([x, y, rw, rh]: Rect, crop: Crop, w: number, h: number): Rect {
  const left = shownX(x, crop, w)
  const top = shownY(y, crop, h)
  return [left, top, shownX(x + rw, crop, w) - left, shownY(y + rh, crop, h) - top]
}

export function isOutside([x, y, rw, rh]: Rect, w: number, h: number): boolean {
  return x >= w || y >= h || x + rw <= 0 || y + rh <= 0
}

/** The part of a bubble's shape that is shown. */
export function shownShape(shape: ShapeRow[], crop: Crop, w: number, h: number): ShapeRow[] {
  return shape
    .map(([y, left, right]): ShapeRow => [
      shownY(y, crop, h),
      clamp(shownX(left, crop, w), 0, w),
      clamp(shownX(right, crop, w), 0, w)
    ])
    .filter(([y]) => y >= 0 && y <= h)
}

// ---- what is painted over ---------------------------------------------------------

/** All in sizes of the bubble's letters. */
const MORE_BESIDE = 0.75 // (two dots and the space before them take up to 0.7)
const MORE_ABOVE = 0.1
const DENT_HEIGHT = 0.5
const DENT_FROM_TEXT = 0.3
/** Pixels kept from the edge of the shape: the outline fades into the bubble there. */
const FROM_EDGE = 2

/**
 * How far out a row lets the paint go. A dot of "..." that was not read stops its row just like the outline does, so
 * the row has a low dent right beside the text. It does not count when the rows above and below it are open as far as
 * `want`: so is the bubble between them. Distances grow outwards, on either side.
 */
function openTo(
  ys: number[],
  edges: number[],
  row: number,
  text: number,
  want: number,
  size: number
): number {
  const edge = edges[row]
  if (edge >= want || Math.abs(edge - text) > DENT_FROM_TEXT * size) return edge
  let above = row
  let below = row
  while (above >= 0 && edges[above] < want) above--
  while (below < edges.length && edges[below] < want) below++
  const closed = above < 0 || below >= edges.length || ys[below] - ys[above] > DENT_HEIGHT * size
  return closed ? edge : Math.min(edges[above], edges[below])
}

/**
 * The reader looks for the bubble's edge up to 0.4 of the text's width and one size away from it (shapeAround() in
 * room.ts). When every row goes that far on one side, or to the side of the page, it found no edge there: the text is
 * on a picture, with a colour that only changes slowly.
 */
function hasNoEdge({ box, shape, size }: Bubble, width: number): boolean {
  const search = 0.4 * box[2] + size
  const near = 2 / width
  const left = Math.max(0, box[0] - search) + near
  const right = Math.min(1, box[0] + box[2] + search) - near
  return shape.every((row) => row[1] <= left) || shape.every((row) => row[2] >= right)
}

/**
 * What else to paint over, besides `erase`, for the ends of lines that were not read (the dots of "..."). It stays
 * inside the bubble's shape, and off the texts in `keep`: the original of those is still shown. Nothing for text drawn
 * on a picture, where there is no bubble to stay in. All are shares of the whole page, which is `width` by `height`
 * pixels, so it is the same however the page is shown.
 */
export function eraseMore(bubble: Bubble, keep: Rect[], width: number, height: number): Rect[] {
  const { kind, erase, shape, size: share } = bubble
  if (kind === 'sound' || shape.length < 2 || hasNoEdge(bubble, width)) return []
  const size = share * width
  const ys = shape.map(([y]) => y * height)
  const rights = shape.map(([, , right]) => right * width)
  // (mirrored, so that they grow outwards too)
  const lefts = shape.map(([, left]) => -left * width)
  const step = (ys[ys.length - 1] - ys[0]) / (ys.length - 1)
  const pixels = ([x, y, w, h]: Rect): [
    left: number,
    top: number,
    right: number,
    bottom: number
  ] => [x * width, y * height, (x + w) * width, (y + h) * height]

  return erase.flatMap((rect): Rect[] => {
    const [l, t, r, b] = pixels(rect)
    let left = l - MORE_BESIDE * size
    let right = r + MORE_BESIDE * size
    let top = Math.max(t - MORE_ABOVE * size, ys[0])
    let bottom = Math.min(b + MORE_ABOVE * size, ys[ys.length - 1])
    const [wantLeft, wantRight] = [-left, right]
    // (each row stands for the ones around it)
    ys.forEach((y, row) => {
      if (y <= top - step || y >= bottom + step) return
      right = Math.min(right, openTo(ys, rights, row, r, wantRight, size) - FROM_EDGE)
      left = Math.max(left, FROM_EDGE - openTo(ys, lefts, row, -l, wantLeft, size))
    })
    for (const other of keep) {
      const [kl, kt, kr, kb] = pixels(other)
      if (kl - 1 >= right || kr + 1 <= left || kt - 1 >= bottom || kb + 1 <= top) continue
      if (kt - 1 >= b) bottom = kt - 1
      else if (kb + 1 <= t) top = kb + 1
      else if (kl - 1 >= r) right = kl - 1
      else if (kr + 1 <= l) left = kr + 1
      else return []
    }
    if (left >= right || top >= bottom) return []
    if (left >= l && right <= r && top >= t && bottom <= b) return []
    return [[left / width, top / height, (right - left) / width, (bottom - top) / height]]
  })
}

/** The size the translation starts at: a little larger than the original, as Arabic letters look smaller. */
export function startSize(size: number, crop: Crop, w: number): number {
  return Math.max(12, (size * w * 1.2) / (1 - crop.l - crop.r))
}

/** How far down the whole picture a place on the shown one is (0 to 1). */
export function wholeFocus(shown: number, crop: Crop): number {
  return clamp(crop.t + clamp(shown, 0, 1) * (1 - crop.t - crop.b), 0, 1)
}

/** The lines `text` makes in this width. A word wider than that has a line of its own. */
export function wrap(text: string, measure: (s: string) => number, width: number): string[] {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.length - 1
    const longer = last < 0 ? word : lines[last] + ' ' + word
    if (last >= 0 && measure(longer) <= width) lines[last] = longer
    else lines.push(word)
  }
  return lines
}

export interface Box {
  rect: Rect
  size: number
  lines: string[]
}

/**
 * A box over `box` for a text that has no bubble, or does not fit in it. The letters become smaller first, then the
 * box grows as much as the text needs: it always covers `box` and never leaves the page.
 */
export function growBox(
  text: string,
  measureAt: (s: string, size: number) => number,
  box: Rect,
  w: number,
  h: number,
  start: number,
  smallest = 9
): Box {
  const x = clamp(box[0], 0, w)
  const y = clamp(box[1], 0, h)
  const bw = clamp(box[0] + box[2], 0, w) - x
  const bh = clamp(box[1] + box[3], 0, h) - y

  const fit = (size: number, width: number): Box => {
    const pad = size * 0.3
    const measure = (s: string): number => measureAt(s, size)
    const lines = wrap(text, measure, width - 2 * pad)
    const widest = Math.max(0, ...lines.map(measure))
    const rw = Math.max(bw, widest + 2 * pad)
    const rh = Math.max(bh, lines.length * size * LINE_HEIGHT + 2 * pad)
    const left = clamp(x + bw / 2 - rw / 2, 0, Math.max(0, w - rw))
    const top = clamp(y + bh / 2 - rh / 2, 0, Math.max(0, h - rh))
    return { rect: [left, top, rw, rh], size, lines }
  }
  const within = (b: Box, mw: number, mh: number): boolean =>
    b.rect[2] <= Math.min(mw, w) && b.rect[3] <= Math.min(mh, h)

  const first = Math.max(smallest, Math.floor(start))
  const readable = Math.max(smallest, Math.min(first, 12))
  for (let size = first; size >= readable; size--) {
    for (const grow of [1, 1.25, 1.5]) {
      const b = fit(size, bw * grow)
      if (within(b, bw * grow, Math.max(bh * grow, size * 2))) return b
    }
  }
  // It needs more room than that: about as wide as it is high, up to the whole page
  for (let size = readable; size >= smallest; size--) {
    for (let width = Math.max(bw, size * 4); ; width *= 1.2) {
      const b = fit(size, Math.min(width, w))
      if (within(b, w, Math.max(bh, b.rect[2]))) return b
      if (width >= w) {
        if (within(b, w, h)) return b
        break
      }
    }
  }
  // Even the smallest letters need more than the page: the box still stays on it
  const b = fit(smallest, w)
  return { ...b, rect: [b.rect[0], b.rect[1], Math.min(b.rect[2], w), Math.min(b.rect[3], h)] }
}

// ---- the language of the translation ----------------------------------------------

const RIGHT_TO_LEFT = ['ar', 'ary', 'fa', 'ur', 'he', 'yi', 'ps', 'sd', 'ug']

export function textDirection(language: string): 'rtl' | 'ltr' {
  return RIGHT_TO_LEFT.includes(language) ? 'rtl' : 'ltr'
}

const NO_SPACES = ['zh', 'yue', 'ja', 'th', 'lo', 'km', 'my', 'bo']
/** Stands for a real space while the spaces show where a line may end. */
const SPACE = ''

/**
 * In languages written without spaces between words: puts one wherever a line may end, so lines can be laid out as in
 * any other language. asWritten() takes them out of a line again.
 */
export function splittable(text: string, language: string): string {
  if (!NO_SPACES.includes(language)) return text
  const parts: string[] = []
  let joinNext = true
  for (const { segment, isWordLike } of new Intl.Segmenter(language, {
    granularity: 'word'
  }).segment(text.trim())) {
    const part = segment.replace(/\s+/g, SPACE)
    // (an opening bracket stays with the next word, other marks with the one before)
    const opening = /^[\p{Ps}\p{Pi}]+$/u.test(part)
    if (joinNext || (!isWordLike && !opening)) {
      if (parts.length > 0) parts[parts.length - 1] += part
      else parts.push(part)
    } else parts.push(part)
    joinNext = opening
  }
  return parts.join(' ')
}

export function asWritten(line: string, language: string): string {
  return NO_SPACES.includes(language) ? line.replaceAll(' ', '').replaceAll(SPACE, ' ') : line
}
