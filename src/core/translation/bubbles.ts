// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * From the lines found on a page to its speech bubbles: which lines belong together and in what order, the text they
 * make, and which of them are sound effects. Plain functions only. The numbers were tuned on real pages in EchoSub
 * Lens: change them only with the comparison pages (reference/) at hand.
 */

const SOUND_ANGLE = 7 // degrees: words on their own more slanted than this are a sound effect
const SOUND_SIZE = 2.2 // ... and so are words lettered this many times larger than the dialogue

export interface Area {
  x: number
  y: number
  w: number
  h: number
}

/** One line of text, or one column read downwards. */
export interface TextLine extends Area {
  text: string
  /** Degrees it is slanted. */
  angle: number
  vertical: boolean
  /** How large it is lettered: the box of a slanted line is taller than its letters. */
  size: number
  /** The boxes it is made of (several when pieces of one line were found apart). */
  parts: Area[]
}

export interface Group extends Area {
  lines: TextLine[]
  vertical: boolean
  size: number
  text: string
}

const right = (a: Area): number => a.x + a.w
const bottom = (a: Area): number => a.y + a.h

function around(areas: Area[]): Area {
  const x = Math.min(...areas.map((a) => a.x))
  const y = Math.min(...areas.map((a) => a.y))
  return { x, y, w: Math.max(...areas.map(right)) - x, h: Math.max(...areas.map(bottom)) - y }
}

// ---- text -------------------------------------------------------------------------
const isLetter = (ch: string | undefined): boolean => ch !== undefined && /\p{L}/u.test(ch)

/** Chinese, Japanese and Korean characters. */
function ideographic(ch: string): boolean {
  const c = ch.codePointAt(0) as number
  return (
    (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)
  )
}

export const hasHangul = (text: string): boolean => /[가-힯]/.test(text)

/** Japanese and Chinese are written without spaces (Korean is not). */
const noSpace = (ch: string): boolean =>
  (ideographic(ch) && !hasHangul(ch)) || '。、！？…「」『』・ー〜'.includes(ch)

/**
 * The lines of a bubble as one text: no space between Japanese or Chinese lines, and a word cut with a hyphen at the
 * end of a line put back together.
 */
export function joinLines(texts: string[]): string {
  let joined = ''
  for (const text of texts.map((t) => t.trim()).filter(Boolean)) {
    const end = joined.slice(-1)
    if (!joined) joined = text
    else if (noSpace(end) && noSpace(text[0])) joined += text
    else if (joined.length > 2 && end === '-' && isLetter(joined.at(-2)) && isLetter(text[0]))
      joined = joined.slice(0, -1) + text
    else joined += ' ' + text
  }
  return joined
}

/**
 * "I HAD NO CLUE..." -> "I had no clue...": comics are lettered in capitals, which translators take for names and
 * shouting. Text that is not (nearly) all capitals is left as it is.
 */
export function sentenceCase(text: string): string {
  const letters = [...text].filter(isLetter)
  const capitals = letters.filter((ch) => /\p{Lu}/u.test(ch)).length
  if (letters.length < 2 || capitals < 0.8 * letters.length) return text
  const low = text.toLowerCase()
  if (low.length !== text.length) return text // a letter that changes length: too rare to handle
  let out = ''
  let start = true
  for (let i = 0; i < low.length; i++) {
    const ch = low[i]
    if (isLetter(ch)) {
      const alone = ch === 'i' && !isLetter(low[i - 1]) && !isLetter(low[i + 1])
      out += start || alone ? ch.toUpperCase() : ch
      start = false
    } else {
      out += ch
      // "..." only pauses: it does not end a sentence
      if (ch === '!' || ch === '?' || (ch === '.' && low[i + 1] !== '.' && low[i - 1] !== '.'))
        start = true
    }
  }
  return out
}

/** False for numbers, symbols, and what the reader sees in a pattern or a picture. */
export function worthTranslating(text: string): boolean {
  const chars = [...text].filter((ch) => /\S/.test(ch))
  const letters = chars.filter(isLetter).length
  if (letters < 2 || letters < 0.45 * chars.length) return false
  if (chars.some(ideographic)) return true
  const words = text.split(/\s+/).filter(Boolean)
  const singles = words.filter(
    (w) => [...w].length === 1 && !['a', 'A', 'I', 'y', 'o', 'e', '&'].includes(w)
  ).length
  return !(words.length >= 3 && singles > 0.6 * words.length)
}

