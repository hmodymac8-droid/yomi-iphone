// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * What every translator shares: one request at a time with a gap between them, a short wait and
 * another try when the service says "too many requests", then a pause that grows each time that
 * happens again.
 */

import { TranslationError, type TranslateOptions } from '../types'
import { abortable, clock, request, sleep, type Answer } from './http'
import { groups, pieces, type Size } from './text'

const FIRST_PAUSE = 5_000 // ms
const LONGEST_PAUSE = 60_000

/**
 * A service that only says its quota is used up, not when it is renewed, is left alone for this
 * long.
 */
export const QUOTA_RETRY_SECONDS = 3600

/**
 * The service said "too many requests", or showed a captcha. Never leaves this folder: it becomes a
 * 'limit'.
 */
export class Refused extends Error {}

/** What a service is given to do its work with. */
export interface Call {
  /** The language to write, by the service's own name for it. */
  to: string
  options: TranslateOptions
  /**
   * Waits for its turn, then sends one request. Every request goes through here, so the gap always
   * holds.
   */
  send(url: string, init: RequestInit): Promise<Answer>
  /** Translations already received. They are kept when the rest has to be asked for again. */
  known: Map<string, string>
}

export interface Service {
  /** At least this many ms from the start of a request to the start of the next. */
  gap: number
  /** How many ms to wait before each new try after a refusal. */
  retries: readonly number[]
  /** How much text one request may carry, counted with `size`. */
  limit: number
  size: Size
  /**
   * How many texts one request may carry. 1 when the service would need them joined into one text.
   */
  many: number
  /** The translations of `texts` (never too long, too many or blank), in the same order. */
  ask(texts: string[], call: Call): Promise<string[]>
}

export type Translate = (
  texts: string[],
  to: string,
  options: TranslateOptions
) => Promise<string[]>

/** One call at a time, in the order they came. */
function createTurns(): <T>(work: () => Promise<T>, signal?: AbortSignal) => Promise<T> {
  let last: Promise<void> = Promise.resolve()
  return async (work, signal) => {
    const before = last
    let finish = (): void => {}
    const mine = new Promise<void>((resolve) => {
      finish = resolve
    })
    // A call cancelled while it waits is over at once, but the next one still waits for those
    // before it
    last = before.then(() => mine)
    try {
      await abortable(before, signal)
      return await work()
    } finally {
      finish()
    }
  }
}

function limited(ms: number): TranslationError {
  return new TranslationError('limit', 'The service is refusing requests for now', ms / 1000)
}

/** Languages written without spaces between sentences. */
const NO_SPACES = /^(zh|ja|yue)\b/i

/** A translator over `service`, with a queue and pauses of its own. */
export function createTranslate(service: Service): Translate {
  const takeTurn = createTurns()
  let lastRequest = -Infinity
  let pausedUntil = -Infinity
  let nextPause = FIRST_PAUSE

  async function askGroup(
    texts: string[],
    to: string,
    options: TranslateOptions
  ): Promise<string[]> {
    const left = pausedUntil - clock.now()
    if (left > 0) throw limited(left)
    const call: Call = {
      to,
      options,
      known: new Map(),
      async send(url, init) {
        await sleep(lastRequest + service.gap - clock.now(), options.signal)
        lastRequest = clock.now()
        return request(url, init, options)
      }
    }
    for (const wait of [0, ...service.retries]) {
      await sleep(wait, options.signal)
      try {
        const answers = await service.ask(texts, call)
        nextPause = FIRST_PAUSE
        return answers
      } catch (error) {
        if (!(error instanceof Refused)) throw error
      }
    }
    const pause = nextPause
    pausedUntil = clock.now() + pause
    nextPause = Math.min(pause * 2, LONGEST_PAUSE)
    throw limited(pause)
  }

  return (texts, to, options) =>
    takeTurn(async () => {
      // A page often says the same thing twice ("..."): it is asked for once
      const cut = new Map(
        [...new Set(texts)].map((text) => [text, pieces(text, service.limit, service.size)])
      )
      const translated = new Map<string, string>()
      const todo = [...new Set([...cut.values()].flat())]
      for (const group of groups(todo, service.limit, service.size, service.many)) {
        const answers = await askGroup(group, to, options)
        // An empty answer would leave the bubble empty: the text stays as it is instead
        group.forEach((piece, i) => translated.set(piece, answers[i].trim() || piece))
      }
      const join = NO_SPACES.test(to) ? '' : ' '
      return texts.map((text) =>
        (cut.get(text) ?? []).map((piece) => translated.get(piece) ?? piece).join(join)
      )
    }, options.signal)
}

/** For a service that takes one text per request and is only given one (`many: 1`). */
export function one(
  ask: (text: string, call: Call) => Promise<string>
): (texts: string[], call: Call) => Promise<string[]> {
  return async (texts, call) => {
    const out: string[] = []
    for (const text of texts) out.push(await ask(text, call))
    return out
  }
}

export function badAnswer(what: string): TranslationError {
  return new TranslationError('service', what)
}
