// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  NO_CROP,
  asWritten,
  eraseMore,
  growBox,
  isOutside,
  pictureIn,
  shownRect,
  shownShape,
  splittable,
  startSize,
  textDirection,
  wholeFocus,
  wrap,
  type Box
} from '../src/core/translation/place'
import type { Bubble, Rect, ShapeRow } from '../src/core/translation/types'

const near = (got: number[], want: number[]): void => {
  assert.equal(got.length, want.length)
  got.forEach((n, i) => assert.ok(Math.abs(n - want[i]) < 1e-6, `${got} is not ${want}`))
}
/** Every letter is half as wide as it is high. */
const measure = (s: string, size: number): number => s.length * size * 0.5

test('without cut borders, shares simply become pixels', () => {
  near(shownRect([0.1, 0.2, 0.3, 0.4], NO_CROP, 1000, 2000), [100, 400, 300, 800])
  assert.equal(startSize(0.03, NO_CROP, 1000), 36)
  assert.equal(startSize(0.001, NO_CROP, 1000), 12)
  assert.equal(wholeFocus(0.4, NO_CROP), 0.4)
})

test('cut borders move and enlarge everything the way they do the picture', () => {
  const crop = { l: 0.1, r: 0.15, t: 0.05, b: 0.2 }
  near(shownRect([0.1, 0.05, 0.75, 0.75], crop, 750, 1500), [0, 0, 750, 1500])
  near(shownRect([0.4, 0.35, 0.15, 0.25], crop, 750, 1500), [300, 600, 150, 500])
  near([startSize(0.03, crop, 750)], [36])
  // sides only, as in a webtoon
  near(
    shownRect([0.5, 0.5, 0.1, 0.1], { l: 0.1, r: 0.1, t: 0, b: 0 }, 800, 1000),
    [400, 500, 100, 100]
  )
})

test('what is in a cut border is outside', () => {
  const crop = { l: 0.2, r: 0, t: 0, b: 0.2 }
  const outside = (r: Rect): boolean => isOutside(shownRect(r, crop, 800, 800), 800, 800)
  assert.equal(outside([0.05, 0.4, 0.1, 0.1]), true)
  assert.equal(outside([0.4, 0.85, 0.1, 0.1]), true)
  assert.equal(outside([0.15, 0.4, 0.1, 0.1]), false)
})

test('a shape keeps only its shown rows, and stays inside the page', () => {
  const rows = shownShape(
    [
      [0.1, 0.1, 0.5],
      [0.3, 0.1, 0.5],
      [0.5, 0.3, 0.6]
    ],
    { l: 0.2, r: 0, t: 0.2, b: 0 },
    800,
    800
  )
  assert.equal(rows.length, 2)
  near(rows[0], [100, 0, 300])
  near(rows[1], [300, 100, 400])
})

test('the place in a page is sent as a place in the whole picture', () => {
  const crop = { l: 0, r: 0, t: 0.1, b: 0.2 }
  near([wholeFocus(0, crop)], [0.1])
  near([wholeFocus(0.5, crop)], [0.45])
  near([wholeFocus(1, crop)], [0.8])
  near([wholeFocus(-3, crop)], [0.1])
  near([wholeFocus(7, crop)], [0.8])
})

test('the bars beside a picture are left out', () => {
  near(pictureIn(500, 1000, 1, true), [0, 250, 500, 500])
  near(pictureIn(1000, 500, 1, true), [250, 0, 500, 500])
  near(pictureIn(500, 1000, 1, false), [0, 0, 500, 1000])
  near(pictureIn(0, 0, 1, true), [0, 0, 0, 0])
})

// ---- what is painted over, on a page of 1000 by 1000 pixels ----

const PAGE = 1000
const shares = (pixels: number[]): number[] => pixels.map((n) => n / PAGE)
type Edges = [left: number, top: number, right: number, bottom: number]
const edgesOf = ([x, y, w, h]: Rect): Edges => [x, y, x + w, y + h].map((n) => n * PAGE) as Edges

/** An oval bubble, 400 by 200 pixels around (500, 500), with a row for every 5 pixels. */
const half = (y: number): number => 200 * Math.sqrt(Math.max(0, 1 - ((y - 500) / 100) ** 2))
const oval = (change: (row: number[]) => number[] = (row) => row): ShapeRow[] =>
  Array.from({ length: 39 }, (_, i) => {
    const y = 405 + 5 * i
    return shares(change([y, 500 - half(y), 500 + half(y)])) as ShapeRow
  })
