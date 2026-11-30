// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The steps of reading a page, without the models and without any package: the pictures are made here.
 * (reference.test.ts reads real pages with the real models.)
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  groupLines,
  joinLines,
  makeLine,
  sentenceCase,
  soundEffects,
  worthTranslating,
  type TextLine
} from '../src/core/translation/bubbles'
import type { ReadPage } from '../src/core/translation/types'
import { boxesFrom } from '../src/main/translation/ocr/boxes'
import type { Models, Reading } from '../src/main/translation/ocr/models'
import {
  cutOut,
  fillTensor,
  resizeCubic,
  resizeLinear,
  rows,
  shrink,
  type Picture,
  type Point
} from '../src/main/translation/ocr/picture'
import { nextSlice, readPage, slicesOf } from '../src/main/translation/ocr/reader'
import { colourAround, fewer, readableOn, shapeAround } from '../src/main/translation/ocr/room'

type Colour = [number, number, number]

function paint(width: number, height: number, colour: (x: number, y: number) => Colour): Picture {
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(colour(x, y), (y * width + x) * 3)
  return { width, height, data }
}
const at = (p: Picture, x: number, y: number): number[] => [
  ...p.data.subarray((y * p.width + x) * 3, (y * p.width + x) * 3 + 3)
]
const box = (x: number, y: number, w: number, h: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h]
]
const line = (text: string, x: number, y: number, w: number, h = 20): TextLine =>
  makeLine(text, box(x, y, w, h))

// ---- text -------------------------------------------------------------------------

test('lines are joined the way their language is written', () => {
  assert.equal(joinLines(['I had', ' no clue ']), 'I had no clue')
  assert.equal(joinLines(['some-', 'thing']), 'something')
  assert.equal(joinLines(['私は', '学生です']), '私は学生です')
  assert.equal(joinLines(['여기서', '나가자']), '여기서 나가자')
})

test('capitals become a sentence, and anything else stays as it is', () => {
  assert.equal(
    sentenceCase('I HAD NO CLUE... AM I LATE? YES! I AM'),
    'I had no clue... am I late? Yes! I am'
  )
  assert.equal(sentenceCase('Hello There'), 'Hello There')
  assert.equal(sentenceCase('私は学生です'), '私は学生です')
})

test('numbers and patterns are not worth translating', () => {
  for (const text of ['12', '?!', '...', 'x', 'l i l i l', '8 % ='])
    assert.equal(worthTranslating(text), false, text)
  for (const text of ['No', 'I am here', '学生', '여기'])
    assert.equal(worthTranslating(text), true, text)
})

// ---- bubbles ----------------------------------------------------------------------

test('lines under each other make one bubble, and lines apart do not', () => {
  const groups = groupLines([
    line('SECOND LINE', 105, 124, 110),
    line('FAR AWAY', 100, 300, 100),
    line('FIRST LINE', 100, 100, 120),
    line('TO THE SIDE', 400, 100, 100)
  ])
  assert.deepEqual(
    groups.map((g) => g.text),
    ['First line second line', 'To the side', 'Far away']
  )
  assert.deepEqual([groups[0].x, groups[0].y, groups[0].w, groups[0].h], [100, 100, 120, 44])
})

test('pieces of one line become one line, with the box of each piece kept', () => {
  const [g] = groupLines([line('CLUE', 160, 100, 50), line('NO', 100, 100, 50)])
  assert.equal(g.text, 'No clue')
  assert.equal(g.lines.length, 1)
  assert.equal(g.lines[0].parts.length, 2)
})

test('two bubbles that touch, with lines at the same height, stay two', () => {
  // (the places are those of a real page: "delicious and" is right beside "the same")
  const groups = groupLines([
    line('So it was', 171, 68, 92, 31),
    line('delicious and', 157, 96, 121, 26),
    line('nostalgic', 170, 117, 91, 31),
    line('to me...', 176, 143, 78, 28),
    line('And that', 293, 34, 87, 28),
    line('gum had', 289, 59, 92, 31),
    line('the same', 290, 89, 91, 23),
    line('flavor', 303, 113, 63, 26)
  ])
  assert.deepEqual(
    groups.map((g) => g.text),
    ['And that gum had the same flavor', 'So it was delicious and nostalgic to me...']
  )
})

