// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import { useState } from 'react'
import type { SeriesTranslation, TranslationStatus } from '../../../core/translation/api'
import { t } from '../i18n'
import type { Progress } from '../translationStore'
import {
  byName,
  canRetry,
  errorText,
  languageName,
  needsSettings,
  progressText
} from '../translationText'
import { useTranslationProgress, type ChapterTranslation } from '../useChapterTranslation'
import { Icon } from './Icon'

/** What the reader should know now. */
function nowText({ status, enabled, hidden }: ChapterTranslation, progress: Progress): string {
  if (status && !status.available) return t("Translation isn't available.")
  if (!enabled) return t('Translation is off.')
  return hidden ? t('The translation is hidden.') : progressText(progress)
}

function lookOf({ state }: Progress): 'off' | 'working' | 'waiting' | 'error' {
  if (state === 'waiting' || state === 'error') return state
  return state === 'off' || state === 'same-language' ? 'off' : 'working'
}

/** Hides and shows the translation (T). While it is not turned on, it opens its settings. */
export function TranslationButton({
  translation,
  onClick
}: {
  translation: ChapterTranslation
  onClick: () => void
}): React.JSX.Element | null {
  const progress = useTranslationProgress()
  const { status, enabled, hidden } = translation
  if (!status) return null
  const look = enabled && !hidden ? lookOf(progress) : 'off'
  return (
    <button
      className={`iconbtn trbtn ${look}${look === 'off' ? '' : ' on'}`}
      onClick={onClick}
      title={`${t('Translation (T)')} · ${nowText(translation, progress)}`}
      aria-label={t('Translation')}
      aria-pressed={enabled && !hidden}
    >
      <Icon name="translate" />
    </button>
  )
}

interface PartProps {
  translation: ChapterTranslation
  onSettings: () => void
}

/** The button that can help with what went wrong, if there is one. */
function Help({
  translation,
  onSettings,
  progress: { error }
}: PartProps & { progress: Progress }): React.JSX.Element | null {
  if (error && canRetry(error))
    return (
      <button className="mini" onClick={translation.retry}>
        {t('Try again')}
      </button>
    )
  if (error && needsSettings(error))
    return (
      <button className="mini" onClick={onSettings}>
        {t('Translation settings')}
      </button>
    )
  return null
}

/** Says why pages are not being translated, and offers what can help. */
export function TranslationNote(props: PartProps): React.JSX.Element | null {
  const progress = useTranslationProgress()
  const { enabled, hidden } = props.translation
  const { state, error, retryAt } = progress
  if (!enabled || hidden || (state !== 'error' && state !== 'waiting')) return null
  return <Note key={`${state} ${error} ${retryAt}`} {...props} progress={progress} />
}

const isShort = ({ state, retryAt }: Progress): boolean =>
  state === 'waiting' && retryAt !== null && retryAt - Date.now() < 60_000

function Note({ progress, ...props }: PartProps & { progress: Progress }): React.ReactNode {
  // (a short wait is not worth a note; the button shows it)
  const [closed, setClosed] = useState(() => isShort(progress))
  if (closed) return null
  return (
    <div className="trnote" role="status">
      <p>{progressText(progress)}</p>
      <Help {...props} progress={progress} />
      <button className="mini" onClick={() => setClosed(true)}>
        {t('Close')}
      </button>
    </div>
  )
}

/** The translation's part of the reading settings. */
export function TranslationMenu({ translation, onSettings }: PartProps): React.JSX.Element | null {
  const progress = useTranslationProgress()
  const { status, enabled, hidden, choice, setChoice } = translation
  if (!status) return null
  const { available, error, settings } = status
  return (
    <>
      <div className="sub">{t('Translation')}</div>
      <button onClick={onSettings}>
        {t('Translation settings')} <b>{available && settings.enabled ? t('On') : t('Off')}</b>
      </button>
      {available && settings.enabled && (
        // (keys pressed in its list are not for the reader)
        <div onKeyDown={(e) => e.target instanceof HTMLSelectElement && e.stopPropagation()}>
          <SeriesChoice status={status} choice={choice} onChange={setChoice} />
        </div>
      )}
      {(!available || settings.enabled) && (
        <div className="trstate">
          {!available && error ? errorText(error) : nowText(translation, progress)}
          {enabled && !hidden && (
            <Help translation={translation} onSettings={onSettings} progress={progress} />
          )}
        </div>
      )}
    </>
  )
}

/** Whether this series is translated, and into what. */
export function SeriesChoice({
  status: { settings, translators },
  choice,
  onChange
}: {
  status: TranslationStatus
  choice: SeriesTranslation
  onChange: (choice: SeriesTranslation) => void
}): React.JSX.Element {
  const mode = choice.mode ?? 'auto'
  const translator = translators.find((x) => x.id === settings.translator)
  const targets = translator?.targets ?? []
  const names = { auto: t('Automatic'), always: t('Always'), never: t('Never') }
  return (
    <div className="rgroup trseries">
      <div className="rlabel">{t('Translate this series')}</div>
      <div className="rseg">
        {(['auto', 'always', 'never'] as const).map((m) => (
          <button
            key={m}
            className={mode === m ? 'on' : ''}
            aria-pressed={mode === m}
            title={
              m === 'auto' ? t('Leaves out chapters that are already in your language') : undefined
            }
            onClick={() => onChange({ ...choice, mode: m })}
          >
            {names[m]}
          </button>
        ))}
      </div>
      <label className="rlabel" htmlFor="trseries-language">
        {t('Language for this series')}
      </label>
      <select
        id="trseries-language"
        value={choice.target ?? ''}
        onChange={(e) => onChange({ ...choice, target: e.target.value || undefined })}
      >
        <option value="">
          {t('Same as other series ({language})', { language: languageName(settings.target) })}
        </option>
        {choice.target && !targets.includes(choice.target) && (
          <option value={choice.target} disabled>
            {t('{language} (not in {translator})', {
              language: languageName(choice.target),
              translator: translator?.name ?? ''
            })}
          </option>
        )}
        {byName(targets).map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
    </div>
  )
}
