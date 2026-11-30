// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * Google Translate without a key. Google has three services that can answer, tried in this order:
 *   1. the one Chrome's translation extension uses: many texts in one request, each answered on
 *      its own;
 *   2. its JSON service, one text per request;
 *   3. the plain translate.google.com page, one text per request.
 * The next one is only tried when one is broken or cannot be reached. When Google says "too many
 * requests", none of the others is asked: it is waited out.
 */

import { TranslationError } from '../types'
import { badAnswer, Refused, type Call, type Service } from './common'
import { clock, parseJson, throwIfDown, type Answer } from './http'
import { characters, decodeEntities, formLength, pieces } from './text'

const CHROME_URL = 'https://clients5.google.com/translate_a/t'
const JSON_URL = 'https://translate.googleapis.com/translate_a/single'
const PAGE_URL = 'https://translate.google.com/m'
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

/** A service that answered nonsense is left alone this long, then tried again. */
const BROKEN_FOR = 300_000
/** The page's text goes in its address, which cannot be as long as a form. */
const PAGE_LIMIT = 6000

function check(answer: Answer): void {
  if (answer.status === 429) throw new Refused()
  throwIfDown(answer)
  if (answer.status >= 400) throw badAnswer(`Google refused the request (HTTP ${answer.status})`)
}

async function askChrome(texts: string[], call: Call): Promise<string[]> {
  const query = new URLSearchParams({ client: 'dict-chrome-ex', sl: 'auto', tl: call.to })
  const reply = await call.send(`${CHROME_URL}?${query}`, {
    method: 'POST',
    headers: { 'User-Agent': AGENT },
    body: new URLSearchParams(texts.map((text): [string, string] => ['q', text]))
  })
  check(reply)
  let answer = parseJson(reply)
  // One text is sometimes answered without the list around it: ["مرحبا", "en"]
  if (texts.length === 1 && Array.isArray(answer) && typeof answer[0] === 'string') {
    answer = [answer]
  }
  if (!Array.isArray(answer) || answer.length !== texts.length) {
    throw badAnswer('Google answered a different number of texts')
  }
  return answer.map((item: unknown) => {
    const text: unknown = Array.isArray(item) ? item[0] : item
    if (text === null || text === '') return ''
    if (typeof text !== 'string') throw badAnswer('Google answered something that is not text')
    return text
  })
}

async function askJson(text: string, call: Call): Promise<string> {
  const query = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: call.to, dt: 't' })
  const reply = await call.send(`${JSON_URL}?${query}`, {
    method: 'POST',
    headers: { 'User-Agent': AGENT },
    body: new URLSearchParams({ q: text })
  })
  check(reply)
  const answer = parseJson(reply)
  const parts: unknown[] = Array.isArray(answer) && Array.isArray(answer[0]) ? answer[0] : []
  // [["translation of a part", "that part"], ...]. The last can have null there (how to say it)
  const texts = parts.flatMap((part) =>
    Array.isArray(part) && typeof part[0] === 'string' ? [part[0]] : []
  )
  if (texts.length === 0) throw badAnswer('Google answered something that is not a translation')
  return texts.join('')
}

async function askPage(text: string, call: Call): Promise<string> {
  const out: string[] = []
  for (const piece of pieces(text, PAGE_LIMIT, formLength)) {
    const query = new URLSearchParams({ tl: call.to, sl: 'auto', q: piece })
    const reply = await call.send(`${PAGE_URL}?${query}`, { headers: { 'User-Agent': AGENT } })
    check(reply)
    const found = ['t0', 'result-container']
      .map((name) => new RegExp(`<div[^>]*\\bclass="${name}"[^>]*>(.*?)</div>`, 's'))
      .map((pattern) => pattern.exec(reply.text)?.[1])
      .find((html) => html !== undefined)
    if (found === undefined) throw badAnswer("There is no translation on Google's page")
    const plain = found.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    out.push(decodeEntities(plain).trim())
  }
  return out.join(' ')
}

export function createGoogle(): Service {
  let chromeBrokenUntil = -Infinity
  let jsonBrokenUntil = -Infinity

  /** False for a passing fault of the network, which says nothing about the service itself. */
  function isBroken(error: unknown): boolean {
    // Only our own errors: a refusal must be waited out, and a cancelled request must stop
    // everything
    if (!(error instanceof TranslationError)) throw error
    return error.code !== 'network'
  }

  async function askOneByOne(texts: string[], call: Call): Promise<string[]> {
    let useJson = clock.now() >= jsonBrokenUntil
    for (const text of texts) {
      if (call.known.has(text)) continue
      let answer: string | undefined
      if (useJson) {
        try {
          answer = await askJson(text, call)
        } catch (error) {
          if (isBroken(error)) jsonBrokenUntil = clock.now() + BROKEN_FOR
          // Not again for the rest of these texts either: each could take the whole 15 seconds
          useJson = false
        }
      }
      call.known.set(text, answer ?? (await askPage(text, call)))
    }
    return texts.map((text) => call.known.get(text) ?? '')
  }

  async function ask(texts: string[], call: Call): Promise<string[]> {
    const todo = texts.filter((text) => !call.known.has(text))
    if (clock.now() >= chromeBrokenUntil) {
      try {
        const answers = await askChrome(todo, call)
        todo.forEach((text, i) => call.known.set(text, answers[i]))
        return texts.map((text) => call.known.get(text) ?? '')
      } catch (error) {
        // (a refusal is not a TranslationError, so isBroken() throws it on: it is waited out)
        if (isBroken(error)) chromeBrokenUntil = clock.now() + BROKEN_FOR
      }
    }
    return askOneByOne(texts, call)
  }

  // Google takes 5000 characters and about 5 requests a second: this stays below both
  return { gap: 350, retries: [500, 1500], limit: 4000, size: characters, many: Infinity, ask }
}
