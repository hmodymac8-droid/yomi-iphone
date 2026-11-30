// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * DeepL's own API, with the reader's key. Up to 50 texts in one request, each answered on its own.
 */

import { TranslationError } from '../types'
import { badAnswer, QUOTA_RETRY_SECONDS, Refused, type Call, type Service } from './common'
import { isObject, parseJson, throwIfDown } from './http'
import { formLength } from './text'

/**
 * The key, ready to be sent. Anything but plain letters and signs cannot be in a key or in a
 * header, and fetch would repeat the whole key in its error.
 */
export function deeplKey(key: string | undefined): string {
  const clean = key?.trim() ?? ''
  if (!/^[\x21-\x7E]+$/.test(clean)) {
    throw new TranslationError('key', clean ? 'This is not a DeepL key' : 'DeepL needs a key')
  }
  return clean
}

async function ask(texts: string[], call: Call): Promise<string[]> {
  const key = deeplKey(call.options.key)
  // Free keys have an address of their own
  const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com'
  const reply = await call.send(`https://${host}/v2/translate`, {
    method: 'POST',
    headers: { Authorization: `DeepL-Auth-Key ${key}` },
    body: new URLSearchParams([
      ...texts.map((text): [string, string] => ['text', text]),
      ['target_lang', call.to],
      ['preserve_formatting', '1']
    ])
  })
  if (reply.status === 401 || reply.status === 403) {
    throw new TranslationError('key', 'DeepL did not accept the key')
  }
  if (reply.status === 456) {
    throw new TranslationError('limit', "This key's quota is used up", QUOTA_RETRY_SECONDS)
  }
  if (reply.status === 429) throw new Refused()
  throwIfDown(reply)
  const answer = parseJson(reply)
  if (reply.status === 400) {
    // Our requests are only ever wrong about the language. DeepL says so, but not always in the
    // same words
    throw new TranslationError('language', 'DeepL cannot translate into this language')
  }
  if (reply.status >= 400) throw badAnswer(`DeepL refused the request (HTTP ${reply.status})`)
  const translations = isObject(answer) ? answer.translations : undefined
  if (!Array.isArray(translations) || translations.length !== texts.length) {
    throw badAnswer('DeepL answered a different number of texts')
  }
  return translations.map((item: unknown) => {
    if (!isObject(item) || typeof item.text !== 'string') {
      throw badAnswer('DeepL answered something that is not text')
    }
    return item.text
  })
}

export function createDeepL(): Service {
  // DeepL takes 128 KiB in the whole request, counted as it is sent: encoded
  return { gap: 200, retries: [1000], limit: 100 * 1024, size: formLength, many: 50, ask }
}
