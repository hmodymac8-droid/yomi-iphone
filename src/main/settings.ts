import { app } from 'electron'
import { join } from 'path'
import type { TranslationSettings } from '../core/translation/api'
import { readJson, writeAtomic } from './safefile'

/**
 * Settings from the Settings screen, saved in app-settings.json.
 *
 * showLibrary: show the sites of the Yomi Library (the ready-made sites, titles and genres that come from your Yomi
 * account) on Discover, in search and on the Sites screen. Hiding them keeps everything saved; showing them again
 * brings them straight back.
 */
export interface AppSettings {
  showLibrary: boolean
  /** Public AniList OAuth client id (not a secret). Empty means Tracking is not set up yet. */
  anilistClientId?: string
  /** Ask AniList for recommendations (sends titles you read to AniList; no account). Missing means on. */
  recommendations?: boolean
  /** Show "Playing Yomi" on your Discord profile. Missing means on. */
  discord?: boolean
  /** On Discord, also show the series and chapter you are reading. Missing means on. */
  discordDetails?: boolean
  /** MyAnimeList scores on series pages and its top lists on Discover (sends titles you open). Missing means on. */
  myanimelist?: boolean
  /** Check every site once a day in the background. Missing means on. */
  siteWatch?: boolean
  /** The app's language. Missing means English. */
  language?: 'en' | 'ar'
  /** What you chose for the translation of pages (see main/translation). Missing means off. */
  translation?: Partial<TranslationSettings>
}

const DEFAULTS: AppSettings = { showLibrary: true }
const file = (): string => join(app.getPath('userData'), 'app-settings.json')
let cache: AppSettings | null = null
let version = 0

export function getSettings(): AppSettings {
  if (!cache) cache = { ...DEFAULTS, ...(readJson<Partial<AppSettings>>(file()) ?? {}) }
  return cache
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  cache = { ...getSettings(), ...patch }
  writeAtomic(file(), JSON.stringify(cache))
  version++
  return cache
}

/** Changes whenever a setting changes (search results that depend on settings are worked out again). */
export function settingsVersion(): number {
  return version
}
