// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Lays a translation out inside a speech bubble, its lines following the bubble's shape. Plain functions only.
 * Everything is in the pixels the page is shown at.
 */

import type { ShapeRow } from './types'

/** The narrowest the bubble is, left and right of `centre`, between two heights; 0 when it is not all inside. */
function roomBetween(shape: ShapeRow[], from: number, to: number, centre: number): number {
  if (shape.length < 2) return 0
  const step = (shape[shape.length - 1][0] - shape[0][0]) / (shape.length - 1)
  if (from < shape[0][0] - step || to > shape[shape.length - 1][0] + step) return 0
  let half = Infinity
  for (const [y, left, right] of shape) {
    if (y < from - step || y > to + step) continue
    half = Math.min(half, centre - left, right - centre)
  }
  return half === Infinity ? 0 : Math.max(0, half * 2)
}

/**
 * The lines `text` makes inside the bubble, centred on (cx, cy), or null when it does not fit at this size.
 * `measure` gives the width of a text at this size (canvas measureText).
 */
export function fitInBubble(
  text: string,
  measure: (s: string) => number,
  lineHeight: number,
  shape: ShapeRow[],
  cx: number,
  cy: number,
  inset: number
): string[] | null {
  const words = text.split(/\s+/).filter(Boolean)
  for (let count = 1; count <= words.length; count++) {
    const top = cy - (count * lineHeight) / 2
    const lines: string[] = []
    let next = 0
    for (let i = 0; i < count; i++) {
      const from = top + i * lineHeight
      const width = roomBetween(shape, from, from + lineHeight, cx) - 2 * inset
      let line = ''
      while (next < words.length) {
        const longer = line ? line + ' ' + words[next] : words[next]
        if (measure(longer) > width) break
        line = longer
        next++
      }
      if (!line) break
      lines.push(line)
    }
    if (next === words.length) return lines
  }
  return null
}

/** The largest size, from `start` down to `smallest`, at which the text fits; null: draw a plain box instead. */
export function largestFit(
  text: string,
  measureAt: (s: string, size: number) => number,
  shape: ShapeRow[],
  cx: number,
  cy: number,
  start: number,
  smallest = 9
): { size: number; lines: string[] } | null {
  for (let size = Math.floor(start); size >= smallest; size--) {
    const lines = fitInBubble(
      text,
      (s) => measureAt(s, size),
      size * 1.35,
      shape,
      cx,
      cy,
      size * 0.2
    )
    if (lines) return { size, lines }
  }
  return null
}
