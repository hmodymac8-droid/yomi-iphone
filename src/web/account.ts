/*
 * The optional account on the web: signing in, and keeping follows, reading progress and settings the same on every
 * device (the rules are in core/syncLogic.ts, the server in supabase/migrations/…_web_accounts.sql).
 *
 * Without an account nothing here talks to anyone. With one, changes are kept in this browser first, as always, and
 * saved to the account a few seconds later, or when the internet is back.
 */
import { MAX_PASSWORD, nameKey, passwordKey, shownName, standardName } from '../core/accountKeys'
import type { AccountApi, AccountError, AccountState, Codes } from '../core/accountTypes'
import {
  cleanValue,
  emptyState,
  idOf,
  isSyncedSetting,
  mergeSettings,
  sameValue,
  saved,
  takeIn,
  toSave,
  type Kind,
  type LocalThings,
  type Remote,
  type Settings,
  type SyncState
} from '../core/syncLogic'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config'
import * as store from './store'

interface Session {
  id: string
  name: string
  /** '' when the server no longer accepts it */
  token: string
}
interface Saved extends SyncState {
  /** whose things these are */
  owner: string
  /** the settings as they were when last in step */
  settings: Record<string, string>
  syncedAt: number
}

const SAVE_AFTER = 10_000
const CHECK_EVERY = 5 * 60_000

const session = (): Session | null => store.read<Session | null>('account', null)
const savedState = (): Saved =>
  store.read<Saved>('sync', { ...emptyState(), owner: '', settings: {}, syncedAt: 0 })

// ---- what the screens show ----
let problem: AccountState['problem'] = ''
const watchers = new Set<(s: AccountState) => void>()
function state(): AccountState {
  const s = session()
  const sync = savedState()
  return {
    name: s?.name ?? null,
    expired: !!s && !s.token,
    waiting: s ? Object.keys(sync.dirty).length : 0,
    syncedAt: s ? sync.syncedAt : 0,
    problem: s ? problem : ''
  }
}
const tell = (): void => {
  const s = state()
  watchers.forEach((w) => w(s))
}
const onSynced = new Set<() => void>()
/** Called when things from another device arrived. */
export function whenSynced(cb: () => void): () => void {
  onSynced.add(cb)
  return () => onSynced.delete(cb)
}

// ---- the server ----
interface Answer {
  ok?: boolean
  error?: AccountError
  wait?: number
  id?: string
  name?: string
  token?: string
  code?: string
  codes?: Codes
  saved?: { kind: string; key: string; rev: number }[]
  items?: Remote[]
  rev?: number
  more?: boolean
}
async function ask(fn: string, args: Record<string, unknown>): Promise<Answer> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/web_account_${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(20_000)
    })
    const body = (await res.json()) as Answer | null
    if (!res.ok || !body || typeof body !== 'object') return { error: 'offline' }
    return body
  } catch {
    return { error: 'offline' }
  }
}
const failed = (a: Answer): { ok: false; error: AccountError; wait?: number } => ({
  ok: false,
  error: a.error ?? 'offline',
  ...(a.wait ? { wait: a.wait } : {})
})

// ---- this browser's things ----
function settingsNow(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!
      if (isSyncedSetting(k)) out[k] = localStorage.getItem(k) ?? ''
    }
  } catch {
    /* storage blocked */
  }
  return out
}
function putSettings(values: Record<string, string>): void {
  try {
    for (const [k, v] of Object.entries(values)) if (isSyncedSetting(k)) localStorage.setItem(k, v)
  } catch {
    /* storage full or blocked */
  }
  if (values['yomi-theme'] === 'light' || values['yomi-theme'] === 'dark') {
    document.documentElement.classList.remove('light', 'dark')
    document.documentElement.classList.add(values['yomi-theme'])
  }
}
const things: LocalThings = {
  get: (kind, key) => (kind === 'settings' ? { values: settingsNow() } : store.syncGet(kind, key)),
  // (settings are put together in takeInSettings)
  set: (kind, key, v) => void (kind !== 'settings' && store.syncSet(kind, key, v))
}
/** Settings are many small things kept all over: noticed by comparing with how they were. */
function noticeSettings(sync: Saved): void {
  if (!sameValue(settingsNow(), sync.settings)) sync.dirty[idOf('settings', 'all')] ??= Date.now()
}

