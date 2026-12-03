import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AccountApi, AccountError, AccountState, Codes } from '../../../core/accountTypes'
import { ago, num, t } from '../i18n'
import { Icon } from './Icon'

/** Set by the web version (src/web/main.ts). The Windows app has no account. */
const account = (globalThis as { yomiAccount?: AccountApi }).yomiAccount

function useAccount(): AccountState | null {
  const [state, setState] = useState<AccountState | null>(() => account?.state() ?? null)
  useEffect(() => account?.onState(setState), [])
  return state
}

const waitText = (seconds = 60): string =>
  seconds < 90
    ? t('Too many tries. Wait a minute, then try again.')
    : t('Too many tries. Wait {n} minutes, then try again.', { n: num(Math.ceil(seconds / 60)) })

function errorText(error: AccountError, wait: number | undefined, code: boolean): string {
  switch (error) {
    case 'empty':
      return code ? t('Fill in every box.') : t('Write a name and a password.')
    case 'taken':
      return t('This name is taken. Choose another one.')
    case 'wrong':
      return code
        ? t('The name or the code is wrong, or the code was already used.')
        : t('The name or the password is wrong.')
    case 'wait':
      return waitText(wait)
    case 'full':
      return t('New accounts are paused for now. You can keep reading without one.')
    case 'signed_out':
      return t('You were signed out. Sign in again.')
    case 'storage':
      return t(
        "This browser isn't saving Yomi's data, so it would sign you out at once. Allow this site to save data, or free some space, then try again."
      )
    case 'invalid':
      return t("That didn't work. Try again.")
    default:
      return t('No connection. Check your internet and try again.')
  }
}

/** The button in the top bar: "Sign in", or the account's name. */
export function AccountButton({ onClick }: { onClick: () => void }): React.JSX.Element | null {
  const s = useAccount()
  if (!s) return null
  const label = s.name ?? t('Sign in')
  return (
    <button
      className={`acctbtn${s.name && !s.expired ? ' in' : ''}${s.expired || s.problem === 'full' ? ' warn' : ''}`}
      onClick={onClick}
      title={s.name ? t('Your account') : t('Sign in or make an account')}
      aria-label={s.name ? t('Your account: {name}', { name: s.name }) : label}
    >
      {/* on a phone only this shows, so it must tell whether you are signed in */}
      {s.name ? (
        <span className="initial">{[...s.name][0].toUpperCase()}</span>
      ) : (
        <Icon name="user" />
      )}
      <bdi>{label}</bdi>
    </button>
  )
}

/**
 * On the iPhone, a small note at the top while browsing (never while reading): without an account, what you follow and
 * read is kept only on this phone, so it is lost with the app. Hidden until the app is opened again.
 */
export function AccountNudge({ onSignIn }: { onSignIn: () => void }): React.JSX.Element | null {
  const s = useAccount()
  const [hidden, setHidden] = useState(false)
  if (!s || s.name || hidden) return null
  return (
    <div className="acctnudge" role="status">
      <span>{t('Sign in, or your progress and follows are lost if the app is removed.')}</span>
      <button className="primary" onClick={onSignIn}>
        {t('Sign in')}
      </button>
      <button className="iconbtn" onClick={() => setHidden(true)} aria-label={t('Close')} title={t('Close')}>
        <Icon name="x" />
      </button>
    </div>
  )
}

/** The account's place in Settings. */
export function AccountSetting({ onOpen }: { onOpen: () => void }): React.JSX.Element | null {
  const s = useAccount()
  if (!s) return null
  return (
    <section className="setting">
      <div className="settext">
        <h2>{t('Account')}</h2>
        <p>
          {s.name
            ? t(
                'Your follows, your place and your settings are the same on every device you sign in on.'
              )
            : t('Optional. Keeps your follows, your place and your settings on every device.')}
        </p>
      </div>
      <button className="mini" onClick={onOpen}>
        {s.name ? t('Open account') : t('Sign in')}
      </button>
    </section>
  )
}

type View =
  | 'sign'
  | 'code'
  | 'forgot'
  | 'codes'
  | 'one'
  | 'home'
  | 'newcodes'
  | 'change'
  | 'remove'
  | 'privacy'

