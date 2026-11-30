// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type {
  SeriesTranslation,
  TranslationInstallResult,
  TranslationSettings,
  TranslationStatus
} from '../../../core/translation/api'
import type { TranslatorInfo } from '../../../core/translation/types'
import { t } from '../i18n'
import { byName, errorText, languageName } from '../translationText'
import { Icon } from './Icon'
import { SeriesChoice } from './TranslationControls'

const LENS = 'https://github.com/mPhpMaster/echo-sub-lens'

// ---- who receives the text --------------------------------------------------------

/** The translator the reader last agreed to send text to. */
const AGREED = 'translation.agreed'
function agreedTo(): string | null {
  try {
    return localStorage.getItem(AGREED)
  } catch {
    return null
  }
}
function agree(translator: string): void {
  try {
    localStorage.setItem(AGREED, translator)
  } catch {
    /* not remembered: it is asked again */
  }
}

// ---- parts ------------------------------------------------------------------------

function Modal({
  title,
  className,
  onClose,
  children
}: {
  title: string
  className: string
  onClose: () => void
  children: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const heading = useId()
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    box.current?.focus()
    return () => before?.focus()
  }, [])
  const onKeyDown = (e: React.KeyboardEvent): void => {
    // Keys pressed here are not for the screen behind (T, arrows, Ctrl+P…)
    e.stopPropagation()
    if (e.key === 'Escape') onClose()
    if (e.key !== 'Tab' || !box.current) return
    // Tab stays inside
    const all = box.current.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]'
    )
    const [first, last] = [all[0], all[all.length - 1]]
    const at = document.activeElement
    if (e.shiftKey ? at === first || at === box.current : at === last) {
      e.preventDefault()
      ;(e.shiftKey ? last : first)?.focus()
    }
  }
  return (
    <div
      className="modalback"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        tabIndex={-1}
        ref={box}
      >
        <h2 id={heading}>{title}</h2>
        {children}
      </div>
    </div>
  )
}

function Switch({
  label,
  checked,
  disabled,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
}): React.JSX.Element {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="track" aria-hidden="true" />
      <span>{label}</span>
    </label>
  )
}

