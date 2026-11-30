// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Checks everything that comes from outside the main process: what the windows send, what the
 * reading process answers, and what is read from the disk. Plain functions only (no Electron), so
 * the tests can import this file.
 */
import type {
  SeriesTranslation,
  TranslationSession,
  TranslationSettings,
  TranslationView
} from '../../core/translation/api'
import { MAX_AHEAD_PAGES } from '../../core/translation/queue'
import { TRANSLATORS } from '../../core/translation/translators/index'
import type {
  Bubble,
  ReadPage,
  Rect,
  Rgb,
  ShapeRow,
  TranslatorId
} from '../../core/translation/types'

export const MAX_PAGES = 500
export const MAX_ADDRESS = 8 * 1024
export const MAX_BUBBLES = 500
export const MAX_TEXT = 2000
/** A series' name, or its address. */
const MAX_SERIES = 2048
const MAX_ID = 200
const MAX_PARTS = 500 // of one bubble: boxes to paint over, or rows of its shape
const MAX_READ_SECONDS = 600

const LANGUAGES = new Set(TRANSLATORS.flatMap((t) => t.targets))

export const isFields = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isText = (v: unknown, longest: number): v is string =>
  typeof v === 'string' && v.length <= longest
const between = (v: number, least: number, most: number): number =>
  Math.min(Math.max(v, least), most)

// ---- settings ---------------------------------------------------------------------

export const isTranslator = (v: unknown): v is TranslatorId => TRANSLATORS.some((t) => t.id === v)
export const isTarget = (v: unknown): v is string => typeof v === 'string' && LANGUAGES.has(v)

/** The translation settings in `raw` that make sense. Anything else is left out. */
export function checkSettings(raw: unknown): Partial<TranslationSettings> {
  const out: Partial<TranslationSettings> = {}
  if (!isFields(raw)) return out
  for (const name of ['enabled', 'sounds', 'ahead', 'aheadOnBattery'] as const) {
    const value = raw[name]
    if (typeof value === 'boolean') out[name] = value
  }
  if (isTarget(raw.target)) out.target = raw.target
  if (isTranslator(raw.translator)) out.translator = raw.translator
  return out
}

/** What was saved, and for the rest the defaults: off, and into the language Yomi is shown in. */
export function settingsFrom(saved: unknown, appLanguage: string | undefined): TranslationSettings {
  return {
    enabled: false,
    target: isTarget(appLanguage) ? appLanguage : 'en',
    translator: 'google',
    sounds: false,
    ahead: true,
    aheadOnBattery: false,
    ...checkSettings(saved)
  }
}

/** For Yomi's 'settings-set', which takes any field: the translation has its own, checked way. */
export function withoutTranslation<T extends object>(patch: T): T {
  const out = { ...patch } as T & { translation?: unknown }
  delete out.translation
  return out
}

export const isSeries = (v: unknown): v is string => isText(v, MAX_SERIES) && v !== ''

/** A series' own choices; {} when there are none. */
export function checkSeries(raw: unknown): SeriesTranslation {
  const out: SeriesTranslation = {}
  if (!isFields(raw)) return out
  if (raw.mode === 'auto' || raw.mode === 'always' || raw.mode === 'never') out.mode = raw.mode
  if (isTarget(raw.target)) out.target = raw.target
  return out
}

// ---- what the windows send --------------------------------------------------------

export const isSessionId = (v: unknown): v is string => isText(v, MAX_ID) && v !== ''

const isAddress = (v: unknown): v is string => isText(v, MAX_ADDRESS) && v.startsWith('mr-img://')

/** The first `most` addresses, or null when one of them is not one of Yomi's pictures. */
function addresses(raw: unknown, most: number): string[] | null {
  if (!Array.isArray(raw)) return null
  const list: unknown[] = raw.slice(0, most)
  return list.every(isAddress) ? list : null
}

export function checkSession(raw: unknown): TranslationSession | null {
  if (!isFields(raw) || !isSessionId(raw.id) || !isSeries(raw.series)) return null
  const pages = addresses(raw.pages, MAX_PAGES)
  const nextChapter = addresses(raw.nextChapter, MAX_AHEAD_PAGES)
  if (!pages || !nextChapter) return null
  // (anything else a site is marked with, like 'multi', says nothing)
  const language =
    isText(raw.language, 20) && /^[a-z]{2,3}([-_]|$)/i.test(raw.language) && raw.language !== 'all'
      ? raw.language
      : null
  return { id: raw.id, series: raw.series, language, pages, nextChapter }
}

export function checkView(raw: unknown): TranslationView | null {
  if (!isFields(raw) || !isSessionId(raw.session) || !isNumber(raw.focus)) return null
  if (!Array.isArray(raw.visible) || !Array.isArray(raw.readSeconds)) return null
  const visible: unknown[] = raw.visible.slice(0, MAX_PAGES)
  const readSeconds: unknown[] = raw.readSeconds.slice(0, MAX_PAGES)
  const loaded = addresses(raw.loaded, MAX_PAGES + MAX_AHEAD_PAGES)
  if (!loaded || !readSeconds.every(isNumber)) return null
  if (!visible.every((v): v is number => isNumber(v) && Number.isInteger(v) && v >= 0)) return null
  return {
    session: raw.session,
    visible,
    focus: between(raw.focus, 0, 1),
    loaded,
    readSeconds: readSeconds.map((s) => between(s, 0, MAX_READ_SECONDS)),
    longStrips: raw.longStrips === true,
    active: raw.active === true
  }
}

// ---- pages that have been read ----------------------------------------------------

/** A share of the page. What is at its edge can reach a little outside. */
const isShare = (v: unknown): v is number => isNumber(v) && v >= -0.5 && v <= 1.5
const isShares = (v: unknown, count: number): boolean =>
  Array.isArray(v) && v.length === count && v.every(isShare)
const isRect = (v: unknown): v is Rect => isShares(v, 4)
const isRow = (v: unknown): v is ShapeRow => isShares(v, 3)
const isRgb = (v: unknown): v is Rgb =>
  Array.isArray(v) && v.length === 3 && v.every((c) => isNumber(c) && c >= 0 && c <= 255)
const isSide = (v: unknown): v is number => isNumber(v) && Number.isInteger(v) && v > 0

function checkBubble(raw: unknown): Bubble | null {
  if (!isFields(raw)) return null
  const { kind, box, erase, shape, size, background, colour, text } = raw
  if (kind !== 'speech' && kind !== 'sound') return null
  if (!isRect(box) || !isShare(size) || !isRgb(background) || !isRgb(colour)) return null
  if (!Array.isArray(erase) || erase.length > MAX_PARTS || !erase.every(isRect)) return null
  if (!Array.isArray(shape) || shape.length > MAX_PARTS || !shape.every(isRow)) return null
  if (!isText(text, MAX_TEXT)) return null
  return { kind, box, erase, shape, size, background, colour, text }
}

/** The page with only the fields we know, or null when any of it makes no sense. */
export function checkPage(raw: unknown): ReadPage | null {
  if (!isFields(raw) || !isSide(raw.width) || !isSide(raw.height)) return null
  if (!Array.isArray(raw.bubbles) || raw.bubbles.length > MAX_BUBBLES) return null
  const bubbles: Bubble[] = []
  for (const one of raw.bubbles) {
    const bubble = checkBubble(one)
    if (!bubble) return null
    bubbles.push(bubble)
  }
  return { width: raw.width, height: raw.height, bubbles }
}