/** Text from x 400 to 600, with letters of 30 pixels. */
const speech = (patch: Partial<Bubble> = {}): Bubble => ({
  kind: 'speech',
  box: shares([400, 480, 200, 30]) as Rect,
  erase: [shares([400, 480, 200, 30]) as Rect],
  shape: oval(),
  size: 0.03,
  background: [255, 255, 255],
  colour: [0, 0, 0],
  text: 'like this',
  ...patch
})
const more = (bubble: Bubble, keep: Rect[] = []): Edges[] =>
  eraseMore(bubble, keep, PAGE, PAGE).map(edgesOf)
const overlaps = (a: Edges, b: Edges): boolean =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

test('dots left beside a line are painted over, though they stop the row they are in', () => {
  // (two more dots, up to x 618: the row at 505 ends where they begin, as in our reference pages)
  const right = speech({ shape: oval(([y, l, r]) => [y, l, y === 505 ? 601 : r]) })
  const left = speech({ shape: oval(([y, l, r]) => [y, y === 505 ? 399 : l, r]) })
  for (const bubble of [speech(), right, left]) {
    near(more(bubble).flat(), [377.5, 477, 622.5, 513])
  }
})

test('the numbers read from english.png: its dots, from x 327 to 348, are covered', () => {
  const rows = [
    [183, 60, 477],
    [188, 63, 475],
    [193, 65, 473],
    [198, 68, 472],
    [203, 70, 470],
    [208, 73, 467],
    [213, 77, 326],
    [218, 81, 459],
    [223, 85, 455],
    [228, 90, 450]
  ]
  const bubble = speech({
    erase: [[183 / 1100, 190 / 1600, 143 / 1100, 29 / 1600]],
    shape: rows.map(([y, l, r]): ShapeRow => [y / 1600, l / 1100, r / 1100]),
    box: [0.112727, 0.07625, 0.261818, 0.06],
    size: 32.3 / 1100
  })
  const [[x, y, w, h]] = eraseMore(bubble, [], 1100, 1600)
  assert.ok(x * 1100 < 183 && (x + w) * 1100 >= 348, `${x * 1100} ${(x + w) * 1100}`)
  assert.ok(y * 1600 <= 211 && (y + h) * 1600 >= 214)
})

test('the outline is never touched, wherever the line is in the bubble', () => {
  for (let top = 400; top <= 570; top += 5) {
    for (const width of [40, 200, 340, 396, 440]) {
      const erase = [shares([500 - width / 2, top, width, 30]) as Rect]
      for (const [l, t, r, b] of more(speech({ erase }))) {
        for (let y = Math.ceil(t); y <= b; y++) {
          assert.ok(l > 500 - half(y) && r < 500 + half(y), `${[l, t, r, b]} at ${y}`)
        }
      }
    }
  }
})

test('what really comes into the bubble is not taken for dots', () => {
  const stops = (bubble: Bubble): void =>
    more(bubble).forEach(([, , r]) => assert.ok(r <= 605, `${r}`))
  // a word that was not read: as high as the letters
  stops(speech({ shape: oval(([y, l, r]) => [y, l, y >= 480 && y <= 510 ? 605 : r]) }))
  // the side of the bubble, from here to its end
  stops(speech({ shape: oval(([y, l, r]) => [y, l, y >= 505 ? Math.min(r, 605) : r]) }))
  // something low, but not right beside the text
  const far = speech({ shape: oval(([y, l, r]) => [y, l, y === 505 ? 612 : r]) })
  assert.ok(more(far)[0][2] <= 612)
})

test('the original of a bubble without a translation is never painted over', () => {
  const beside: Rect[] = [
    [604, 470, 60, 50], // right
    [330, 490, 65, 10], // left
    [450, 512, 100, 20], // below
    [450, 400, 100, 78], // above
    [610, 511, 50, 50] // a corner
  ].map((r) => shares(r) as Rect)
  for (const keep of [...beside.map((r) => [r]), beside]) {
    const got = more(speech(), keep)
    assert.equal(got.length, 1)
    for (const other of keep)
      assert.ok(!overlaps(got[0], edgesOf(other)), `${got} ${edgesOf(other)}`)
    assert.ok(got[0][0] <= 400 && got[0][2] >= 600, 'the other sides are still painted')
  }
  // one that overlaps the line itself: only the line is painted, as before
  assert.deepEqual(more(speech(), [shares([590, 490, 100, 40]) as Rect]), [])
})

test('text and sound effects drawn on a picture are painted over as before', () => {
  assert.deepEqual(more(speech({ shape: [] })), [])
  assert.deepEqual(more(speech({ kind: 'sound' })), [])
})

