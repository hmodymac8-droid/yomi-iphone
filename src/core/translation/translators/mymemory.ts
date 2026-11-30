// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * MyMemory (Translated), without a key or an email address: one text per request, and about 5000
 * characters a day for each internet address.
 */

import { TranslationError } from '../types'
import { badAnswer, one, QUOTA_RETRY_SECONDS, Refused, type Call, type Service } from './common'
import { isObject, parseJson, throwIfDown } from './http'
import { decodeEntities, utf8Bytes } from './text'

const URL_GET = 'https://api.mymemory.translated.net/get'

/** The seconds in "NEXT AVAILABLE IN 10 HOURS 20 MINUTES 07 SECONDS". */
function secondsIn(message: string): number | undefined {
  const part = (unit: string): number =>
    Number(new RegExp(`(\\d+)\\s*${unit}`).exec(message)?.[1] ?? 0)
  return part('HOUR') * 3600 + part('MINUTE') * 60 + part('SECOND') || undefined
}

/**
 * Someone's translation of exactly this text, or else the machine's. The main answer can be the
 * translation of a longer, different sentence that only contains this one.
 */
function bestMatch(text: string, matches: unknown): string | undefined {
  const normal = (value: unknown): string =>
    (typeof value === 'string' ? value : '').trim().replace(/\s+/g, ' ').toLowerCase()
  const list: unknown[] = Array.isArray(matches) ? matches : []
  const usable = list
    .filter(isObject)
    .filter((match) => typeof match.translation === 'string' && match.translation !== '')
  const score = (match: Record<string, unknown>): number => Number(match.match) || 0
  const exact = usable
    .filter((match) => normal(match.segment) === normal(text))
    .sort((a, b) => score(b) - score(a))
  const best = exact[0] ?? usable.find((match) => match['created-by'] === 'MT!')
  return best && String(best.translation)
}

async function ask(text: string, call: Call): Promise<string> {
  const query = new URLSearchParams({ q: text, langpair: `autodetect|${call.to}` })
  const reply = await call.send(`${URL_GET}?${query}`, {})
  throwIfDown(reply)
  const answer = parseJson(reply)
  if (!isObject(answer)) {
    if (reply.status === 429) throw new Refused()
    throw badAnswer('MyMemory answered something that is not a translation')
  }
  const data = isObject(answer.responseData) ? answer.responseData : {}
  const translated = typeof data.translatedText === 'string' ? data.translatedText : undefined
  // Errors come with HTTP 200 too. The real status is in the answer, as a number or as a text
  const status = Number(answer.responseStatus) || reply.status
  // What went wrong is said in either place, or in both
  const message = `${answer.responseDetails ?? ''} ${translated ?? ''}`.toUpperCase()
  if (answer.quotaFinished || message.includes('YOU USED ALL AVAILABLE FREE TRANSLATIONS')) {
    throw new TranslationError(
      'limit',
      "MyMemory's free translations for today are used up",
      secondsIn(message) ?? QUOTA_RETRY_SECONDS
    )
  }
  if (status === 429) throw new Refused()
  if (status !== 200) {
    if (message.includes('DISTINCT LANGUAGES')) return text // already in this language
    if (message.includes('INVALID TARGET LANGUAGE')) {
      throw new TranslationError('language', 'MyMemory cannot translate into this language')
    }
    throw badAnswer('MyMemory could not translate the text')
  }
  const best = bestMatch(text, answer.matches) ?? translated
  if (best === undefined && data.translatedText !== null) {
    throw badAnswer('There is no translation in what MyMemory answered')
  }
  return decodeEntities(best ?? '')
}

export function createMyMemory(): Service {
  return { gap: 400, retries: [1000], limit: 500, size: utf8Bytes, many: 1, ask: one(ask) }
}
