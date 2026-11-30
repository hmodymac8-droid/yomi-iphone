// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * Which languages each translator can write, and what it calls them. Everything else uses our own
 * codes.
 */

import type { TranslatorId } from '../types'

const words = (list: string): string[] => list.trim().split(/\s+/)

/** Our codes. 'ary' is Moroccan Arabic, 'yue' Cantonese, 'jw' Javanese, 'nn' Norwegian Nynorsk. */
export const LANGUAGES: readonly string[] = words(`
  ar ary en fr de es it pt ru tr fa ur hi bn zh yue ja ko id ms th vi tl nl pl uk sv no nn da fi
  el he cs sk sl ro hu bg sr hr bs mk sq lt lv et be is ca gl eu cy mt lb af sw am so ha yo ln sn
  mg ta te ml kn mr gu pa ne si as sd ps km lo my ka hy az kk uz tg tk mn tt ba jw su mi ht yi fo
  oc bo sa
`)

interface Table {
  /** Our code, then the service's, where they differ. */
  renamed: Readonly<Record<string, string>>
  /** Our languages it cannot write. */
  missing?: readonly string[]
  /** For a service that knows few languages: the only ones of ours it can write. */
  only?: readonly string[]
}

const TABLES: Readonly<Record<TranslatorId, Table>> = {
  google: {
    renamed: { ary: 'ar', zh: 'zh-CN', yue: 'zh-TW', he: 'iw', nn: 'no' },
    // Lens asks for Russian instead of Bashkir. A list of languages must not promise that
    missing: ['ba']
  },
  mymemory: {
    renamed: { ary: 'ar', zh: 'zh-CN', yue: 'zh-TW', jw: 'jv' }
  },
  deepl: {
    // DeepL wants a country for English and Portuguese
    renamed: {
      ary: 'AR',
      en: 'EN-US',
      pt: 'PT-BR',
      zh: 'ZH-HANS',
      yue: 'ZH-HANT',
      no: 'NB',
      nn: 'NB'
    },
    // The languages every DeepL key has had for long. It has been adding more: add them here once
    // tried
    only: words(`
      ar ary en fr de es it pt ru tr zh yue ja ko id th vi nl pl uk sv no nn da fi el he cs sk sl
      ro hu bg lt lv et
    `)
  }
}

/** The languages a translator can write, in our codes. */
export function targetsOf(id: TranslatorId): readonly string[] {
  const { missing, only } = TABLES[id]
  return LANGUAGES.filter((code) => (only ? only.includes(code) : !missing?.includes(code)))
}

/** What a translator calls our language `code`, or undefined when it cannot write it. */
export function serviceCode(id: TranslatorId, code: string): string | undefined {
  if (!targetsOf(id).includes(code)) return undefined
  return TABLES[id].renamed[code] ?? (id === 'deepl' ? code.toUpperCase() : code)
}
