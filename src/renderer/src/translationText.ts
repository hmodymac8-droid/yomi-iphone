// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * What the translation says on screen: always Yomi's own words, never a text that came from outside.
 */
import type { TranslationErrorCode } from '../../core/translation/types'
import { currentLang, t } from './i18n'
import type { Progress } from './translationStore'

export function errorText(code: TranslationErrorCode): string {
  switch (code) {
    case 'key':
      return t('This translator needs your own key, or the saved one was not accepted.')
    case 'language':
      return t("This translator can't translate into the language you chose.")
    case 'limit':
      return t("The translator can't take more text for now.")
    case 'network':
      return t("Couldn't reach the translator.")
    case 'service':
      return t("The translator's answer makes no sense.")
    case 'models':
      return t(
        'The files that read the pages are missing or damaged. Download them in its settings.'
      )
    case 'runtime':
      return t("Yomi can't start what reads the pages. It needs Visual C++ from Microsoft.")
    case 'bad-image':
      return t("This page's picture can't be read.")
    case 'too-large':
      return t("This page's picture is too large to translate.")
    default:
      return t('Translation stopped working.')
  }
}

/** Trying again can help. Not with a limit: it ends by itself, and asking sooner can make it longer. */
export const canRetry = (code: TranslationErrorCode): boolean =>
  code === 'network' || code === 'service' || code === 'internal'

/** Something has to be chosen or typed in the settings first. */
export const needsSettings = (code: TranslationErrorCode): boolean =>
  code === 'key' || code === 'language' || code === 'models' || code === 'runtime'

function whenText(at: number): string {
  const wait = at - Date.now()
  if (wait < 60_000) return t('It tries again by itself in a moment.')
  const time = new Date(at).toLocaleString(currentLang() === 'ar' ? 'ar-EG-u-nu-latn' : [], {
    ...(wait > 12 * 3600_000 ? { weekday: 'long' } : {}),
    hour: 'numeric',
    minute: '2-digit'
  })
  return t('It tries again by itself: {time}.', { time })
}

/** How the translation is getting on, while it is on and not hidden. */
export function progressText({ state, error, retryAt }: Progress): string {
  switch (state) {
    case 'working':
      return t('Translating…')
    case 'idle':
      return t('The pages near you are ready.')
    case 'same-language':
      return t('This chapter is already in your language.')
    case 'waiting':
      return [error && errorText(error), retryAt !== null && whenText(retryAt)]
        .filter(Boolean)
        .join(' ')
    case 'error':
      return errorText(error ?? 'internal')
    default:
      return t('Translation is off.')
  }
}

let names: Intl.DisplayNames | undefined

/** A language's name, in the language Yomi is shown in. */
export function languageName(code: string): string {
  try {
    names ??= new Intl.DisplayNames([currentLang()], { type: 'language' })
    return names.of(code) ?? code
  } catch {
    return code
  }
}

export function byName(codes: readonly string[]): { code: string; name: string }[] {
  return codes
    .map((code) => ({ code, name: languageName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, currentLang()))
}
