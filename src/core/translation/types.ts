// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * What the parts of the manga translation say to each other. Types and plain functions only: the main process, the
 * worker and the reader all use this file.
 */

/** A rectangle: left, top, width, height. */
export type Rect = [x: number, y: number, w: number, h: number]
export type Rgb = [r: number, g: number, b: number]

/** One row of a speech bubble: how far down the page it is, and where the bubble starts and ends there. */
export type ShapeRow = [y: number, left: number, right: number]

/**
 * The text of one bubble, as it was read. Every number is a share of the page (0 to 1), so it fits the page at any
 * size: x, w, left and right of its width; y and h of its height; `size` of its width.
 */
export interface Bubble {
  /** A sound effect is drawn as a part of the picture (STEP, CLACK). */
  kind: 'speech' | 'sound'
  box: Rect
  /** Where the original letters are: only these are painted over. */
  erase: Rect[]
  /** The shape of the bubble, rows the same distance apart. Empty when the text is drawn on a picture. */
  shape: ShapeRow[]
  /** How large the original is lettered. */
  size: number
  background: Rgb
  /** Black or white, whichever is read better on the background. */
  colour: Rgb
  text: string
}

/** A page that has been read. It is the same whatever the language it is translated into. */
export interface ReadPage {
  width: number
  height: number
  bubbles: Bubble[]
}

/** Changes when pages should be read again (a better reader, other models): part of the key of the saved pages. */
export const READER_VERSION = 'ppocrv6-small+ko-v5/2'

export type TranslatorId = 'google' | 'mymemory' | 'deepl'

/** Why something did not work. The reader shows its own words for each, never text that came from outside. */
export type TranslationErrorCode =
  | 'bad-image'
  | 'too-large'
  | 'language' // this translator cannot write this language
  | 'key' // it needs a key, or the key is wrong
  | 'limit' // too many requests: try again after `retryIn` seconds
  | 'network' // no answer: worth trying again
  | 'service' // it answered something that makes no sense
  | 'models' // the reading models are missing or damaged
  | 'runtime' // what reads the pages can't start: Visual C++ is missing, as far as we know
  | 'internal'

export class TranslationError extends Error {
  readonly code: TranslationErrorCode
  /** Seconds to wait before asking again, when that is known. */
  readonly retryIn?: number
  constructor(code: TranslationErrorCode, message: string = code, retryIn?: number) {
    super(message)
    this.name = 'TranslationError'
    this.code = code
    this.retryIn = retryIn
  }
}

export interface TranslatorInfo {
  id: TranslatorId
  name: string
  /** Who receives the text, as shown to the reader. */
  company: string
  needsKey: boolean
  /** The languages it can translate into (Yomi's codes: 'ar', 'en', 'zh', 'pt'…). */
  targets: readonly string[]
}

export interface TranslateOptions {
  /** The reader's own key, for a translator that needs one. */
  key?: string
  signal?: AbortSignal
  /** What asks the internet (the tests give their own). */
  fetch?: typeof fetch
}

// ---- between the main process and the worker --------------------------------------

export type ToWorker =
  | { type: 'read'; id: number; image: Uint8Array; focus: number }
  | { type: 'focus'; id: number; focus: number }
  | { type: 'cancel'; id: number }

export type FromWorker =
  | { type: 'ready' }
  /** Bubbles found so far. Provisional: `page` replaces all of them. */
  | { type: 'partial'; id: number; page: ReadPage }
  | { type: 'page'; id: number; page: ReadPage }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; code: TranslationErrorCode; message: string }
