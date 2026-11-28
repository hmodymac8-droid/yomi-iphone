/*
 * Keeping one account's things the same on several devices: what to do with something that changed on this device,
 * on another, or on both. No storage and no network here (src/web/account.ts does those).
 *
 * The server gives every saved change a number, and only saves a change made on top of the newest one. So a device
 * first takes in what is newer, putting it together with its own unsaved change if there is one, then saves the result.
 */
import type { FollowCategory, FollowMeta, ProgressRecord } from '../preload/index.d'

export type Kind = 'progress' | 'follow' | 'settings'

export interface Follow extends FollowMeta {
  following: boolean
  category?: FollowCategory
  /** when it was followed */
  at: number
  /** when anything about it last changed */
  changed?: number
}
export interface Settings {
  values: Record<string, string>
}
export type Value = ProgressRecord | Follow | Settings

export interface Remote {
  kind: string
  key: string
  rev: number
  /** null: removed. Missing: this device's own change coming back. */
  value?: unknown
}

/** What this device knows about being in step with the server. */
export interface SyncState {
  /** everything up to this number has been taken in */
  since: number
  /** the number each thing had when it was last taken in or saved ("kind key") */
  revs: Record<string, number>
  /** what changed here since, and when */
  dirty: Record<string, number>
}

export const emptyState = (): SyncState => ({ since: 0, revs: {}, dirty: {} })
export const idOf = (kind: Kind, key: string): string => kind + ' ' + key
export const kindAndKey = (id: string): { kind: Kind; key: string } => ({
  kind: id.slice(0, id.indexOf(' ')) as Kind,
  key: id.slice(id.indexOf(' ') + 1)
})

// ---- nothing is taken in without being what it should be ----
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const when = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const link = (v: unknown): v is string => text(v, 2000) && /^https?:\/\//i.test(v)
const CATEGORIES = new Set(['reading', 'plan', 'finished', 'dropped'])

/** The value if it is a proper one of its kind (with nothing extra in it), else undefined. */
export function cleanValue(kind: string, key: string, v: unknown): Value | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  if (kind === 'settings') {
    if (key !== 'all' || !o.values || typeof o.values !== 'object') return undefined
    const values: Record<string, string> = {}
    for (const [k, x] of Object.entries(o.values))
      if (isSyncedSetting(k) && text(x, 100_000)) values[k] = x
    return { values }
  }
  if (o.seriesUrl !== key || !link(o.seriesUrl)) return undefined
  if (!text(o.sourceId, 100) || !text(o.title, 500)) return undefined
  if (!text(o.cover, 2000) || !text(o.coverReferer, 2000)) return undefined
  // (a cover is only ever a web picture)
  const cover = o.cover === '' || /^https:\/\//i.test(o.cover) ? o.cover : ''
  const base = {
    seriesUrl: o.seriesUrl,
    sourceId: o.sourceId,
    title: o.title,
    cover,
    coverReferer: link(o.coverReferer) ? o.coverReferer : ''
  }
  if (kind === 'progress') {
    if (!link(o.chapterUrl) || !text(o.chapterTitle, 500) || !when(o.updatedAt)) return undefined
    if (typeof o.pos !== 'number' || !Number.isFinite(o.pos) || !Array.isArray(o.read))
      return undefined
    return {
      ...base,
      chapterUrl: o.chapterUrl,
      chapterTitle: o.chapterTitle,
      pos: Math.min(1, Math.max(0, o.pos)),
      read: o.read.filter(link).slice(-5000),
      updatedAt: o.updatedAt,
      hidden: o.hidden === true
    }
  }
  if (kind === 'follow') {
    if (!when(o.at)) return undefined
    return {
      ...base,
      following: o.following === true,
      ...(CATEGORIES.has(o.category as string) ? { category: o.category as FollowCategory } : {}),
      at: o.at,
      ...(when(o.changed) ? { changed: o.changed } : {})
    }
  }
  return undefined
}

/** The settings an account keeps: how things look and how you read. Nothing about this device. */
export function isSyncedSetting(key: string): boolean {
  return (
    /^reader\.[A-Za-z]{1,40}$/.test(key) ||
    [
      'yomi-theme',
      'yomi.lang',
      'browse.sort',
      'browse.lang',
      'following.sort',
      'autoNextPage'
    ].includes(key)
  )
}

// ---- both changed ----

/**
 * The same thing changed here (`mine`, null: removed here at `mineAt`) and elsewhere (`theirs`, null: removed there).
 * Chapters read on either device all count as read; your place, shelf and the rest are from the later change.
 */