/** Codes, shown once: copy them or save them as a file. */
function CodeList({ name, codes }: { name: string; codes: Codes }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const lines = [
    t('Yomi codes for {name}', { name }),
    '',
    t('To sign in without the password:'),
    ...codes.login,
    '',
    t('To set a new password (main, then spare):'),
    ...codes.reset,
    '',
    t('Each code works once. Using one gives you a new one.')
  ]
  const copy = (): void => {
    void navigator.clipboard?.writeText(lines.join('\n')).then(
      () => setCopied(true),
      () => undefined
    )
  }
  const save = (): void => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/plain' }))
    a.download = 'yomi-codes.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }
  const group = (title: string, list: string[]): React.JSX.Element => (
    <>
      <h3>{title}</h3>
      <ul className="codes" dir="ltr">
        {list.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </>
  )
  return (
    <>
      {group(t('Login codes: sign in without the password'), codes.login)}
      {group(t('Password codes: set a new password (main, then spare)'), codes.reset)}
      <div className="codeact">
        <button type="button" className="mini" onClick={copy}>
          {copied ? t('Copied') : t('Copy')}
        </button>
        <button type="button" className="mini" onClick={save}>
          {t('Save as a file')}
        </button>
      </div>
    </>
  )
}

export function AccountDialog({ onClose }: { onClose: () => void }): React.JSX.Element | null {
  const s = useAccount()
  const [view, setView] = useState<View>(s?.name && !s.expired ? 'home' : 'sign')
  const [name, setName] = useState(s?.name ?? '')
  const [password, setPassword] = useState('')
  const [next, setNext] = useState('')
  const [code, setCode] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [codes, setCodes] = useState<Codes | null>(null)
  const [one, setOne] = useState<{ code: string; reset: boolean } | null>(null)
  const [kept, setKept] = useState(false)
  const [unsaved, setUnsaved] = useState<'here' | 'everywhere' | null>(null)
  const [privacyFrom, setPrivacyFrom] = useState<View>('sign')
  // signing in or out changes what every screen shows: they start again when this closes
  const reload = useRef(false)
  const box = useRef<HTMLDivElement>(null)
  // codes are only shown once: they can't be closed by accident
  const mustKeep = (view === 'codes' || view === 'one') && !kept

  const close = (): void => {
    if (busy || mustKeep) return
    if (reload.current) window.location.reload()
    else onClose()
  }
  const closeNow = useRef(close)
  useEffect(() => {
    closeNow.current = close
  })
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const h = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') closeNow.current()
      if (e.key !== 'Tab' || !box.current) return
      // Tab stays inside
      const all = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled), input')]
      const first = all[0]
      const last = all[all.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    // a click on the page behind must not reach it, and neither must keys (Ctrl+K…)
    window.addEventListener('keydown', h)
    return () => {
      window.removeEventListener('keydown', h)
      before?.focus()
    }
  }, [])

  if (!account || !s) return null

  const go = (v: View): void => {
    setView(v)
    setError('')
    setNote('')
    setPassword('')
    setNext('')
    setCode('')
    setShown(false)
    setUnsaved(null)
    if (v !== 'codes') setCodes(null)
    if (v !== 'one') setOne(null)
    setKept(false)
  }
  const run = async (what: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    try {
      await what()
    } catch {
      setError(errorText('offline', undefined, false))
    } finally {
      setBusy(false)
    }
  }
  const fail = (r: { error: AccountError; wait?: number }, withCode = false): void => {
    if (r.error === 'signed_out') go('sign')
    setError(errorText(r.error, r.wait, withCode))
  }

  const signIn = (): Promise<void> =>
    run(async () => {
      const r = await account.signIn(name, password)
      if (!r.ok) return fail(r)
      window.location.reload()
    })
  const create = (): Promise<void> =>
    run(async () => {
      const r = await account.create(name, password)
      if (!r.ok) return fail(r)
      reload.current = true
      go('codes')
      setCodes(r.codes)
    })
  const useCode = (): Promise<void> =>
    run(async () => {
      const reset = view === 'forgot'
      const r = reset
        ? await account.reset(name, code, next)
        : await account.signInWithCode(name, code)
      if (!r.ok) return fail(r, true)
      reload.current = true
      go('one')
      setOne({ code: r.code, reset })
    })
  const newCodes = (): Promise<void> =>
    run(async () => {
      const r = await account.newCodes(password)
      if (!r.ok) return fail(r)
      go('codes')
      setCodes(r.codes)
    })
  const change = (): Promise<void> =>
    run(async () => {
      const r = await account.changePassword(password, next)
      if (!r.ok) return fail(r)
      go('home')
      setNote(t('Your password is changed. Your other devices were signed out.'))
    })
  const remove = (): Promise<void> =>
    run(async () => {
      const r = await account.remove(password)
      if (!r.ok) return fail(r)
      window.location.reload()
    })
  const signOut = (everywhere: boolean, anyway = false): Promise<void> =>
    run(async () => {
      if (await account.signOut(everywhere, anyway)) window.location.reload()
      else setUnsaved(everywhere ? 'everywhere' : 'here')
    })

  // (plain functions, not components: a component made anew on every key press would lose the cursor)
  const passwordBox = (
    label: string,
    value: string,
    set: (v: string) => void,
    auto: 'current-password' | 'new-password',
    hint = false
  ): ReactNode => (
    <label className="field">
      <span>{label}</span>
      <span className="pass">
        <input
          type={shown ? 'text' : 'password'}
          value={value}
          dir="auto"
          autoComplete={auto}
          maxLength={5000}
          onChange={(e) => set(e.target.value)}
        />
        <button type="button" className="mini" onClick={() => setShown(!shown)}>
          {shown ? t('Hide') : t('Show')}
        </button>
      </span>
      {hint && value.length > 0 && value.length < 8 && (
        <small>{t('This works, but a short password is easy to guess.')}</small>
      )}
    </label>
  )
  const nameBox = (
    <label className="field">
      <span>{t('Name')}</span>
      <input
        value={name}
        dir="auto"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={200}
        autoFocus={!name}
        onChange={(e) => setName(e.target.value)}
      />
    </label>
  )
  const form = (submit: () => Promise<void>, children: ReactNode): ReactNode => (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {children}
    </form>
  )
  const back = (to: View): ReactNode => (
    <button type="button" className="secondary" disabled={busy} onClick={() => go(to)}>
      {t('Back')}
    </button>
  )
  const privacyLink = (
    <button
      type="button"
      className="linkbtn"
      onClick={() => {
        setPrivacyFrom(view)
        go('privacy')
      }}
    >
      {t('What is saved?')}
    </button>
  )
  const titles: Record<View, string> = {
    sign: s.expired ? t('Sign in again') : t('Sign in or make an account'),
    code: t('Sign in with a code'),
    forgot: t('Set a new password with a code'),
    codes: t('Your codes'),
    one: t('Your new code'),
    home: t('Your account'),
    newcodes: t('Make new codes'),
    change: t('Change password'),
    remove: t('Delete account'),
    privacy: t('What is saved?')
  }

  return (
    <div className="modalback" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="modal account"
        role="dialog"
        aria-modal="true"
        aria-label={titles[view]}
        ref={box}
      >
        <h2>{titles[view]}</h2>

        {view === 'sign' &&
          form(
            signIn,
            <>
              {s.expired && (
                <p>
                  {t('You were signed out from another device. What you read here is still here.')}
                </p>
              )}
              {nameBox}
              {passwordBox(t('Password'), password, setPassword, 'current-password', true)}
              <p className="sub">{t('Any name and any password you like.')}</p>
              <div className="modalact">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void create()}
                >
                  {t('New account')}
                </button>
                <button className="primary" disabled={busy}>
                  {busy ? t('One moment…') : t('Sign in')}
                </button>
              </div>
              <div className="links">
                <button type="button" className="linkbtn" onClick={() => go('code')}>
                  {t('Sign in with a code')}
                </button>
                <button type="button" className="linkbtn" onClick={() => go('forgot')}>
                  {t('Forgot the password?')}
                </button>
                {privacyLink}
              </div>
            </>
          )}

        {(view === 'code' || view === 'forgot') &&
          form(
            useCode,
            <>
              <p>
                {view === 'code'
                  ? t('Use one of your login codes. You get a new one in its place.')
                  : t(
                      'Use one of your two password codes. Your other devices are signed out, and you get a new code in its place.'
                    )}
              </p>
              {nameBox}
              <label className="field">
                <span>{view === 'code' ? t('Login code') : t('Password code')}</span>
                <input
                  className="codein"
                  value={code}
                  dir="ltr"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={100}
                  placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
                  onChange={(e) => setCode(e.target.value)}
                />
              </label>
              {view === 'forgot' &&
                passwordBox(t('New password'), next, setNext, 'new-password', true)}
              <div className="modalact">
                {back('sign')}
                <button className="primary" disabled={busy}>
                  {busy ? t('One moment…') : view === 'code' ? t('Sign in') : t('Save password')}
                </button>
              </div>
            </>
          )}

        {view === 'codes' && codes && (
          <>
            <p>
              <b>{t('Keep these somewhere safe. They are shown only now.')}</b>{' '}
              {t(
                'There is no email to recover an account: without the password and without a code, nobody can open it again.'
              )}
            </p>
            <CodeList name={s.name ?? name} codes={codes} />
          </>
        )}
        {view === 'one' && one && (
          <>
            <p>
              {one.reset
                ? t(
                    'Your password is changed. The password code you used no longer works. This one takes its place:'
                  )
                : t(
                    'You are signed in. The login code you used no longer works. This one takes its place:'
                  )}
            </p>
            <ul className="codes" dir="ltr">
              <li>{one.code}</li>
            </ul>
            <p className="sub">{t('It is shown only now. Your other codes still work.')}</p>
          </>
        )}
        {(view === 'codes' || view === 'one') && (
          <>
            <label className="keep">
              <input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} />
              <span>{view === 'codes' ? t('I saved my codes') : t('I saved my new code')}</span>
            </label>
            <div className="modalact">
              <button
                className="primary"
                disabled={!kept}
                onClick={() => (reload.current ? window.location.reload() : go('home'))}
              >
                {t('Done')}
              </button>
            </div>
          </>
        )}

        {view === 'home' && (
          <>
            <p className="who">
              <bdi>{s.name}</bdi>
            </p>
            <p className="sub" role="status">
              {s.problem === 'full'
                ? t('This account is full: new changes stay in this browser only.')
                : s.problem === 'offline'
                  ? t('Not connected. Your changes are kept here and saved later.')
                  : s.waiting > 0
                    ? t('Saving your changes…')
                    : s.syncedAt
                      ? t('Everything is saved ({when}).', { when: ago(s.syncedAt) })
                      : t('Getting your things…')}
            </p>
            <div className="acctlist">
              <button className="secondary" disabled={busy} onClick={() => go('newcodes')}>
                {t('Make new codes')}
              </button>
              <button className="secondary" disabled={busy} onClick={() => go('change')}>
                {t('Change password')}
              </button>
              <button className="secondary" disabled={busy} onClick={() => void signOut(false)}>
                {t('Sign out')}
              </button>
              <button className="secondary" disabled={busy} onClick={() => void signOut(true)}>
                {t('Sign out on every device')}
              </button>
            </div>
            {unsaved && (
              <div className="problem" role="alert">
                {t(
                  "Some changes couldn't be saved to your account. If you sign out now, they are lost."
                )}{' '}
                <button
                  className="mini"
                  disabled={busy}
                  onClick={() => void signOut(unsaved === 'everywhere', true)}
                >
                  {t('Sign out anyway')}
                </button>
              </div>
            )}
            <div className="links">
              {privacyLink}
              <button type="button" className="linkbtn" onClick={() => go('remove')}>
                {t('Delete account')}
              </button>
            </div>
          </>
        )}

        {(view === 'newcodes' || view === 'change' || view === 'remove') &&
          form(
            view === 'newcodes' ? newCodes : view === 'change' ? change : remove,
            <>
              <p>
                {view === 'newcodes'
                  ? t('Write your password to see new codes. All your earlier codes stop working.')
                  : view === 'change'
                    ? t('Your other devices will be signed out. Your codes stay the same.')
                    : t(
                        'This deletes the account and everything saved in it, on every device. It cannot be undone.'
                      )}
              </p>
              <input type="text" hidden readOnly autoComplete="username" value={s.name ?? ''} />
              {passwordBox(
                view === 'change' ? t('Password now') : t('Password'),
                password,
                setPassword,
                'current-password'
              )}
              {view === 'change' &&
                passwordBox(t('New password'), next, setNext, 'new-password', true)}
              <div className="modalact">
                {back('home')}
                <button
                  className={view === 'remove' ? 'primary danger' : 'primary'}
                  disabled={busy}
                >
                  {busy
                    ? t('One moment…')
                    : view === 'newcodes'
                      ? t('Show new codes')
                      : view === 'change'
                        ? t('Save password')
                        : t('Delete for good')}
                </button>
              </div>
            </>
          )}

        {view === 'privacy' && (
          <>
            <p>{t('An account is optional. Without one, everything stays in this browser.')}</p>
            <p>
              {t(
                'With one, Yomi saves your name, the series you follow, what you read and where you are, and your reading settings. Nothing else: no email, no real name.'
              )}
            </p>
            <p>
              {t(
                'Your password itself is never sent or saved, only a scrambled form of it. Your codes are only kept scrambled too. To stop people guessing passwords, Yomi counts tries using a scrambled form of the internet address; old counts are deleted.'
              )}
            </p>
            <p>
              {t(
                'It is kept in Supabase, and only for showing it to you. Yomi has no adverts or tracking, and shares it with nobody. Deleting your account deletes all of it; the host’s own backups and logs may last a little longer.'
              )}
            </p>
            <div className="modalact">
              <button className="secondary" onClick={() => go(privacyFrom)}>
                {t('Back')}
              </button>
            </div>
          </>
        )}

        {error && (
          <div className="problem" role="alert">
            {error}
          </div>
        )}
        {note && (
          <p className="sub" role="status">
            {note}
          </p>
        )}
        {!mustKeep && view !== 'codes' && view !== 'one' && (
          <button className="iconbtn x" onClick={close} disabled={busy} aria-label={t('Close')}>
            <Icon name="x" />
          </button>
        )}
      </div>
    </div>
  )
}