// ---- staying in step ----
let timer: number | undefined
let running: Promise<boolean> | null = null
let again = false
let retryAt = 0

function later(ms = SAVE_AFTER): void {
  if (timer !== undefined || !session()?.token) return
  timer = window.setTimeout(
    () => {
      timer = undefined
      void syncNow()
    },
    Math.max(ms, retryAt - Date.now())
  )
}

store.onChange((kind: Kind, key: string) => {
  if (!session()) return
  const sync = savedState()
  sync.dirty[idOf(kind, key)] = Math.max(Date.now(), (sync.dirty[idOf(kind, key)] ?? 0) + 1)
  store.write('sync', sync)
  tell()
  later()
})

/** Takes in what is newer and saves what changed here. True when everything is in step. */
function syncNow(): Promise<boolean> {
  if (running) {
    again = true
    return running
  }
  // one tab at a time (each tab reads and writes the same saved state)
  const run = async (): Promise<boolean> =>
    navigator.locks
      ? await navigator.locks.request('yomi-sync', () => syncOnce())
      : await syncOnce()
  running = run()
    .catch(() => false)
    .finally(() => {
      running = null
      tell()
      if (again || problem === 'offline') {
        again = false
        later(1000)
      }
    })
  return running
}

const SETTINGS = idOf('settings', 'all')

/** The account's settings and this browser's, put together one by one. */
function takeInSettings(sync: Saved, items: Remote[]): void {
  for (const it of items) {
    if (it.kind !== 'settings' || it.value === undefined || (sync.revs[SETTINGS] ?? 0) >= it.rev)
      continue
    sync.revs[SETTINGS] = it.rev
    const theirs = cleanValue('settings', it.key, it.value) as Settings | undefined
    if (!theirs) continue
    putSettings(mergeSettings(sync.settings, settingsNow(), theirs.values))
    sync.settings = theirs.values
    delete sync.dirty[SETTINGS] // (what differs from the account now is noticed again below)
  }
}

async function syncOnce(): Promise<boolean> {
  const me = session()
  if (!me?.token) return false
  let arrived = 0
  let caughtUp = false // first everything that is newer, then this browser's changes on top of it
  let startedOver = false
  const finish = (ok: boolean): boolean => {
    if (arrived) onSynced.forEach((cb) => cb())
    return ok
  }
  // (far more rounds than an account can need)
  for (let round = 0; round < 80; round++) {
    const before = savedState()
    if (before.owner !== me.id) return finish(false)
    noticeSettings(before)
    const out = caughtUp ? toSave(before, things) : { changes: [], made: {} }
    const sentSettings = out.changes.find((c) => c.kind === 'settings')?.value as
      Settings | undefined
    store.write('sync', before)
    const a = await ask('sync', {
      p_token: me.token,
      p_since: before.since,
      p_changes: out.changes
    })
    if (session()?.token !== me.token) return finish(false) // signed out, or in as someone else, meanwhile
    if (a.error === 'signed_out') {
      store.write('account', { ...me, token: '' })
      return finish(false)
    }
    if (!a.ok || !a.saved || !a.items) {
      problem = a.error === 'full' ? 'full' : a.error === 'wait' ? '' : 'offline'
      retryAt = Date.now() + (a.wait ? a.wait * 1000 : a.error === 'full' ? CHECK_EVERY : 30_000)
      return finish(false)
    }
    problem = ''
    // (things may have changed here while waiting for the answer: the state is read again)
    const sync = savedState()
    if (sync.owner !== me.id) return finish(false)
    takeInSettings(sync, a.items)
    arrived += takeIn(
      sync,
      a.items.filter((i) => i.kind !== 'settings'),
      a.rev ?? sync.since,
      things
    )
    saved(sync, a.saved, out.made)
    if (sentSettings && a.saved.some((s) => s.kind === 'settings'))
      sync.settings = sentSettings.values
    noticeSettings(sync)
    if (!a.more) {
      caughtUp = true
      // an account with no settings yet gets this browser's
      if (!sync.revs[SETTINGS]) sync.dirty[SETTINGS] ??= Date.now()
    }
    const done = !a.more && Object.keys(sync.dirty).length === 0
    if (done) sync.syncedAt = Date.now()
    const stuck = out.changes.length > 0 && a.saved.length === 0 && a.items.length === 0
    const startOver = stuck && !startedOver
    if (startOver) {
      // what this browser believes about the account is wrong: read all of it again (nothing here is lost)
      startedOver = true
      caughtUp = false
      sync.since = 0
      sync.revs = {}
    }
    store.write('sync', sync)
    if (done) return finish(true)
    if (stuck && !startOver) return finish(false)
  }
  return finish(false)
}