test('pieces of a line stay together in a bubble, whatever is above and below', () => {
  const wide = [line('I really have', 100, 72, 130), line('what to do', 110, 128, 110)]
  const pieces = [line('NO', 100, 100, 50), line('CLUE', 160, 100, 70)]
  for (const around of [wide, wide.slice(0, 1), wide.slice(1), [line('ONE', 100, 72, 50)]]) {
    const groups = groupLines([...around, ...pieces])
    assert.ok(
      groups.some((g) => g.lines.some((l) => l.text === 'NO CLUE')),
      groups.map((g) => g.text).join(' | ')
    )
  }
  // the line above is in two pieces as well
  const [g, ...rest] = groupLines([
    line('WHAT', 100, 72, 52),
    line('COULD', 160, 72, 70),
    ...pieces
  ])
  assert.deepEqual([g.lines.map((l) => l.text), rest.length], [['WHAT COULD', 'NO CLUE'], 0])
})

test('columns are read from the right, without the small kana beside them', () => {
  const [g, ...rest] = groupLines([
    line('学生です', 100, 50, 30, 130),
    line('私はただの', 140, 50, 30, 160),
    line('がくせい', 131, 50, 8, 100)
  ])
  assert.equal(rest.length, 0)
  assert.equal(g.vertical, true)
  assert.equal(g.text, '私はただの学生です')
})

test('a sound effect is slanted, or much larger than the dialogue', () => {
  const talk = line('THIS IS THE DIALOGUE', 0, 0, 200)
  const slanted = makeLine('STEP', [
    [300, 300],
    [400, 270],
    [406, 290],
    [306, 320]
  ])
  const large = line('CLACK', 0, 600, 300, 70)
  const shout = line('WHAT?', 0, 900, 300, 70)
  const groups = groupLines([talk, slanted, large, shout])
  const sounds = soundEffects(groups)
  assert.deepEqual(
    groups.filter((g) => sounds.has(g)).map((g) => g.text),
    ['Step', 'Clack']
  )
})

// ---- finding lines ----------------------------------------------------------------

test('each patch of likely text gets one box, larger than the patch', () => {
  const width = 200
  const height = 100
  const map = new Float32Array(width * height)
  for (let y = 40; y < 52; y++) for (let x = 30; x < 130; x++) map[y * width + x] = 0.9
  for (let y = 5; y < 15; y++) for (let x = 150; x < 190; x++) map[y * width + x] = 0.4 // not sure
  map[90 * width + 5] = 1 // a dot
  const found = boxesFrom(map, width, height, 400, 200)
  assert.equal(found.length, 1)
  const [tl, , br] = found[0]
  // twice as large, as asked, and grown by about the same on every side
  const grown = [60 - tl[0], 80 - tl[1], br[0] - 260, br[1] - 104]
  for (const g of grown) assert.ok(g > 10 && g < 30, `grown by ${grown}`)
})

test('a slanted patch gets a slanted box, its corners clockwise from the top left', () => {
  const width = 200
  const height = 200
  const map = new Float32Array(width * height)
  const tilt = (12 * Math.PI) / 180
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x - 100) * Math.cos(tilt) + (y - 100) * Math.sin(tilt)
      const v = (y - 100) * Math.cos(tilt) - (x - 100) * Math.sin(tilt)
      if (Math.abs(u) < 60 && Math.abs(v) < 8) map[y * width + x] = 0.95
    }
  const [found, ...rest] = boxesFrom(map, width, height, width, height)
  assert.equal(rest.length, 0)
  const l = makeLine('STEP', found)
  assert.ok(Math.abs(l.angle - 12) < 2, `${l.angle} degrees`)
  assert.ok(found[0][0] < found[1][0] && found[0][1] < found[3][1])
})

test('an empty page has no boxes', () => {
  assert.deepEqual(boxesFrom(new Float32Array(32 * 32), 32, 32, 320, 320), [])
})

// ---- pictures ---------------------------------------------------------------------

test('a plain picture stays plain at any size', () => {
  const plain = paint(40, 30, () => [10, 120, 250])
  for (const p of [
    resizeLinear(plain, 64, 32),
    resizeCubic(plain, 90, 70),
    shrink(plain, 13, 7),
    cutOut(plain, box(3, 4, 20, 10))
  ])
    for (let y = 0; y < p.height; y++)
      for (let x = 0; x < p.width; x++) assert.deepEqual(at(p, x, y), [10, 120, 250])
})

test('rows share the memory of the picture', () => {
  const p = paint(4, 10, (_, y) => [y, y, y])
  const part = rows(p, 3, 6)
  assert.equal(part.height, 3)
  assert.equal(part.data.buffer, p.data.buffer)
  assert.deepEqual(at(part, 0, 0), [3, 3, 3])
})