function LanguageField({
  targets,
  value,
  onChange
}: {
  targets: readonly string[]
  /** '' when none is chosen yet. */
  value: string
  onChange: (target: string) => void
}): React.JSX.Element {
  return (
    <label className="setfieldwrap">
      <span>{t('Translate into')}</span>
      <select className="setfield" value={value} onChange={(e) => onChange(e.target.value)}>
        {!targets.includes(value) && (
          <option value={value} disabled>
            {value ? languageName(value) : t('Choose a language')}
          </option>
        )}
        {byName(targets).map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * Says who will receive the text, before anything is sent to them. When the new translator doesn't have the reader's
 * language, the reader also chooses another one, or keeps the translator.
 */
function Notice({
  translator,
  target,
  turnOn,
  onAgree,
  onClose
}: {
  translator: TranslatorInfo
  target: string
  /** Agreeing also turns translation on. */
  turnOn: boolean
  onAgree: (patch: Partial<TranslationSettings>) => void
  onClose: () => void
}): React.JSX.Element {
  const known = translator.targets.includes(target)
  const [other, setOther] = useState('')
  const { id, name } = translator
  // ("Translated" alone would not say who that is)
  const company = name.includes(translator.company)
    ? translator.company
    : `${translator.company} (${name})`
  return (
    <Modal
      title={t('Use {translator}?', { translator: name })}
      className="trnotice"
      onClose={onClose}
    >
      <p>
        {t(
          'Yomi reads the text in the pages on this PC. The pictures stay on this PC: only the text is sent to {company}, to be translated. That includes pages Yomi gets ready before you reach them.',
          { company }
        )}
      </p>
      {!known && (
        <>
          <p>
            {t(
              "{translator} can't translate into {language}. Choose another language, or cancel to keep your settings as they are.",
              { translator: name, language: languageName(target) }
            )}
          </p>
          <LanguageField targets={translator.targets} value={other} onChange={setOther} />
        </>
      )}
      <div className="modalact">
        <button className="secondary" onClick={onClose}>
          {t('Cancel')}
        </button>
        <button
          className="primary"
          disabled={!known && !other}
          onClick={() => {
            agree(id)
            onAgree({
              translator: id,
              ...(known ? {} : { target: other }),
              ...(turnOn ? { enabled: true } : {})
            })
          }}
        >
          {turnOn ? t('Agree and turn on') : t('Agree')}
        </button>
      </div>
    </Modal>
  )
}

/** The reader's own key. It can be saved and removed, never read back. */
function KeyField({
  translator,
  saved,
  onSaved
}: {
  translator: TranslatorInfo
  saved: boolean
  onSaved: () => void
}): React.JSX.Element {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = async (next: string): Promise<void> => {
    setBusy(true)
    const ok = await window.api.translationKeySet(translator.id, next).catch(() => false)
    setBusy(false)
    setFailed(!ok)
    if (ok) setKey('')
    onSaved()
  }
  return (
    <>
      <label className="setfieldwrap">
        <span>{t('Your {translator} key', { translator: translator.name })}</span>
        <input
          className="setfield"
          type="password"
          dir="ltr"
          autoComplete="off"
          spellCheck={false}
          value={key}
          disabled={busy}
          placeholder={saved ? t('A new key') : ''}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <div className="trrow">
        <button
          className="mini"
          disabled={busy || !key.trim()}
          onClick={() => void save(key.trim())}
        >
          {t('Save the key')}
        </button>
        {saved && (
          <button className="mini" disabled={busy} onClick={() => void save('')}>
            {t('Remove the key')}
          </button>
        )}
        <span className="sub" role="status">
          {saved ? t('A key is saved.') : t('No key is saved. Translation needs one.')}
        </span>
      </div>
      {failed && (
        <p className="sub" role="alert">
          {t("Windows can't keep the key safe on this PC, so it was not saved.")}
        </p>
      )}
    </>
  )
}

/** Always shown: whose method the translation is based on. */
function Credit(): React.JSX.Element {
  const text = t('Manga translation based on the method of EchoSub Lens by Mohammad Al-Safadi')
  return (
    <p className="sub">
      {/* (only the main window opens links in the browser) */}
      {window.api.isMini ? (
        <>
          {text} (<bdi>{LENS.replace('https://', '')}</bdi>)
        </>
      ) : (
        <a className="trcredit" href={LENS} target="_blank" rel="noreferrer">
          {text}
        </a>
      )}{' '}
      <button className="mini" onClick={() => void window.api.translationLicences()}>
        {t('Licences')}
      </button>
    </p>
  )
}

// ---- the settings -----------------------------------------------------------------

interface Options {
  status: TranslationStatus | null
  save: (patch: Partial<TranslationSettings>) => void
  load: () => void
  /** Asks first, when the reader has not agreed to this translator yet. */
  turn: (on: boolean) => void
  choose: (translator: TranslatorInfo) => void
  notice: ReactNode
}

function useOptions(onChange?: () => void): Options {
  const [status, setStatus] = useState<TranslationStatus | null>(null)
  const [asking, setAsking] = useState<{ translator: TranslatorInfo; turnOn: boolean } | null>(null)
  const changed = useRef(onChange)
  useEffect(() => {
    changed.current = onChange
  })
  const load = (): void => {
    void window.api.translationStatus().then(setStatus, () => undefined)
  }
  useEffect(load, [])
  useEffect(
    () =>
      window.api.onTranslationInstall((install) => {
        if (install) setStatus((s) => s && { ...s, install })
        else {
          load()
          changed.current?.()
        }
      }),
    []
  )
  // (what was really saved is shown, also when something could not be)
  const save = (patch: Partial<TranslationSettings>): void => {
    void window.api
      .translationSettingsSet(patch)
      .catch(() => undefined)
      .then(() => {
        load()
        onChange?.()
      })
  }
  const turn = (on: boolean): void => {
    const translator = status?.translators.find((x) => x.id === status.settings.translator)
    if (on && translator && agreedTo() !== translator.id) setAsking({ translator, turnOn: true })
    else save({ enabled: on })
  }
  const notice = asking && status && (
    <Notice
      {...asking}
      target={status.settings.target}
      onAgree={(patch) => {
        setAsking(null)
        save(patch)
      }}
      onClose={() => setAsking(null)}
    />
  )
  return {
    status,
    save,
    load: () => {
      load()
      onChange?.()
    },
    turn,
    choose: (translator) => setAsking({ translator, turnOn: false }),
    notice
  }
}

function MainSwitch({ status, turn }: Options): React.JSX.Element {
  return (
    <Switch
      label={t('Translate while I read')}
      checked={!!status?.available && status.settings.enabled}
      disabled={!status?.available}
      onChange={turn}
    />
  )
}

const megabytes = (bytes: number): string => t('{n} MB', { n: (bytes / 1024 / 1024).toFixed(1) })

/** Downloads the files that read the pages, once the reader asks for it. */
function Download({ status, load }: Options & { status: TranslationStatus }): React.JSX.Element {
  const [result, setResult] = useState<TranslationInstallResult | null>(null)
  const [starting, setStarting] = useState(false)
  const { install, installSize } = status
  const busy = starting || install !== null
  const start = (): void => {
    setResult(null)
    setStarting(true)
    void window.api
      .translationInstall()
      .catch((): TranslationInstallResult => 'failed')
      .then((how) => {
        setStarting(false)
        setResult(how)
        load()
      })
  }
  const percent = install ? Math.floor((install.done / install.total) * 100) : 0
  return (
    <div className="troptions">
      <p>
        {t(
          'To read pages on this PC, Yomi needs some files ({size}). They are downloaded once, then translation can be turned on.',
          { size: megabytes(installSize) }
        )}
      </p>
      {busy && (
        <div
          className="trbar"
          role="progressbar"
          aria-label={t('Downloading…')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      <div className="trrow">
        {busy ? (
          <>
            <button className="mini" onClick={() => window.api.translationInstallCancel()}>
              {t('Cancel')}
            </button>
            <span className="sub">
              {t('Downloading…')} {percent}%
            </span>
          </>
        ) : (
          <button className="mini" onClick={start}>
            {t('Download ({size})', { size: megabytes(installSize) })}
          </button>
        )}
      </div>
      {!busy && result === 'failed' && (
        <p className="sub" role="alert">
          {t("The download didn't work. Check your internet and free space, then try again.")}
        </p>
      )}
    </div>
  )
}

/** Where to get what Yomi can't bring itself. */
function Runtime({ status, load }: Options & { status: TranslationStatus }): React.JSX.Element {
  return (
    <div className="troptions">
      <p>
        {t(
          'To read pages, Yomi needs Microsoft Visual C++, which this PC may not have. It is free, from Microsoft. Install it, then press Check again. If it still does not work, restart Yomi.'
        )}
      </p>
      {/* (only the main window opens links in the browser) */}
      {window.api.isMini && <p className="sub">{t("Open the settings in Yomi's main window.")}</p>}
      <div className="trrow">
        {!window.api.isMini && (
          <a className="mini" href={status.runtimeUrl} target="_blank" rel="noreferrer">
            {t('Get it from Microsoft')}
          </a>
        )}
        <button
          className="mini"
          onClick={() => void window.api.translationRecheck().then(load, load)}
        >
          {t('Check again')}
        </button>
      </div>
    </div>
  )
}

function Fields(options: Options): React.JSX.Element | null {
  const { status } = options
  if (status?.error === 'models') return <Download {...options} status={status} />
  if (status?.error === 'runtime') return <Runtime {...options} status={status} />
  return <Choices {...options} />
}

function Choices({ status, save, load, choose }: Options): React.JSX.Element | null {
  if (!status) return null
  if (!status.available)
    return (
      <p className="sub" role="status">
        {t("Translation isn't available.")} {status.error && errorText(status.error)}
      </p>
    )
  const { settings, translators, keys, saved } = status
  const translator = translators.find((x) => x.id === settings.translator)
  return (
    <div className="troptions">
      {translator && (
        <>
          <LanguageField
            targets={translator.targets}
            value={settings.target}
            onChange={(target) => save({ target })}
          />
          {!translator.targets.includes(settings.target) && (
            <p className="sub" role="alert">
              {errorText('language')}
            </p>
          )}
        </>
      )}
      <label className="setfieldwrap">
        <span>{t('Translator')}</span>
        <select
          className="setfield"
          value={settings.translator}
          onChange={(e) => {
            const next = translators.find((x) => x.id === e.target.value)
            if (next) choose(next)
          }}
        >
          {translators.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      {settings.translator === 'mymemory' && (
        <p className="sub">
          {t(
            'MyMemory translates only about 5,000 characters a day for free. That may not be enough for one chapter.'
          )}
        </p>
      )}
      {translator?.needsKey && (
        <KeyField
          key={translator.id}
          translator={translator}
          saved={keys.includes(translator.id)}
          onSaved={load}
        />
      )}
      <Switch
        label={t('Translate sound effects too')}
        checked={settings.sounds}
        onChange={(sounds) => save({ sounds })}
      />
      <Switch
        label={t('Translate the next pages before I reach them')}
        checked={settings.ahead}
        onChange={(ahead) => save({ ahead })}
      />
      <Switch
        label={t('Do that on battery power too')}
        checked={settings.ahead && settings.aheadOnBattery}
        disabled={!settings.ahead}
        onChange={(aheadOnBattery) => save({ aheadOnBattery })}
      />
      <div className="trrow">
        <span className="sub">
          {t('Saved translations: {size}', {
            size: megabytes(saved)
          })}
        </span>
        <button
          className="mini"
          disabled={saved === 0}
          onClick={() => void window.api.translationClear().then(load, load)}
        >
          {t('Clear saved translations')}
        </button>
      </div>
    </div>
  )
}

const about = (): string =>
  t(
    'Shows manga, manhwa and manhua in your language, inside their own speech bubbles. Pages are read on this PC; only their text is sent to the translator you choose. Press T while reading to hide the translation or show it again.'
  )

/** Settings → Translation. */
export function TranslationSetting(): React.JSX.Element {
  const options = useOptions()
  return (
    <section className="setting">
      <div className="settext">
        <h2>{t('Translation')}</h2>
        <p>{about()}</p>
        <Fields {...options} />
        <Credit />
      </div>
      <MainSwitch {...options} />
      {options.notice}
    </section>
  )
}

/** The same over the reader, so the reader keeps their place, with the choice for this series. */
export function TranslationDialog({
  choice,
  onChoice,
  onChange,
  onClose
}: {
  choice: SeriesTranslation
  onChoice: (choice: SeriesTranslation) => void
  /** The settings were changed. */
  onChange: () => void
  onClose: () => void
}): React.JSX.Element {
  const options = useOptions(onChange)
  const { status, notice } = options
  return (
    <>
      <Modal title={t('Translation')} className="trdialog" onClose={onClose}>
        <button
          className="iconbtn"
          onClick={onClose}
          title={t('Close (Esc)')}
          aria-label={t('Close')}
        >
          <Icon name="x" />
        </button>
        <p>{about()}</p>
        <MainSwitch {...options} />
        {status?.available && status.settings.enabled && (
          <SeriesChoice status={status} choice={choice} onChange={onChoice} />
        )}
        <Fields {...options} />
        <Credit />
      </Modal>
      {notice}
    </>
  )
}
