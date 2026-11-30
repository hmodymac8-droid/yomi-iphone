// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Pictures as plain RGB bytes, and the few things done to them before reading: making them larger or smaller the way
 * OpenCV does (the models were trained on pictures made that way), and cutting out a slanted line.
 */

export interface Picture {
  width: number
  height: number
  /** Red, green, blue, row after row. */
  data: Uint8Array
}

export type Point = [x: number, y: number]

const clamp = (v: number, low: number, high: number): number =>
  v < low ? low : v > high ? high : v

/** The rows `top` to `bottom` of a picture. Shares its memory: nothing is copied. */
export function rows(p: Picture, top: number, bottom: number): Picture {
  return {
    width: p.width,
    height: bottom - top,
    data: p.data.subarray(top * p.width * 3, bottom * p.width * 3)
  }
}

/** For each pixel of the new side: the pixels of the old side it is made of, and how much of each. */
function weights(
  from: number,
  to: number,
  taps: number,
  weigh: (f: number, out: Float32Array, at: number) => void
): { index: Int32Array; weight: Float32Array } {
  const index = new Int32Array(to * taps)
  const weight = new Float32Array(to * taps)
  const scale = from / to
  for (let i = 0; i < to; i++) {
    const at = (i + 0.5) * scale - 0.5
    const first = Math.floor(at)
    weigh(at - first, weight, i * taps)
    for (let t = 0; t < taps; t++)
      index[i * taps + t] = clamp(first - (taps / 2 - 1) + t, 0, from - 1)
  }
  return { index, weight }
}

const linear = (f: number, out: Float32Array, at: number): void => {
  out[at] = 1 - f
  out[at + 1] = f
}

/** OpenCV's bicubic (a = -0.75). */
const cubic = (f: number, out: Float32Array, at: number): void => {
  const a = -0.75
  out[at] = ((a * (f + 1) - 5 * a) * (f + 1) + 8 * a) * (f + 1) - 4 * a
  out[at + 1] = ((a + 2) * f - (a + 3)) * f * f + 1
  out[at + 2] = ((a + 2) * (1 - f) - (a + 3)) * (1 - f) * (1 - f) + 1
  out[at + 3] = 1 - out[at] - out[at + 1] - out[at + 2]
}

function resample(
  p: Picture,
  width: number,
  height: number,
  taps: number,
  weigh: typeof linear
): Picture {
  const x = weights(p.width, width, taps, weigh)
  const y = weights(p.height, height, taps, weigh)
  const data = new Uint8Array(width * height * 3)
  // The rows that are needed at the moment, already at the new width
  const ready = new Map<number, Float32Array>()
  const widened = (row: number): Float32Array => {
    const known = ready.get(row)
    if (known) return known
    const out = new Float32Array(width * 3)
    const start = row * p.width * 3
    for (let i = 0; i < width; i++) {
      let r = 0
      let g = 0
      let b = 0
      for (let t = i * taps; t < (i + 1) * taps; t++) {
        const from = start + x.index[t] * 3
        const w = x.weight[t]
        r += p.data[from] * w
        g += p.data[from + 1] * w
        b += p.data[from + 2] * w
      }
      out[i * 3] = r
      out[i * 3 + 1] = g
      out[i * 3 + 2] = b
    }
    ready.set(row, out)
    return out
  }
  const lines: Float32Array[] = new Array(taps)
  for (let j = 0; j < height; j++) {
    const lowest = y.index[j * taps]
    for (const row of ready.keys()) if (row < lowest) ready.delete(row)
    for (let t = 0; t < taps; t++) lines[t] = widened(y.index[j * taps + t])
    const start = j * width * 3
    for (let i = 0; i < width * 3; i++) {
      let v = 0
      for (let t = 0; t < taps; t++) v += lines[t][i] * y.weight[j * taps + t]
      data[start + i] = clamp(Math.round(v), 0, 255)
    }
  }
  return { width, height, data }
}

export function resizeLinear(p: Picture, width: number, height: number): Picture {
  if (width === p.width && height === p.height) return p
  return resample(p, width, height, 2, linear)
}

export function resizeCubic(p: Picture, width: number, height: number): Picture {
  return resample(p, width, height, 4, cubic)
}

