// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * What Yomi's windows and its main process say to each other about the translation. Types only.
 */
import type { ReadPage, TranslationErrorCode, TranslatorId, TranslatorInfo } from './types'

export interface TranslationSettings {
  enabled: boolean
  /** The language to translate into ('ar', 'en'…). */
  target: string
  translator: TranslatorId
  /** Translate sound effects too. */
  sounds: boolean
  /** Translate the next pages before they are reached. */
  ahead: boolean
  /** The same when the computer is on battery. */
  aheadOnBattery: boolean
}

/** What the reader chose for one series. Missing: the same as everywhere else. */
export interface SeriesTranslation {
  /** 'auto' leaves out chapters that are already in the language. */
  mode?: 'auto' | 'always' | 'never'
  target?: string
}

/** How far the download of the reading models is, in bytes. */
export interface TranslationInstall {
  done: number
  total: number
}
export type TranslationInstallResult = 'done' | 'cancelled' | 'failed'

export interface TranslationStatus {
  /** False on the website, and where the reading models or the runtime are missing: `error` says which. */
  available: boolean
  error: TranslationErrorCode | null
  settings: TranslationSettings
  translators: readonly TranslatorInfo[]
  /** The translators whose key is saved. The keys themselves are never sent to a window. */
  keys: TranslatorId[]
  /** Size of the saved translations, in bytes. */
  saved: number
  /** Size of the reading models, in bytes, and how far their download is (null: there is none now). */
  installSize: number
  install: TranslationInstall | null
  /** Where Microsoft offers the Visual C++ runtime for this computer. */
  runtimeUrl: string
}

/** A chapter open in a window. */
export interface TranslationSession {
  /** Made by the window: a new one for each chapter that is opened. */
  id: string
  /** The series (Yomi's seriesKey()), for its own settings. */
  series: string
  /** The language of the site the pages really come from; null when it is not known. */
  language: string | null
  /** The pages (mr-img:// addresses), in reading order. */
  pages: string[]
  /** The first pages of the next chapter, once Yomi knows them. Sending the session again updates this. */
  nextChapter: string[]
}

/** Where the reader is. At most 4 a second. */
export interface TranslationView {
  session: string
  /** Pages on screen now (places in `pages`). */
  visible: number[]
  /** How far down the first visible page the middle of the screen is (0 to 1, of the whole picture). */
  focus: number
  /** Pages whose picture has loaded, of this chapter or the next: others are not asked for. */
  loaded: string[]
  /** How long the reader is expected to take on each of `pages`, in seconds, in the same order. */
  readSeconds: number[]
  longStrips: boolean
  /** False while the reader has hidden the translation, or the window is hidden. */
  active: boolean
}

/** A page as it is drawn: what was read, and its translation. */
export interface TranslatedPage extends ReadPage {
  /** The language of the translations. */
  target: string
  /** One for each bubble, in the same order. null: not translated (yet), so the original stays. */
  translations: (string | null)[]
}

export type TranslationState =
  | 'off' // disabled, hidden, or not for this series
  | 'same-language' // the chapter is in this language already
  | 'working'
  | 'idle' // everything close by is ready
  | 'waiting' // refused for now: it tries again after `retryIn` seconds
  | 'error'

/** Sent only to the window that opened the session. A window ignores a revision older than the last it has seen. */
export type TranslationUpdate =
  | {
      type: 'page'
      session: string
      /** Goes up when the language, the translator or `sounds` changes. */
      revision: number
      src: string
      /** null: nothing to draw on this page. */
      page: TranslatedPage | null
      /** More of it is still to come. */
      partial: boolean
    }
  | {
      type: 'state'
      session: string
      revision: number
      state: TranslationState
      error: TranslationErrorCode | null
      retryIn: number | null
    }

/** On window.api (preload). The website has its own, which says it is not available. */
export interface TranslationApi {
  translationStatus(): Promise<TranslationStatus>
  translationSettingsSet(patch: Partial<TranslationSettings>): Promise<TranslationSettings>
  /** Saves the reader's key for a translator; '' removes it. False when it cannot be kept encrypted. */
  translationKeySet(translator: TranslatorId, key: string): Promise<boolean>
  translationSeriesGet(series: string): Promise<SeriesTranslation>
  translationSeriesSet(series: string, choice: SeriesTranslation): Promise<void>
  /** Downloads the reading models. Only when the reader asks for it. */
  translationInstall(): Promise<TranslationInstallResult>
  translationInstallCancel(): void
  /** How far the download is, in every window; null when it ends. */
  onTranslationInstall(cb: (progress: TranslationInstall | null) => void): () => void
  /** Looks again for what was missing (the reader may have installed it). */
  translationRecheck(): Promise<void>
  /** Opens the folder with the licences. */
  translationLicences(): Promise<void>
  /** Deletes the saved translations. */
  translationClear(): Promise<void>
  /** The reader opened a series page: gets ready to read. */
  translationWarm(series: string): void
  translationOpen(session: TranslationSession): void
  translationView(view: TranslationView): void
  translationClose(session: string): void
  /** The reader asked to try again after an error. */
  translationRetry(session: string): void
  onTranslation(cb: (update: TranslationUpdate) => void): () => void
}
