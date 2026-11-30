// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * What is around the text of a bubble: its colour, and the part of the bubble that is empty, row by row, so the
 * translation can follow the bubble's shape.
 */
import type { Group } from '../../../core/translation/bubbles'
import type { Rgb, ShapeRow } from '../../../core/translation/types'
import type { Picture } from './picture'

const SAME_COLOUR = 36 // how far a colour may be from the bubble's and still be the bubble
const PLAIN_AROUND = 0.8 // how much of the edge around the lines has the bubble's colour, in a bubble
const MOST_ROWS = 48

/** The bubble's colour: the commonest just outside its lines (inside, heavy letters may cover more than it does). */
export function colourAround(p: Picture, group: Group): Rgb {
  const counts = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
  let total = 0
  const look = (x: number, y: number): void => {
    const at = (y * p.width + x) * 3
    for (let c = 0; c < 3; c++) counts[c][p.data[at + c]]++
    total++
  }
  const inside = (v: number, size: number): number => Math.min(Math.max(v, 0), size - 1)
  for (const line of group.lines) {
    const x0 = inside(Math.trunc(line.x) - 1, p.width)
    const y0 = inside(Math.trunc(line.y) - 1, p.height)
    const x1 = inside(Math.ceil(line.x + line.w), p.width)
    const y1 = inside(Math.ceil(line.y + line.h), p.height)
    for (let x = x0; x <= x1; x++) {
      look(x, y0)
      look(x, y1)
    }
    for (let y = y0; y <= y1; y++) {
      look(x0, y)
      look(x1, y)
    }
  }
  const middle = (count: Uint32Array): number => {
    let seen = 0
    for (let v = 0; v < 256; v++) {
      seen += count[v]
      if (seen * 2 >= total) return v
    }
    return 255
  }
  return [middle(counts[0]), middle(counts[1]), middle(counts[2])]
}

/** Black or white, whichever is read better on a colour. */
export function readableOn([r, g, b]: Rgb): Rgb {
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? [0, 0, 0] : [255, 255, 255]
}

/**
 * The shape of the bubble around a group, in the picture's pixels. From the middle of the text each row reaches left
 * and right as far as the bubble's colour does (its outline, or anything drawn, stops it), and the rows end where the
 * bubble does. Empty for text drawn on a picture.
 */
export function shapeAround(p: Picture, group: Group, colour: Rgb): ShapeRow[] {
  const growX = 0.4 * group.w + group.size
  const growY = 0.4 * group.h + group.size
  const x0 = Math.max(Math.trunc(group.x - growX), 0)
  const y0 = Math.max(Math.trunc(group.y - growY), 0)
  const x1 = Math.min(Math.trunc(group.x + group.w + growX) + 1, p.width)
  const y1 = Math.min(Math.trunc(group.y + group.h + growY) + 1, p.height)
  const width = x1 - x0
  const height = y1 - y0
  if (width < 8 || height < 8) return []

  const plain = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = ((y0 + y) * p.width + x0 + x) * 3
      plain[y * width + x] =
        Math.abs(p.data[at] - colour[0]) <= SAME_COLOUR &&
        Math.abs(p.data[at + 1] - colour[1]) <= SAME_COLOUR &&
        Math.abs(p.data[at + 2] - colour[2]) <= SAME_COLOUR
          ? 1
          : 0
    }
  }
  let same = 0
  let seen = 0
  const look = (x: number, y: number): void => {
    same += plain[y * width + x]
    seen++
  }
  for (const line of group.lines) {
    const top = Math.max(Math.trunc(line.y) - y0, 0)
    const bottom = Math.min(Math.ceil(line.y + line.h) - y0, height)
    const left = Math.max(Math.trunc(line.x) - x0, 0)
    const right = Math.min(Math.ceil(line.x + line.w) - x0, width)
    for (let x = left; x < right; x++) {
      look(x, Math.max(top - 1, 0))
      look(x, Math.min(bottom, height - 1))
    }
    for (let y = top; y < bottom; y++) {
      look(Math.max(left - 1, 0), y)
      look(Math.min(right, width - 1), y)
    }
    // the letters are not in the way: they are painted over
    for (let y = top; y < bottom; y++) plain.fill(1, y * width + left, y * width + right)
  }
  if (seen === 0 || same / seen < PLAIN_AROUND) return [] // drawn on a picture

  const centre = Math.min(Math.max(Math.trunc(group.x + group.w / 2) - x0, 0), width - 1)
  const middle = Math.min(Math.max(Math.trunc(group.y + group.h / 2) - y0, 0), height - 1)
  const reach = (y: number): ShapeRow | null => {
    const row = y * width
    if (!plain[row + centre]) return null
    let left = centre
    let right = centre + 1
    while (left > 0 && plain[row + left - 1]) left--
    while (right < width && plain[row + right]) right++
    return [y0 + y, x0 + left, x0 + right]
  }
  const all: ShapeRow[] = []
  for (let y = middle; y >= 0; y--) {
    const found = reach(y)
    if (!found) break
    all.unshift(found)
  }
  for (let y = middle + 1; y < height; y++) {
    const found = reach(y)
    if (!found) break
    all.push(found)
  }
  return fewer(all)
}

/** At most MOST_ROWS rows, the same distance apart: each is as narrow as the narrowest row it stands for. */
export function fewer(all: ShapeRow[]): ShapeRow[] {
  const step = Math.ceil(all.length / MOST_ROWS)
  if (step <= 1) return all
  const out: ShapeRow[] = []
  for (let i = 0; i + step <= all.length; i += step) {
    const part = all.slice(i, i + step)
    out.push([
      part[step >> 1][0],
      Math.max(...part.map((r) => r[1])),
      Math.min(...part.map((r) => r[2]))
    ])
  }
  return out
}