test('text on a picture that looks like a bubble is painted over as before', () => {
  // (text of 200 pixels and letters of 30: the reader looks up to 110 pixels away, from x 290 to 710)
  const rows = (change: (row: number[]) => number[]): ShapeRow[] =>
    Array.from({ length: 10 }, (_, i) => shares(change([460 + 8 * i, 310, 690])) as ShapeRow)
  assert.equal(
    more(speech({ shape: rows((row) => row) })).length,
    1,
    'a caption box, with both its sides'
  )
  // as in on-picture.png: no edge was found on one side
  assert.deepEqual(more(speech({ shape: rows(([y, , r]) => [y, 290, r]) })), [])
  assert.deepEqual(more(speech({ shape: rows(([y, l]) => [y, l, 711]) })), [])
  // a large bubble: its widest rows are longer than that, but not all of them
  const large = rows(([y, l, r]) => (y > 480 && y < 520 ? [y, 290, 711] : [y, l, r]))
  assert.equal(more(speech({ shape: large })).length, 1)
})

test('cut borders move it exactly as they do the picture', () => {
  const [rect] = eraseMore(speech(), [], PAGE, PAGE)
  const crop = { l: 0.1, r: 0.1, t: 0.2, b: 0 }
  near(shownRect(rect, crop, 800, 800), [277.5, 277, 245, 36])
  // the magnifying glass: the whole page, twice as large
  near(shownRect(rect, NO_CROP, 2000, 2000), [755, 954, 490, 72])
})

test('lines are filled, and a word that is too wide keeps its own line', () => {
  const ten = (s: string): number => s.length * 10
  assert.deepEqual(wrap('aa bb cc dd', ten, 50), ['aa bb', 'cc dd'])
  assert.deepEqual(wrap('a bbbbbbbbbb c', ten, 50), ['a', 'bbbbbbbbbb', 'c'])
  assert.deepEqual(wrap('  ', ten, 50), [])
})

test('a box covers the original, holds its text, and stays on the page', () => {
  const short = 'what is that'
  const long = 'a much longer sentence than the one that was there before '.repeat(4)
  const boxes: Rect[] = [
    [300, 300, 200, 60],
    [0, 0, 60, 20],
    [740, 960, 60, 40],
    [780, 100, 20, 300], // a column of Japanese at the edge
    [-40, 500, 100, 40] // partly in a cut border
  ]
  for (const text of [short, long]) {
    for (const box of boxes) {
      const got: Box = growBox(text, measure, box, 800, 1000, 30)
      const [x, y, w, h] = got.rect
      const about = `${box}: ${JSON.stringify(got)}`
      assert.ok(x >= 0 && y >= 0 && x + w <= 800.001 && y + h <= 1000.001, about)
      assert.ok(x <= Math.max(0, box[0]) + 0.001 && y <= box[1] + 0.001, about)
      assert.ok(x + w >= box[0] + box[2] - 0.001 && y + h >= box[1] + box[3] - 0.001, about)
      assert.equal(got.lines.join(' '), text.trim())
      for (const line of got.lines) assert.ok(measure(line, got.size) <= w, about)
      assert.ok(got.lines.length * got.size * 1.35 <= h, about)
      assert.ok(got.size >= 9 && got.size <= 30, about)
    }
  }
})

test('a text that fits its box keeps its size; one the page cannot hold still stays on it', () => {
  const fits = growBox('hi', measure, [100, 100, 300, 100], 800, 1000, 30)
  assert.equal(fits.size, 30)
  near(fits.rect, [100, 100, 300, 100])
  const [x, y, w, h] = growBox('word '.repeat(400), measure, [10, 10, 20, 20], 100, 100, 30).rect
  assert.ok(x >= 0 && y >= 0 && x + w <= 100 && y + h <= 100)
})

test('the direction comes from the language of the translation', () => {
  assert.equal(textDirection('ar'), 'rtl')
  assert.equal(textDirection('he'), 'rtl')
  assert.equal(textDirection('en'), 'ltr')
  assert.equal(textDirection('zh'), 'ltr')
})

test('Chinese, Japanese and Thai can be split into lines without gaining or losing spaces', () => {
  for (const [language, text] of [
    ['ja', '「この部屋は、何ですか？」 本当に？'],
    ['zh', '我不知道这里有这样的地方。 你呢？'],
    ['th', 'ฉันไม่รู้เลย ว่ามีที่แบบนี้']
  ]) {
    const marked = splittable(text, language)
    assert.ok(marked.split(' ').length > 3, marked)
    assert.equal(asWritten(marked, language), text)
    for (const part of marked.split(' ')) {
      assert.ok(!/^[、。，？」]/.test(part) && !/[「]$/.test(part), part)
    }
  }
  assert.equal(splittable('two words', 'en'), 'two words')
  assert.equal(asWritten('two words', 'en'), 'two words')
})
