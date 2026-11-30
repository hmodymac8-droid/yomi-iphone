// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
// The steps and numbers follow RapidOCR and PaddleOCR (Apache-2.0): see THIRD-PARTY.md.
/*
 * The detection model answers with a picture of where text may be. This turns it into boxes: each patch of likely text
 * gets the smallest box around it, at any angle, made a little larger (the model marks only the middle of the letters).
 */
import type { Point } from './picture'

/** The longest side text is looked for at. The letters are read at full size. */
export const DETECT_SIDE = 960

const LIKELY = 0.3 // a pixel this likely to be text counts
const BOX_LIKELY = 0.5 // a box less likely than this, on average, is left out
const GROW = 1.6 // how much larger the box is made
const MOST = 1000
const SMALLEST = 3

interface BoxAt {
  corners: Point[]
  shortSide: number
}

/** The outline of points already sorted by y, then x: only its corners, going around. */
function hull(points: Point[]): Point[] {
  if (points.length < 3) return points
  const turn = (o: Point, a: Point, b: Point): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list: Point[]): Point[] => {
    const out: Point[] = []
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop()
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(points), ...half([...points].reverse())]
}

/** The smallest box around an outline, `extra` larger on every side. One of its sides lies along the outline. */
function smallestBox(outline: Point[], extra = 0): BoxAt {
  let best = Infinity
  let found: BoxAt = { corners: [], shortSide: 0 }
  const n = outline.length
  for (let i = 0; i < Math.max(1, n); i++) {
    const a = outline[i]
    const b = outline[(i + 1) % n]
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (length === 0 && n > 1) continue
    const ux = length ? (b[0] - a[0]) / length : 1
    const uy = length ? (b[1] - a[1]) / length : 0
    let minU = Infinity
    let maxU = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    for (const [x, y] of outline) {
      const u = x * ux + y * uy
      const v = y * ux - x * uy
      minU = Math.min(minU, u)
      maxU = Math.max(maxU, u)
      minV = Math.min(minV, v)
      maxV = Math.max(maxV, v)
    }
    minU -= extra
    maxU += extra
    minV -= extra
    maxV += extra
    const area = (maxU - minU) * (maxV - minV)
    if (area < best - 1e-9) {
      best = area
      const at = (u: number, v: number): Point => [u * ux - v * uy, u * uy + v * ux]
      found = {
        corners: [at(minU, minV), at(maxU, minV), at(maxU, maxV), at(minU, maxV)],
        shortSide: Math.min(maxU - minU, maxV - minV)
      }
    }
  }
  return found
}

/** Clockwise from the top left. */
function clockwise(corners: Point[]): Point[] {
  const byX = [...corners].sort((a, b) => a[0] - b[0])
  const [tl, bl] = byX.slice(0, 2).sort((a, b) => a[1] - b[1])
  const [tr, br] = byX.slice(2).sort((a, b) => a[1] - b[1])
  return [tl, tr, br, bl]
}

/** How likely the pixels inside a box are, on average. */
function likelihood(map: Float32Array, width: number, height: number, box: Point[]): number {
  const corners = clockwise(box).map(([x, y]): Point => [Math.trunc(x), Math.trunc(y)])
  const top = Math.max(0, Math.min(...corners.map((c) => c[1])))
  const bottom = Math.min(height - 1, Math.max(...corners.map((c) => c[1])))
  let sum = 0
  let count = 0
  for (let y = top; y <= bottom; y++) {
    let left = Infinity
    let right = -Infinity
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = corners[i]
      const [bx, by] = corners[(i + 1) % 4]
      if (y < Math.min(ay, by) || y > Math.max(ay, by)) continue
      const xs = ay === by ? [ax, bx] : [ax + ((y - ay) * (bx - ax)) / (by - ay)]
      for (const x of xs) {
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
    }
    const last = Math.min(width - 1, Math.round(right))
    for (let x = Math.max(0, Math.round(left)); x <= last; x++) {
      sum += map[y * width + x]
      count++
    }
  }
  return count ? sum / count : 0
}

/**
 * The lines of text in the model's answer (`map`, `width` by `height`), as corners on a picture of `toWidth` by
 * `toHeight`: clockwise from the top left, the lines from the top down.
 */
export function boxesFrom(
  map: Float32Array,
  width: number,
  height: number,
  toWidth: number,
  toHeight: number
): Point[][] {
  // A pixel counts when it, or the one left of it, above it, or between those, is likely: joins broken letters
  const on = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (map[y * width + x] <= LIKELY) continue
      on[y * width + x] = 1
      if (x + 1 < width) on[y * width + x + 1] = 1
      if (y + 1 < height) on[(y + 1) * width + x] = 1
      if (x + 1 < width && y + 1 < height) on[(y + 1) * width + x + 1] = 1
    }
  }

  const boxes: Point[][] = []
  const stack: number[] = []
  let patches = 0
  for (let start = 0; start < on.length && patches < MOST; start++) {
    if (on[start] !== 1) continue
    patches++
    // Walk over the whole patch, keeping the first and last pixel of each row: the outline needs nothing else
    const ends = new Map<number, [number, number]>()
    on[start] = 2
    stack.push(start)
    while (stack.length > 0) {
      const at = stack.pop() as number
      const x = at % width
      const y = (at - x) / width
      const row = ends.get(y)
      if (!row) ends.set(y, [x, x])
      else if (x < row[0]) row[0] = x
      else if (x > row[1]) row[1] = x
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx
          if (on[next] === 1) {
            on[next] = 2
            stack.push(next)
          }
        }
      }
    }
    const points: Point[] = []
    for (const y of [...ends.keys()].sort((a, b) => a - b)) {
      const [left, right] = ends.get(y) as [number, number]
      points.push([left, y])
      if (right !== left) points.push([right, y])
    }
    // (the outline is worked out with x and y swapped, because the points are sorted by y)
    const outline = hull(points.map(([x, y]): Point => [y, x])).map(([y, x]): Point => [x, y])
    const tight = smallestBox(outline)
    if (tight.shortSide < SMALLEST) continue
    if (likelihood(map, width, height, tight.corners) < BOX_LIKELY) continue

    const [a, b, c] = tight.corners
    const w = Math.hypot(b[0] - a[0], b[1] - a[1])
    const h = Math.hypot(c[0] - b[0], c[1] - b[1])
    const extra = (w * h * GROW) / (2 * (w + h))
    const whole = tight.corners.map(([x, y]): Point => [Math.trunc(x), Math.trunc(y)])
    const grown = smallestBox(whole, extra)
    if (grown.shortSide < SMALLEST + 2) continue

    const corners = clockwise(
      grown.corners.map(([x, y]): Point => [
        Math.min(toWidth - 1, Math.max(0, Math.round((x / width) * toWidth))),
        Math.min(toHeight - 1, Math.max(0, Math.round((y / height) * toHeight)))
      ])
    )
    const [tl, tr, , bl] = corners
    if (Math.trunc(Math.hypot(tl[0] - tr[0], tl[1] - tr[1])) <= 3) continue
    if (Math.trunc(Math.hypot(tl[0] - bl[0], tl[1] - bl[1])) <= 3) continue
    boxes.push(corners)
  }
  return boxes.sort((a, b) => a[0][1] - b[0][1] || a[0][0] - b[0][0])
}