test('a wide piece is cut as it is, a tall one is turned a quarter counterclockwise', () => {
  const p = paint(100, 100, (x, y) => [x, y, 0])
  const wide = cutOut(p, box(10, 20, 40, 12))
  assert.deepEqual([wide.width, wide.height], [40, 12])
  assert.deepEqual(at(wide, 5, 3), [15, 23, 0])
  const tall = cutOut(p, box(10, 20, 12, 60))
  assert.deepEqual([tall.width, tall.height], [60, 12])
  // the top right corner of the column is now at the top left
  assert.deepEqual(at(tall, 0, 0), [21, 20, 0])
  assert.deepEqual(at(tall, 59, 11), [10, 79, 0])
})

test('the models get blue first, from -1 to 1, and nothing beside a narrow picture', () => {
  const into = new Float32Array(2 * 3 * 4)
  fillTensor(
    paint(1, 1, () => [255, 127.5, 0]),
    into,
    4,
    1
  )
  assert.equal(into[12], -1)
  assert.equal(into[20], 1)
  assert.equal(into[13], 0)
  assert.ok(into.subarray(0, 12).every((v) => v === 0))
})

// ---- the room around the text -----------------------------------------------------

/** A round white bubble with a black outline, on a red picture, with a black word in the middle. */
const bubblePage = paint(300, 300, (x, y) => {
  const from = Math.hypot(x - 150, y - 150)
  if (from > 104) return [200, 30, 30]
  if (from > 100) return [0, 0, 0]
  return Math.abs(x - 150) < 40 && Math.abs(y - 150) < 8 && x % 4 < 2 ? [0, 0, 0] : [255, 255, 255]
})

test('the shape of a bubble follows it, and stays inside its outline', () => {
  const [g] = groupLines([line('HELLO THERE', 105, 138, 90, 24)])
  const colour = colourAround(bubblePage, g)
  assert.deepEqual(colour, [255, 255, 255])
  const shape = shapeAround(bubblePage, g, colour)
  assert.ok(shape.length > 10 && shape.length <= 48)
  for (const [y, left, right] of shape) {
    assert.ok(left < 150 && right > 150)
    assert.ok(Math.hypot(left - 150, y - 150) < 103 && Math.hypot(right - 150, y - 150) < 103)
  }
})

test('text drawn on a picture has no shape', () => {
  const noisy = paint(300, 300, (x, y) =>
    (x * 7 + y * 13) % 5 < 2 ? [20, 60, 200] : [230, 200, 40]
  )
  const [g] = groupLines([line('HELLO THERE', 105, 138, 90, 24)])
  assert.deepEqual(shapeAround(noisy, g, colourAround(noisy, g)), [])
})

test('a long shape keeps at most 48 rows, each as narrow as those it stands for', () => {
  const short = fewer(Array.from({ length: 200 }, (_, i) => [i, i % 5, 100 - (i % 7)]))
  assert.ok(short.length <= 48)
  assert.ok(short.every(([, left, right]) => left === 4 && right <= 97))
  const step = short[1][0] - short[0][0]
  for (let i = 1; i < short.length; i++) assert.equal(short[i][0] - short[i - 1][0], step)
})

test('the lettering is black or white, whichever is clearer', () => {
  assert.deepEqual(readableOn([255, 255, 255]), [0, 0, 0])
  assert.deepEqual(readableOn([20, 20, 60]), [255, 255, 255])
})

// ---- a whole page, with made-up models --------------------------------------------

/** Finds the rows painted in a colour of their own; the colour says which text it is. */
class FakeModels implements Models {
  finds = 0
  readonly texts: Map<number, Reading>
  readonly korean: Reading | null
  constructor(texts: [number, string, number?][], korean: Reading | null = null) {
    this.texts = new Map(texts.map(([id, text, score]) => [id, { text, score: score ?? 0.99 }]))
    this.korean = korean
  }
  async find(p: Picture): Promise<Point[][]> {
    this.finds++
    const out: Point[][] = []
    let start = -1
    for (let y = 0; y <= p.height; y++) {
      const on = y < p.height && at(p, p.width >> 1, y)[0] < 100
      if (on && start < 0) start = y
      if (!on && start >= 0) {
        out.push(box(Math.round(p.width * 0.2), start, Math.round(p.width * 0.6), y - start))
        start = -1
      }
    }
    return out
  }
  async read(lines: Picture[], korean: boolean): Promise<Reading[]> {
    return lines.map((l) => {
      if (korean) return this.korean ?? { text: '', score: 0 }
      const id = at(l, l.width >> 1, l.height >> 1)[0]
      return this.texts.get(id) ?? { text: '?', score: 0.1 }
    })
  }
  async release(): Promise<void> {
    this.texts.clear()
  }
}