// ---- signing in and out ----

/**
 * Whether this browser can remember a sign-in (its storage may be turned off or full).
 * Checked before asking the server: a sign-in that isn't kept would only look as if it worked, and use up a code.
 */
function canKeep(): boolean {
  const test = 'x'.repeat(200_000) // (room for what signing in saves, too)
  const ok = store.write('test', test) && store.read('test', '') === test
  store.remove('test')
  if (ok) keepSafe()
  return ok
}
/**
 * Asks the browser not to clear Yomi's things by itself (when space runs low, or after a while unused). Some show a
 * question for it: it is asked when you sign in or save a chapter, once a visit.
 */
let askedToKeep = false
export function keepSafe(): void {
  if (askedToKeep) return
  askedToKeep = true
  store.write('askedToKeep', true)
  void navigator.storage?.persist?.().catch(() => false)
}
const notKept = { ok: false, error: 'storage' } as const

/** This browser now belongs to an account. What was read here without one is added to it. */
function begin(a: Answer, name: string): void {
  const me: Session = { id: a.id!, name: a.name ?? name, token: a.token! }
  const sync = savedState()
  if (sync.owner !== me.id) {
    // another account's things are never mixed into this one (they are saved in that account)
    if (sync.owner) store.clearThings()
    const fresh: Saved = { ...emptyState(), owner: me.id, settings: settingsNow(), syncedAt: 0 }
    for (const { kind, key } of store.syncAll()) fresh.dirty[idOf(kind, key)] = Date.now()
    store.write('sync', fresh)
  }
  store.write('account', me)
  problem = ''
  retryAt = 0
  tell()
}
const firstSync = async (): Promise<void> => {
  // (a short wait, so the first screen after signing in already has everything; it goes on by itself if slower)
  await Promise.race([syncNow(), new Promise((r) => setTimeout(r, 6000))])
}
/** This browser no longer belongs to an account: nothing of it stays here. */
function end(): void {
  window.clearTimeout(timer)
  timer = undefined
  store.remove('account')
  store.remove('sync')
  store.clearThings()
  problem = ''
  tell()
}

const usable = (name: string, password: string): boolean =>
  standardName(name) !== '' &&
  shownName(name) !== '' &&
  password !== '' &&
  password.length <= MAX_PASSWORD