// ---- lines ------------------------------------------------------------------------
const degrees = (radians: number): number => (radians * 180) / Math.PI

/** A line from what the reader found: its text and its four corners, clockwise from the top left. */
export function makeLine(text: string, corners: [number, number][]): TextLine {
  const [tl, tr, , bl] = corners
  const xs = corners.map((c) => c[0])
  const ys = corners.map((c) => c[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  const area: Area = { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }
  const across = Math.hypot(tr[0] - tl[0], tr[1] - tl[1])
  const down = Math.hypot(bl[0] - tl[0], bl[1] - tl[1])
  const length = [...text].length
  return {
    ...area,
    text,
    vertical: down > 1.5 * across && length > 1 && [...text].some(ideographic),
    // the long side, against straight down or straight across
    angle: degrees(
      down > across
        ? Math.atan2(bl[0] - tl[0], bl[1] - tl[1])
        : Math.atan2(tr[1] - tl[1], tr[0] - tl[0])
    ),
    size: Math.min(across, down),
    parts: [area]
  }
}

function oneRow(pieces: TextLine[]): TextLine {
  if (pieces.length === 1) return pieces[0]
  return {
    ...around(pieces),
    text: pieces.map((p) => p.text).join(' '),
    angle: pieces[0].angle,
    vertical: false,
    size: Math.max(...pieces.map((p) => p.size)),
    parts: pieces.flatMap((p) => p.parts)
  }
}

/** Right above or below each other, as the lines of one bubble are. */
function isNextTo(a: TextLine, b: TextLine): boolean {
  const height = Math.min(a.size, b.size)
  const gap = Math.max(a.y - bottom(b), b.y - bottom(a))
  return Math.max(a.size, b.size) < 1.7 * height && gap >= -0.6 * height && gap <= 0.8 * height
}

/**
 * Two bubbles that touch can have a line each at the same height, so close that they look like pieces of one line. They
 * are two when there is another line above or below each of them that is only in its own column, and none that is in
 * both: the lines around a real line are as wide as it is.
 */
function areTwoBubbles(left: TextLine, right_: TextLine, others: TextLine[]): boolean {
  const over = (a: Area, b: Area): number => Math.min(right(a), right(b)) - Math.max(a.x, b.x)
  let onLeft = false
  let onRight = false
  for (const other of others) {
    const byLeft = isNextTo(other, left) && over(other, left) > 0
    const byRight = isNextTo(other, right_) && over(other, right_) > 0
    if (!byLeft && !byRight) continue
    if (right(other) > right_.x && other.x < right(left)) return false
    if (byLeft && over(other, left) > 0.4 * Math.min(other.w, left.w)) onLeft = true
    if (byRight && over(other, right_) > 0.4 * Math.min(other.w, right_.w)) onRight = true
  }
  return onLeft && onRight
}

/** Pieces of one line of text, found apart, become one line again. */
function joinRows(lines: TextLine[]): TextLine[] {
  const rows: TextLine[] = []
  /** The pieces of each row, from the left. */
  const pieces: TextLine[][] = []
  for (const line of [...lines].sort((a, b) => a.x - b.x)) {
    const at = rows.findIndex((row) => {
      const tall = Math.max(line.h, row.h)
      const short = Math.min(line.h, row.h)
      const level = Math.min(bottom(line), bottom(row)) - Math.max(line.y, row.y) > 0.6 * short
      const gap = line.x - right(row)
      return (
        level &&
        short > 0.6 * tall &&
        gap > -0.3 * short &&
        gap < 0.6 * short &&
        Math.abs(row.angle) < SOUND_ANGLE &&
        Math.abs(line.angle) < SOUND_ANGLE
      )
    })
    if (at < 0) {
      rows.push(line)
      pieces.push([line])
    } else {
      pieces[at].push(line)
      rows[at] = oneRow(pieces[at])
    }
  }
  return rows.flatMap((row, at) => {
    const others = rows.filter((other) => other !== row)
    for (let cut = 1; cut < pieces[at].length; cut++) {
      const sides = [oneRow(pieces[at].slice(0, cut)), oneRow(pieces[at].slice(cut))]
      if (areTwoBubbles(sides[0], sides[1], others)) return sides
    }
    return [row]
  })
}

function rowsIntoBubbles(lines: TextLine[]): TextLine[][] {
  const bubbles: TextLine[][] = []
  for (const line of joinRows(lines).sort((a, b) => a.y - b.y || a.x - b.x)) {
    let best: TextLine[] | null = null
    let bestGap = Infinity
    for (const bubble of bubbles) {
      const last = bubble[bubble.length - 1]
      const height = Math.min(line.size, last.size)
      const gap = line.y - bottom(last)
      const overlap = Math.min(right(line), right(last)) - Math.max(line.x, last.x)
      const alike =
        Math.max(line.size, last.size) < 1.7 * height &&
        Math.abs(line.angle - last.angle) < SOUND_ANGLE
      if (
        alike &&
        gap >= -0.6 * height &&
        gap <= 0.8 * height &&
        overlap > 0.4 * Math.min(line.w, last.w) &&
        Math.abs(gap) < bestGap
      ) {
        best = bubble
        bestGap = Math.abs(gap)
      }
    }
    if (best) best.push(line)
    else bubbles.push([line])
  }
  return bubbles
}

/** Leaves out the small reading aids beside Japanese characters: narrow columns of kana touching a wide one. */
function withoutFurigana(columns: TextLine[]): TextLine[] {
  const aid = (small: TextLine): boolean =>
    /^[぀-ヿ\s]+$/.test(small.text) &&
    columns.some((wide) => {
      const gap = small.x - right(wide)
      const level = Math.min(bottom(small), bottom(wide)) - Math.max(small.y, wide.y)
      return (
        wide !== small &&
        small.w < 0.65 * wide.w &&
        gap >= -0.5 * small.w &&
        gap <= 0.6 * wide.w &&
        level > 0.5 * small.h
      )
    })
  return columns.filter((c) => !aid(c))
}

function columnsIntoBubbles(columns: TextLine[]): TextLine[][] {
  const bubbles: TextLine[][] = []
  for (const column of withoutFurigana(columns).sort((a, b) => right(b) - right(a))) {
    const home = bubbles.find((bubble) => {
      const last = bubble[bubble.length - 1]
      const width = Math.min(column.w, last.w)
      const gap = last.x - right(column)
      const level = Math.min(bottom(column), bottom(last)) - Math.max(column.y, last.y)
      return (
        Math.max(column.w, last.w) < 1.7 * width &&
        gap >= -0.5 * width &&
        gap <= 1.1 * width &&
        level > 0.4 * Math.min(column.h, last.h)
      )
    })
    if (home) home.push(column)
    else bubbles.push([column])
  }
  return bubbles
}

/** The bubbles of a page, from the top down. */
export function groupLines(lines: TextLine[]): Group[] {
  const make =
    (vertical: boolean) =>
    (group: TextLine[]): Group => ({
      ...around(group),
      lines: group,
      vertical,
      size: group.reduce((sum, l) => sum + l.size, 0) / group.length,
      text: sentenceCase(joinLines(group.map((l) => l.text)))
    })
  return [
    ...columnsIntoBubbles(lines.filter((l) => l.vertical)).map(make(true)),
    ...rowsIntoBubbles(lines.filter((l) => !l.vertical)).map(make(false))
  ].sort((a, b) => a.y - b.y || a.x - b.x)
}

const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length

/**
 * Those of the groups that are sound effects: a word on each line, with no comma or question, slanted or lettered much
 * larger than the dialogue of the page.
 */
export function soundEffects(groups: Group[]): Set<Group> {
  const sizes = groups
    .filter((g) => wordsIn(g.text) >= 3)
    .map((g) => g.size)
    .sort((a, b) => a - b)
  const half = sizes.length >> 1
  const usual = !sizes.length
    ? null
    : sizes.length % 2
      ? sizes[half]
      : (sizes[half - 1] + sizes[half]) / 2
  return new Set(
    groups.filter(
      (g) =>
        !g.vertical &&
        g.lines.every((l) => wordsIn(l.text) <= 1) &&
        !/[,?？、。]/.test(g.text) &&
        (g.lines.every((l) => Math.abs(l.angle) >= SOUND_ANGLE) ||
          (usual !== null && g.size >= SOUND_SIZE * usual))
    )
  )
}