export function mergeValue(
  kind: Kind,
  mine: Value | null,
  mineAt: number,
  theirs: Value | null
): Value | null {
  if (kind === 'progress') {
    const a = mine as ProgressRecord | null
    const b = theirs as ProgressRecord | null
    if (!a || !b) return a ?? b
    const newer = a.updatedAt >= b.updatedAt ? a : b
    const older = newer === a ? b : a
    return { ...newer, read: [...new Set([...older.read, ...newer.read])].slice(-5000) }
  }
  if (kind === 'follow') {
    const a = mine as Follow | null
    const b = theirs as Follow | null
    // removed there (we don't know when) but changed here: keep it, losing a follow is worse than an extra one
    if (!b) return a
    const bAt = b.changed ?? b.at
    if (!a) return mineAt > bAt ? null : b
    return (a.changed ?? a.at) >= bAt ? a : b
  }
  return mine ?? theirs
}

/** Settings, one by one: what changed here since they were last in step stays; everything else is the account's. */
export function mergeSettings(
  before: Record<string, string>,
  mine: Record<string, string>,
  theirs: Record<string, string>
): Record<string, string> {
  const out = { ...mine, ...theirs }
  for (const [k, v] of Object.entries(mine)) if (before[k] !== v) out[k] = v
  return out
}

export const sameValue = (a: unknown, b: unknown): boolean => stable(a) === stable(b)
function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join() + ']'
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => JSON.stringify(k) + ':' + stable(x))
        .join() +
      '}'
    )
  return JSON.stringify(v) ?? 'null'
}

/** Where this device keeps its things. */
export interface LocalThings {
  get(kind: Kind, key: string): Value | null
  set(kind: Kind, key: string, v: Value | null): void
}

/** Takes in what is newer. Returns how many things changed on this device. */
export function takeIn(
  state: SyncState,
  items: Remote[],
  upTo: number,
  local: LocalThings
): number {
  let changed = 0
  for (const it of items) {
    if (it.kind !== 'progress' && it.kind !== 'follow' && it.kind !== 'settings') continue
    if (it.value === undefined) continue // our own change coming back ("saved" already says so)
    const id = idOf(it.kind, it.key)
    if ((state.revs[id] ?? 0) >= it.rev) continue // seen already (another tab)
    const theirs = it.value === null ? null : cleanValue(it.kind, it.key, it.value)
    if (theirs === undefined) {
      // not something this version understands: left alone, here and there
      state.revs[id] = it.rev
      delete state.dirty[id]
      continue
    }
    const mine = local.get(it.kind, it.key)
    const at = state.dirty[id]
    const next = at === undefined ? theirs : mergeValue(it.kind, mine, at, theirs)
    state.revs[id] = it.rev
    if (sameValue(next, theirs)) delete state.dirty[id]
    if (!sameValue(next, mine)) {
      local.set(it.kind, it.key, next)
      changed++
    }
  }
  state.since = Math.max(state.since, upTo)
  return changed
}

export interface Change {
  kind: Kind
  key: string
  value: Value | null
  base: number
}

/** The changes to save next (a batch the server accepts), with when each was made. */
export function toSave(
  state: SyncState,
  local: LocalThings
): { changes: Change[]; made: Record<string, number> } {
  const changes: Change[] = []
  const made: Record<string, number> = {}
  let size = 0
  for (const [id, at] of Object.entries(state.dirty)) {
    const { kind, key } = kindAndKey(id)
    const mine = local.get(kind, key)
    const value = mine === null ? null : cleanValue(kind, key, mine)
    const json = JSON.stringify(value ?? null)
    const bytes = new TextEncoder().encode(json).length
    // one the server would refuse (too big, or with characters a database can't keep) would hold up everything else
    if (
      value === undefined ||
      bytes > 250_000 ||
      key.length > 700 ||
      /\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(json + JSON.stringify(key))
    ) {
      delete state.dirty[id]
      continue
    }
    if (value === null && !state.revs[id]) {
      delete state.dirty[id] // added and removed before it was ever saved
      continue
    }
    if (changes.length >= 50 || (changes.length > 0 && size + bytes > 700_000)) break
    size += bytes
    changes.push({ kind, key, value, base: state.revs[id] ?? 0 })
    made[id] = at
  }
  return { changes, made }
}

/** After saving: these are in step now, unless they changed again meanwhile. */
export function saved(
  state: SyncState,
  done: { kind: string; key: string; rev: number }[],
  made: Record<string, number>
): void {
  for (const d of done) {
    const id = idOf(d.kind as Kind, d.key)
    state.revs[id] = Math.max(state.revs[id] ?? 0, d.rev)
    if (state.dirty[id] !== undefined && state.dirty[id] === made[id]) delete state.dirty[id]
  }
}
