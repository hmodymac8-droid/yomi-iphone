// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * The online translators. One never stands in for another: the reader chose who receives the text.
 */

import {
  TranslationError,
  type TranslateOptions,
  type TranslatorId,
  type TranslatorInfo
} from '../types'
import { createTranslate, type Service, type Translate } from './common'
import { createDeepL, deeplKey } from './deepl'
import { createGoogle } from './google'
import { serviceCode, targetsOf } from './languages'
import { createMyMemory } from './mymemory'

const info = (
  id: TranslatorId,
  name: string,
  company: string,
  needsKey = false
): TranslatorInfo => ({ id, name, company, needsKey, targets: targetsOf(id) })

export const TRANSLATORS: readonly TranslatorInfo[] = [
  info('google', 'Google Translate', 'Google'),
  info('mymemory', 'MyMemory', 'Translated'),
  info('deepl', 'DeepL', 'DeepL', true)
]

const CREATE: Readonly<Record<TranslatorId, () => Service>> = {
  google: createGoogle,
  mymemory: createMyMemory,
  deepl: createDeepL
}

/** Each is made when it is first used, and keeps its queue, its pauses and its token. */
const made = new Map<TranslatorId, Translate>()

function translatorFor(id: TranslatorId): Translate {
  let translate = made.get(id)
  if (!translate) {
    translate = createTranslate(CREATE[id]())
    made.set(id, translate)
  }
  return translate
}

/**
 * The translations of `texts` into `target`, in the same order, each translated on its own. Blank
 * texts are returned as they are. Fails with a TranslationError, or with the signal's own error
 * when it is aborted.
 */
export async function translateTexts(
  id: TranslatorId,
  texts: string[],
  target: string,
  options: TranslateOptions = {}
): Promise<string[]> {
  options.signal?.throwIfAborted()
  const out = [...texts]
  const todo = out.flatMap((text, i) => (text.trim() ? [i] : []))
  if (todo.length === 0) return out
  if (!Object.hasOwn(CREATE, id)) throw new TranslationError('internal', 'No such translator')
  const to = serviceCode(id, target)
  if (to === undefined) {
    throw new TranslationError('language', 'This translator cannot write this language')
  }
  if (id === 'deepl') deeplKey(options.key) // said now, not after waiting for a turn
  const answers = await translatorFor(id)(
    todo.map((i) => out[i]),
    to,
    options
  )
  todo.forEach((i, n) => {
    out[i] = answers[n]
  })
  return out
}

/** Forgets every pause, token and queue. For the tests. */
export function resetTranslators(): void {
  made.clear()
}
