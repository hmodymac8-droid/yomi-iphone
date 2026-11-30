// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aheadSeconds,
  planQueue,
  readingPace,
  readySeconds,
  type AheadPage,
  type QueueInput
} from '../src/core/translation/queue'
import { fitInBubble, largestFit } from '../src/core/translation/layout'
import type { ShapeRow } from '../src/core/translation/types'

const page = (n: number, readSeconds = 10, settled = false): AheadPage => ({
  key: 'p' + n,
  readSeconds,
  settled
})
const many = (count: number, readSeconds = 10): AheadPage[] =>
  Array.from({ length: count }, (_, i) => page(i, readSeconds))
const input = (patch: Partial<QueueInput>): QueueInput => ({
  pages: many(20),
  visible: [5],
  nextChapter: [],
  translateSeconds: 2,
  longStrips: false,
  ...patch
})

test('what is on screen comes first, then what is next, then the page before', () => {
  assert.deepEqual(planQueue(input({})), ['p5', 'p6', 'p7', 'p8', 'p4'])
  assert.deepEqual(planQueue(input({ visible: [7, 6] })).slice(0, 3), ['p6', 'p7', 'p8'])
})

test('a fast reader gets more pages ahead, never more than the limit', () => {
  assert.equal(planQueue(input({ pages: many(40, 4) })).length, 1 + 8 + 1)
  assert.equal(planQueue(input({ pages: many(40, 1) })).length, 1 + 8 + 1)
  assert.equal(planQueue(input({ pages: many(40, 60) })).length, 1 + 3 + 1)
})

test('a slow computer keeps more ready; one long strip may be enough', () => {
  assert.equal(aheadSeconds(2), 30)
  assert.equal(aheadSeconds(11), 44)
  assert.equal(aheadSeconds(100), 120)
  const strips = input({ pages: many(10, 60), longStrips: true, translateSeconds: 11 })
  assert.deepEqual(planQueue(strips), ['p5', 'p6', 'p4'])
})

test('near the end it goes on into the next chapter', () => {
  const next = [0, 1, 2].map((n) => ({ ...page(n), key: 'next' + n }))
  const q = input({ pages: many(7), nextChapter: next })
  assert.deepEqual(planQueue(q), ['p5', 'p6', 'next0', 'next1', 'p4'])
})

test('it rests once enough is ready', () => {
  const pages = many(20).map((p) => ({ ...p, settled: true }))
  assert.deepEqual(planQueue(input({ pages })), [])
  pages[7].settled = false
  assert.deepEqual(planQueue(input({ pages })), ['p7'])
  assert.equal(readySeconds(input({ pages })), 10)
  assert.deepEqual(planQueue(input({ pages: [] })), [])
  assert.deepEqual(planQueue(input({ visible: [] })), [])
})

test('the pace ignores breaks and skipping', () => {
  assert.equal(readingPace([8, 9, 600, 0.3, 10]), 9)
  assert.equal(readingPace([8]), 10)
  assert.equal(readingPace([]), 10)
})

/** A round bubble 200 px across, centred on (100, 100). */
const circle: ShapeRow[] = Array.from({ length: 49 }, (_, i) => {
  const y = 4 + i * 4
  const half = Math.sqrt(100 ** 2 - (y - 100) ** 2)
  return [y, 100 - half, 100 + half]
})
const measure = (s: string, size: number): number => s.length * size * 0.5

test('every line stays inside the bubble and no word is lost', () => {
  const text = 'أن هناك مساحة كهذه أسفل غرفة التخزين ولم يكن أحد يعرف'
  const fit = largestFit(text, measure, circle, 100, 100, 40)
  assert.ok(fit)
  assert.equal(fit.lines.join(' '), text)
  const top = 100 - (fit.lines.length * fit.size * 1.35) / 2
  fit.lines.forEach((line, i) => {
    for (const edge of [top + i * fit.size * 1.35, top + (i + 1) * fit.size * 1.35]) {
      const room = 2 * Math.sqrt(Math.max(0, 100 ** 2 - (edge - 100) ** 2))
      assert.ok(measure(line, fit.size) <= room, `"${line}" is wider than the bubble`)
    }
  })
  assert.ok(fit.size > 12)
})

test('text that cannot fit, or a bubble with no shape, says so', () => {
  assert.equal(largestFit('x'.repeat(200), measure, circle, 100, 100, 40), null)
  assert.equal(
    fitInBubble('hello', (s) => s.length, 20, [], 100, 100, 1),
    null
  )
  assert.equal(largestFit('word '.repeat(400), measure, circle, 100, 100, 40), null)
})