/** A white strip with a band 24 px tall at each place; its colour is its number. */
const strip = (height: number, bands: [number, number][]): Picture =>
  paint(960, height, (x, y) => {
    const band = bands.find(([top]) => y >= top && y < top + 24)
    return band && x >= 192 && x < 768 ? [band[1], band[1], band[1]] : [255, 255, 255]
  })

test('an ordinary page is read in one go; a strip in slices that cover it once', () => {
  assert.equal(slicesOf(800, 1200).length, 1)
  for (const height of [1600, 3000, 7000, 7001, 12345]) {
    const slices = slicesOf(800, height)
    assert.ok(slices.length > 1)
    assert.equal(slices[0].first, 0)
    assert.equal(slices.at(-1)?.last, height)
    slices.forEach((s, i) => {
      assert.ok(s.top <= s.first && s.last <= s.bottom && s.first < s.last)
      if (i > 0) assert.equal(s.first, slices[i - 1].last)
    })
  }
})

test('reading starts at the reader, goes on down, then what is above', () => {
  const slices = slicesOf(800, 7000)
  const done = new Set<number>()
  const order: number[] = []
  for (let i = nextSlice(slices, done, 0.5, 7000); i >= 0; i = nextSlice(slices, done, 0.5, 7000)) {
    order.push(i)
    done.add(i)
  }
  const first = order[0]
  assert.ok(slices[first].first <= 3500 && slices[first].last > 3500)
  assert.deepEqual(
    order,
    [...slices.keys()].slice(first).concat([...slices.keys()].slice(0, first).reverse())
  )
  assert.equal(nextSlice(slices, new Set(), 1, 7000), slices.length - 1)
  assert.equal(nextSlice(slices, new Set(), 99, 7000), slices.length - 1)
})

test('every line of a strip is read once, wherever the reader starts', async () => {
  const bands = Array.from({ length: 20 }, (_, i): [number, number] => [100 + i * 245, 10 + i])
  const texts = bands.map(([, id]): [number, string] => [
    id,
    'LINE NUMBER ' + 'ABCDEFGHIJKLMNOPQRST'[id - 10] + 'X'
  ])
  const page = strip(5000, bands)
  let usual: ReadPage | null = null
  for (const focus of [0, 0.45, 1]) {
    const read = await readPage(page, new FakeModels(texts), { focus: () => focus })
    assert.equal(read?.bubbles.length, 20)
    usual ??= read
    assert.deepEqual(read, usual)
  }
})

test('what is told early is whole, and is not changed later', async () => {
  const bands: [number, number][] = [
    [100, 10],
    [1190, 11], // in the part two slices share
    [4000, 12]
  ]
  const texts: [number, string][] = [
    [10, 'THE FIRST ONE'],
    [11, 'IN BETWEEN THEM'],
    [12, 'THE LAST ONE']
  ]
  const told: ReadPage[] = []
  const models = new FakeModels(texts)
  const page = await readPage(strip(5000, bands), models, { onPartial: (p) => told.push(p) })
  assert.ok(page)
  assert.equal(told.length, models.finds - 1)
  assert.equal(told[0].bubbles[0].text, 'The first one')
  for (const early of told)
    for (const b of early.bubbles)
      assert.deepEqual(
        b,
        page.bubbles.find((x) => x.text === b.text)
      )
})

test('it stops between two slices when it is cancelled', async () => {
  const models = new FakeModels([])
  const read = await readPage(strip(5000, []), models, { cancelled: () => models.finds >= 1 })
  assert.equal(read, null)
  assert.equal(models.finds, 1)
})

test('a drawing taken for text is left out, and a doubtful line may be Korean', async () => {
  const page = strip(1200, [
    [100, 10],
    [600, 11]
  ])
  const texts: [number, string, number][] = [
    [10, 'XKCQ WV', 0.4],
    [11, 'SOMETHING CLEAR', 0.97]
  ]
  const without = await readPage(page, new FakeModels(texts))
  assert.deepEqual(
    without?.bubbles.map((b) => b.text),
    ['Something clear']
  )
  const korean = new FakeModels(texts, { text: '여기서 나가자', score: 0.95 })
  assert.deepEqual(
    (await readPage(page, korean))?.bubbles.map((b) => b.text),
    ['여기서 나가자', 'Something clear']
  )
})

test('a picture too small to hold text is left alone', async () => {
  const models = new FakeModels([])
  assert.deepEqual(
    await readPage(
      paint(8, 8, () => [0, 0, 0]),
      models
    ),
    {
      width: 8,
      height: 8,
      bubbles: []
    }
  )
  assert.equal(models.finds, 0)
})