/** Smaller, every new pixel the average of what it covers: the clearest way to shrink letters. */
export function shrink(p: Picture, width: number, height: number): Picture {
  const data = new Uint8Array(width * height * 3)
  const sx = p.width / width
  const sy = p.height / height
  for (let j = 0; j < height; j++) {
    const y0 = j * sy
    const y1 = Math.min(p.height, (j + 1) * sy)
    for (let i = 0; i < width; i++) {
      const x0 = i * sx
      const x1 = Math.min(p.width, (i + 1) * sx)
      let r = 0
      let g = 0
      let b = 0
      let total = 0
      for (let y = Math.floor(y0); y < y1; y++) {
        const tall = Math.min(y + 1, y1) - Math.max(y, y0)
        for (let x = Math.floor(x0); x < x1; x++) {
          const share = tall * (Math.min(x + 1, x1) - Math.max(x, x0))
          const at = (y * p.width + x) * 3
          r += p.data[at] * share
          g += p.data[at + 1] * share
          b += p.data[at + 2] * share
          total += share
        }
      }
      const at = (j * width + i) * 3
      data[at] = Math.round(r / total)
      data[at + 1] = Math.round(g / total)
      data[at + 2] = Math.round(b / total)
    }
  }
  return { width, height, data }
}

/** The eight numbers that take a point of `from` (four corners) to the same corner of `to`. */
function perspective(from: Point[], to: Point[]): Float64Array {
  const m: number[][] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]
    const [u, v] = to[i]
    m.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u])
    m.push([0, 0, 0, x, y, 1, -x * v, -y * v, v])
  }
  for (let c = 0; c < 8; c++) {
    let best = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r
    ;[m[c], m[best]] = [m[best], m[c]]
    const pivot = m[c][c] || 1e-12
    for (let k = c; k < 9; k++) m[c][k] /= pivot
    for (let r = 0; r < 8; r++) {
      if (r === c || m[r][c] === 0) continue
      const f = m[r][c]
      for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k]
    }
  }
  return Float64Array.from(m, (row) => row[8])
}

/**
 * The line of text inside four corners (clockwise from the top left), straightened. A line much taller than wide is
 * turned on its side, which is how the model reads a column of Japanese.
 */
export function cutOut(p: Picture, corners: Point[]): Picture {
  const far = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])
  const [tl, tr, br, bl] = corners
  const width = Math.max(1, Math.floor(Math.max(far(tl, tr), far(br, bl))))
  const height = Math.max(1, Math.floor(Math.max(far(tl, bl), far(tr, br))))
  const square: Point[] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height]
  ]
  const m = perspective(square, corners) // from the new picture back to the page
  const turned = height / width >= 1.5
  const out: Picture = turned
    ? { width: height, height: width, data: new Uint8Array(width * height * 3) }
    : { width, height, data: new Uint8Array(width * height * 3) }
  const wx = new Float32Array(4)
  const wy = new Float32Array(4)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const d = m[6] * i + m[7] * j + 1
      const x = (m[0] * i + m[1] * j + m[2]) / d
      const y = (m[3] * i + m[4] * j + m[5]) / d
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      cubic(x - x0, wx, 0)
      cubic(y - y0, wy, 0)
      let r = 0
      let g = 0
      let b = 0
      for (let v = 0; v < 4; v++) {
        const row = clamp(y0 - 1 + v, 0, p.height - 1) * p.width
        for (let u = 0; u < 4; u++) {
          const at = (row + clamp(x0 - 1 + u, 0, p.width - 1)) * 3
          const w = wx[u] * wy[v]
          r += p.data[at] * w
          g += p.data[at + 1] * w
          b += p.data[at + 2] * w
        }
      }
      // turned a quarter counterclockwise: the right side becomes the top
      const at = (turned ? (width - 1 - i) * height + j : j * width + i) * 3
      out.data[at] = clamp(Math.round(r), 0, 255)
      out.data[at + 1] = clamp(Math.round(g), 0, 255)
      out.data[at + 2] = clamp(Math.round(b), 0, 255)
    }
  }
  return out
}

/**
 * The picture as the models take it: one colour after another, blue first, from -1 to 1. `into` may be wider than the
 * picture (the rest stays 0) and hold several pictures, `at` saying which one this is.
 */
export function fillTensor(p: Picture, into: Float32Array, tensorWidth: number, at = 0): void {
  const plane = tensorWidth * p.height
  const start = at * plane * 3
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const from = (y * p.width + x) * 3
      const to = start + y * tensorWidth + x
      into[to] = p.data[from + 2] / 127.5 - 1
      into[to + plane] = p.data[from + 1] / 127.5 - 1
      into[to + plane * 2] = p.data[from] / 127.5 - 1
    }
  }
}