export const accountApi: AccountApi = {
  state,
  onState: (cb) => {
    watchers.add(cb)
    return () => watchers.delete(cb)
  },
  create: async (name, password) => {
    if (!usable(name, password)) return { ok: false, error: 'empty' }
    if (!canKeep()) return notKept
    const a = await ask('create', {
      p_name: shownName(name),
      p_key: await nameKey(name),
      p_pass: await passwordKey(name, password)
    })
    if (!a.ok || !a.token || !a.codes) return failed(a)
    begin(a, shownName(name))
    void syncNow()
    return { ok: true, codes: a.codes }
  },
  signIn: async (name, password) => {
    if (!usable(name, password)) return { ok: false, error: 'empty' }
    if (!canKeep()) return notKept
    const a = await ask('sign_in', {
      p_key: await nameKey(name),
      p_pass: await passwordKey(name, password)
    })
    if (!a.ok || !a.token) return failed(a)
    begin(a, shownName(name))
    await firstSync()
    return { ok: true }
  },
  signInWithCode: async (name, code) => {
    if (!standardName(name) || !code.trim()) return { ok: false, error: 'empty' }
    if (!canKeep()) return notKept
    const a = await ask('code_sign_in', { p_key: await nameKey(name), p_code: code })
    if (!a.ok || !a.token || !a.code) return failed(a)
    begin(a, shownName(name))
    void syncNow()
    return { ok: true, code: a.code }
  },
  reset: async (name, code, password) => {
    if (!usable(name, password) || !code.trim()) return { ok: false, error: 'empty' }
    if (!canKeep()) return notKept
    const a = await ask('reset', {
      p_key: await nameKey(name),
      p_code: code,
      p_pass: await passwordKey(name, password)
    })
    if (!a.ok || !a.token || !a.code) return failed(a)
    begin(a, shownName(name))
    void syncNow()
    return { ok: true, code: a.code }
  },
  newCodes: async (password) => {
    const me = session()
    if (!me?.token) return { ok: false, error: 'signed_out' }
    if (!password) return { ok: false, error: 'empty' }
    const a = await ask('new_codes', {
      p_token: me.token,
      p_pass: await passwordKey(me.name, password)
    })
    return a.ok && a.codes ? { ok: true, codes: a.codes } : failed(a)
  },
  changePassword: async (password, next) => {
    const me = session()
    if (!me?.token) return { ok: false, error: 'signed_out' }
    if (!password || !next || next.length > MAX_PASSWORD) return { ok: false, error: 'empty' }
    const a = await ask('change_password', {
      p_token: me.token,
      p_pass: await passwordKey(me.name, password),
      p_new: await passwordKey(me.name, next)
    })
    return a.ok ? { ok: true } : failed(a)
  },
  signOut: async (everywhere, anyway) => {
    const me = session()
    if (!me) return true
    if (me.token) {
      const inStep = (await syncNow()) || Object.keys(savedState().dirty).length === 0
      if (!inStep && !anyway) return false
      const a = await ask('sign_out', { p_token: me.token, p_everywhere: everywhere })
      if (!a.ok && !anyway) return false
    } else if (Object.keys(savedState().dirty).length > 0 && !anyway) return false
    end()
    return true
  },
  remove: async (password) => {
    const me = session()
    if (!me?.token) return { ok: false, error: 'signed_out' }
    if (!password) return { ok: false, error: 'empty' }
    const a = await ask('delete', {
      p_token: me.token,
      p_pass: await passwordKey(me.name, password)
    })
    if (!a.ok) return failed(a)
    end()
    return { ok: true }
  }
}

/** Starts keeping in step, if this browser is signed in. */
export function startAccount(): void {
  let last = 0
  const check = (): void => {
    if (!session()?.token || Date.now() < retryAt) return
    last = Date.now()
    void syncNow()
  }
  if (session() && !store.read('askedToKeep', false)) keepSafe() // (signed in before this was asked)
  check()
  window.setInterval(() => document.visibilityState === 'visible' && check(), CHECK_EVERY)
  document.addEventListener('visibilitychange', () => {
    // leaving: save now. Coming back: see what other devices did (not more than once a minute)
    if (document.visibilityState === 'hidden') {
      if (Object.keys(savedState().dirty).length > 0) check()
    } else if (Date.now() - last > 60_000) check()
  })
  window.addEventListener('online', () => {
    retryAt = 0
    check()
  })
  // signed in or out in another tab
  window.addEventListener('storage', (e) => {
    if (e.key === store.PREFIX + 'account') window.location.reload()
  })
}
