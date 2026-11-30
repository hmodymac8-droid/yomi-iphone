// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Is a chapter in the reader's language already? When that is not sure, it is translated.
 */

/** Fewer letters than this say nothing about the language of a page. */
const ENOUGH = 10

/** 'pt-br' and 'pt' are the same language. */
export function sameLanguage(a: string, b: string): boolean {
  const name = (code: string): string => code.toLowerCase().split(/[-_]/)[0]
  return name(a) === name(b)
}

/**
 * The languages that can be told by their letters alone. (Latin letters are used by hundreds, and
 * Arabic letters are Persian's and Urdu's too.)
 */
export const TOLD_BY_LETTERS: readonly string[] = ['ja', 'ko']

/** 'ko' or 'ja' when nearly all of the text is certainly in it. null: too little text to say. */
export function languageOf(texts: string[]): 'ko' | 'ja' | 'other' | null {
  const text = texts.join('')
  const count = (letters: RegExp): number => text.match(letters)?.length ?? 0
  const all = count(/\p{L}/gu)
  if (all < ENOUGH) return null
  if (count(/\p{Script=Hangul}/gu) >= all * 0.8) return 'ko'
  // Japanese has Chinese characters too, but Chinese has no kana
  const kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)
  if (kana >= all * 0.2 && kana + count(/\p{Script=Han}/gu) >= all * 0.8) return 'ja'
  return 'other'
}
