// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * Cutting texts to what a service takes in one request, and decoding what it answers. Plain
 * functions only.
 */

/** How much of a request's limit a text uses up. Each service counts in its own unit. */
export type Size = (text: string) => number

const encoder = new TextEncoder()

export const characters: Size = (text) => text.length
export const utf8Bytes: Size = (text) => encoder.encode(text).length
/**
 * What `&text=...` takes in an address or a form. One Arabic letter is 6 characters there, a
 * Chinese one 9.
 */
export const formLength: Size = (text) => new URLSearchParams({ text }).toString().length + 1

/** Where a new sentence starts. Chinese and Japanese put no space after a full stop. */
const SENTENCE_START = /(?<=[.!?؟]\s+|[。！？]\s*)(?=[^\s。！？」』）])/u

/**
 * The longest start of `text` that fits. Always at least one whole character, so cutting gets
 * somewhere.
 */
function longestStart(text: string, limit: number, size: Size): number {
  let low = 1
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (size(text.slice(0, middle)) <= limit) low = middle
    else high = middle - 1
  }
  // Never between the two halves of one character (an emoji, a rare Chinese character)
  const cutsCharacter = /[\uD800-\uDBFF]/.test(text[low - 1]) && /[\uDC00-\uDFFF]/.test(text[low])
  if (cutsCharacter) low += low > 1 ? -1 : 1
  return low
}

/**
 * `text` in pieces that fit, cut between sentences; a sentence too long by itself, at a space or
 * anywhere.
 */
export function pieces(text: string, limit: number, size: Size): string[] {
  if (size(text) <= limit) return [text]
  const out: string[] = []
  let current = ''
  for (const sentence of text.split(SENTENCE_START)) {
    if (size((current + sentence).trim()) <= limit) {
      current += sentence
      continue
    }
    out.push(current)
    let rest = sentence
    while (size(rest.trim()) > limit) {
      rest = rest.trim()
      const end = longestStart(rest, limit, size)
      const space = rest.lastIndexOf(' ', end)
      const cut = space > 0 ? space : end
      out.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    current = rest
  }
  out.push(current)
  return out.map((piece) => piece.trim()).filter(Boolean)
}

/** `texts` in groups that fit in one request each, in order. */
export function groups(texts: string[], limit: number, size: Size, many: number): string[][] {
  const out: string[][] = []
  let used = 0
  for (const text of texts) {
    const length = size(text)
    const last = out.at(-1)
    if (last && last.length < many && used + length <= limit) {
      last.push(text)
      used += length
    } else {
      out.push([text])
      used = length
    }
  }
  return out
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  iexcl: '¡',
  iquest: '¿'
}

/** `l&#39;homme` is `l'homme`. Done in one go: `&amp;lt;` is the text `&lt;`, not `<`. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#[xX]([\da-fA-F]+)|([a-zA-Z]+));/g, (all, dec, hex, name) => {
    if (name !== undefined) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : all
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16)
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
    return valid ? String.fromCodePoint(code) : '\uFFFD'
  })
}
