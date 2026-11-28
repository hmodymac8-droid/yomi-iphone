/* Names, passwords and putting two devices' changes together (core/accountKeys.ts, core/syncLogic.ts). */
import assert from 'node:assert/strict'
import test from 'node:test'
import { nameKey, passwordKey, shownName, standardName } from '../src/core/accountKeys.ts'
import {
  cleanValue,
  emptyState,
  idOf,
  mergeSettings,
  saved,
  takeIn,
  toSave,
  type Follow,
  type LocalThings,
  type Remote,
  type SyncState,
  type Value
} from '../src/core/syncLogic.ts'
import type { ProgressRecord } from '../src/preload/index.d'

test('these must never change: with other results nobody could sign in any more', async () => {
  assert.equal(
    await nameKey('Ahmed'),
    'a1a5c081b3d85c7f6527594dc3db3b1a06d4065b8ba2d1c4ff9b7c27f7e21f6e'
  )
  assert.equal(
    await passwordKey('Ahmed', '1'),
    'dd52492b8070106f6be56e5c6eea6d85bad8bcd5eea5538f5e7d0576c804eb44'
  )
  assert.equal(
    await passwordKey('أحمد 😀', 'كلمة سر'),
    'a0fa24c5c10901279629732708a318c75e02524ae05286fb5cfdb1e58f6789a0'
  )
})

test('any name and any password; small differences in writing a name don’t matter', async () => {
  for (const same of ['ahmed', ' AHMED ', 'Ａhmed', 'ahmed\n'])
    assert.equal(await nameKey(same), await nameKey('Ahmed'), JSON.stringify(same))
  assert.equal(standardName('  أحمد   علي '), 'أحمد علي')
  const names = ['1', '😀', 'أحمد', "'; drop table", '<b>', 'ahmed1', 'x'.repeat(200)]
  assert.equal(new Set(await Promise.all(names.map(nameKey))).size, names.length)
  for (const empty of ['', '   ', '\n']) assert.equal(standardName(empty), '')

  const keys = await Promise.all([
    passwordKey('a', '1'),
    passwordKey('b', '1'),
    passwordKey('a', ' 1'),
    passwordKey('a', '١')
  ])
  assert.equal(new Set(keys).size, 4, 'another name, a space, another digit: all different')
  for (const k of keys) assert.match(k, /^[0-9a-f]{64}$/)
  assert.equal(shownName('a\0b \ud800'), 'ab �', 'nothing the database can’t keep')
  assert.equal(shownName('😀'.repeat(300)).length, 400, 'cut between characters')
})

const U = 'https://site.example/one'
const base = { seriesUrl: U, sourceId: 's', title: 'One', cover: '', coverReferer: '' }
const prog = (updatedAt: number, read: string[], pos = 0.5): ProgressRecord => ({
  ...base,
  chapterUrl: U + '/c' + updatedAt,
  chapterTitle: 'Chapter ' + updatedAt,
  pos,
  read: read.map((r) => U + '/' + r),
  updatedAt,
  hidden: false
})
const follow = (changed: number, category?: Follow['category']): Follow => ({
  ...base,
  following: true,
  ...(category ? { category } : {}),
  at: 1,
  changed
})

test('only proper things are taken in or sent, with nothing extra in them', () => {
  const good = prog(5, ['a'])
  assert.deepEqual(cleanValue('progress', U, { ...good, extra: '<script>' }), good)
  const bad: [string, string, unknown][] = [
    ['progress', U, null],
    ['progress', U, 'text'],
    ['progress', 'https://other.example/', good],
    ['progress', 'javascript:alert(1)', { ...good, seriesUrl: 'javascript:alert(1)' }],
    ['progress', U, { ...good, chapterUrl: 'javascript:alert(1)' }],
    ['progress', U, { ...good, pos: 'x' }],
    ['progress', U, { ...good, read: 'x' }],
    ['progress', U, { ...good, title: { toString: 1 } }],
    ['progress', U, { ...good, updatedAt: -1 }],
    ['follow', U, { ...follow(1), at: 'x' }],
    ['scores', U, good],
    ['settings', 'other', { values: {} }]
  ]
  for (const [kind, key, v] of bad)
    assert.equal(cleanValue(kind, key, v), undefined, JSON.stringify(v))
  const odd = cleanValue('progress', U, {
    ...good,
    pos: 99,
    cover: 'javascript:1',
    read: [U, 5, 'javascript:1']
  }) as ProgressRecord
  assert.deepEqual([odd.pos, odd.cover, odd.read], [1, '', [U]])
  assert.deepEqual(
    cleanValue('settings', 'all', {
      values: {
        'yomi-theme': 'light',
        'yomi.web.account': 'stolen',
        'reader.gap': 5,
        'reader.mode': 'paged'
      }
    }),
    { values: { 'yomi-theme': 'light', 'reader.mode': 'paged' } },
    'only known settings'
  )
})

/** A pretend server like the real one, and devices that use it. */
function server(): {
  sync(
    since: number,
    changes: ReturnType<typeof toSave>['changes']
  ): {
    saved: { kind: string; key: string; rev: number }[]
    items: Remote[]
    rev: number
  }
} {
  let rev = 0
  const items = new Map<string, Remote>()
  return {
    sync(since, changes) {
      const done: { kind: string; key: string; rev: number }[] = []
      const start = rev
      for (const c of changes) {
        const id = idOf(c.kind, c.key)
        if ((items.get(id)?.rev ?? 0) !== c.base) continue
        rev++
        items.set(id, { kind: c.kind, key: c.key, rev, value: JSON.parse(JSON.stringify(c.value)) })
        done.push({ kind: c.kind, key: c.key, rev })
      }
      const newer = [...items.values()]
        .filter((i) => i.rev > since)
        .sort((a, b) => a.rev - b.rev)
        .map((i) => (i.rev > start ? { kind: i.kind, key: i.key, rev: i.rev } : i))
      return { saved: done, items: newer, rev: newer.at(-1)?.rev ?? since }
    }
  }
}
function device(srv: ReturnType<typeof server>): {
  change(kind: 'progress' | 'follow', v: Value | null, at?: number): void
  get(kind: 'progress' | 'follow'): Value | null
  sync(meanwhile?: () => void): void
  state: SyncState
} {
  const state = emptyState()
  const map = new Map<string, Value>()
  const local: LocalThings = {
    get: (kind, key) => map.get(idOf(kind, key)) ?? null,
    set: (kind, key, v) => void (v ? map.set(idOf(kind, key), v) : map.delete(idOf(kind, key)))
  }
  let clock = 1000
  return {
    state,
    change(kind, v, at) {
      local.set(kind, U, v)
      state.dirty[idOf(kind, U)] = at ?? ++clock
    },
    get: (kind) => local.get(kind, U),
    sync(meanwhile) {
      for (let i = 0; i < 6; i++) {
        const out = i === 0 ? { changes: [], made: {} } : toSave(state, local)
        const a = srv.sync(state.since, out.changes)
        if (i === 1) meanwhile?.()
        takeIn(state, a.items, a.rev, local)
        saved(state, a.saved, out.made)
        if (i > 0 && Object.keys(state.dirty).length === 0) return
      }
    }
  }
}

test('reading on two devices at once: every chapter read counts, and the later place wins', () => {
  const srv = server()
  const phone = device(srv)
  const pc = device(srv)
  phone.change('progress', prog(10, ['1', '2']))
  phone.sync()
  pc.sync()
  assert.deepEqual(pc.get('progress'), prog(10, ['1', '2']))
  // both go on without internet
  phone.change('progress', prog(20, ['1', '2', '3'], 0.1))
  pc.change('progress', prog(30, ['1', '2', '4'], 0.9))
  pc.sync()
  phone.sync()
  pc.sync()
  const both = phone.get('progress') as ProgressRecord
  assert.deepEqual(pc.get('progress'), both)
  assert.deepEqual(both.read.map((r) => r.slice(-1)).sort(), ['1', '2', '3', '4'])
  assert.equal(both.updatedAt, 30)
  assert.equal(both.pos, 0.9)
  assert.deepEqual([phone.state.dirty, pc.state.dirty], [{}, {}])
})

test('signing in for the first time adds what was read here to what the account has', () => {
  const srv = server()
  const old = device(srv)
  old.change('progress', prog(50, ['1', '2']))
  old.change('follow', follow(5, 'reading'))
  old.sync()
  const fresh = device(srv)
  fresh.change('progress', prog(40, ['9'])) // read before signing in
  fresh.sync()
  old.sync()
  assert.equal((old.get('progress') as ProgressRecord).read.length, 3)
  assert.equal((old.get('progress') as ProgressRecord).updatedAt, 50)
  assert.deepEqual(fresh.get('follow'), follow(5, 'reading'))
})

test('follows: the later change wins, a removal travels, and a kept follow is never lost by accident', () => {
  const srv = server()
  const a = device(srv)
  const b = device(srv)
  a.change('follow', follow(10))
  a.sync()
  b.sync()
  a.change('follow', follow(20, 'finished'))
  b.change('follow', follow(30, 'dropped'))
  a.sync()
  b.sync()
  a.sync()
  assert.equal((a.get('follow') as Follow).category, 'dropped')
  // removed on one, untouched on the other
  a.change('follow', null, 40)
  a.sync()
  b.sync()
  assert.equal(b.get('follow'), null)
  // followed again, then: removed on one at 60, changed on the other later, at 70
  a.change('follow', follow(50))
  a.sync()
  b.sync()
  a.change('follow', null, 60)
  b.change('follow', follow(70, 'plan'))
  a.sync()
  b.sync()
  a.sync()
  assert.equal((a.get('follow') as Follow).category, 'plan')
  assert.deepEqual(a.get('follow'), b.get('follow'))
})

test('a change made while saving is not forgotten', () => {
  const srv = server()
  const a = device(srv)
  const b = device(srv)
  a.change('progress', prog(1, ['1']))
  a.sync(() => a.change('progress', prog(2, ['1', '2'])))
  b.sync()
  assert.equal((b.get('progress') as ProgressRecord).updatedAt, 2)
})

test('what the server would refuse never holds up the rest', () => {
  const state = emptyState()
  const things: Record<string, Value | null> = {
    ok: { ...prog(1, []), seriesUrl: 'https://ok.example/' },
    big: {
      ...prog(
        1,
        Array.from({ length: 5000 }, (_, i) => 'x'.repeat(60) + i)
      ),
      seriesUrl: 'https://big.example/'
    },
    nul: { ...prog(1, []), seriesUrl: 'https://nul.example/', title: 'a\0b' },
    half: { ...prog(1, []), seriesUrl: 'https://half.example/', title: 'x\ud800' },
    emoji: { ...prog(1, []), seriesUrl: 'https://emoji.example/', title: 'عنوان 😀' }
  }
  for (const n of Object.keys(things)) state.dirty[idOf('progress', `https://${n}.example/`)] = 1
  state.dirty[idOf('follow', 'https://gone.example/')] = 1 // added and removed before it was saved
  const out = toSave(state, {
    get: (_k, key) => things[key.slice(8).split('.')[0]] ?? null,
    set: () => undefined
  })
  assert.deepEqual(
    out.changes.map((c) => c.key),
    ['https://ok.example/', 'https://emoji.example/']
  )
  assert.equal(Object.keys(state.dirty).length, 2)
})

test('settings are put together one by one', () => {
  assert.deepEqual(
    mergeSettings(
      { theme: 'dark', mode: 'paged' },
      { theme: 'light', mode: 'paged', only: 'here' },
      { theme: 'dark', mode: 'webtoon', more: 'x' }
    ),
    { theme: 'light', mode: 'webtoon', only: 'here', more: 'x' }
  )
  // a new device takes the account's settings, not the other way round
  assert.deepEqual(mergeSettings({ theme: 'dark' }, { theme: 'dark' }, { theme: 'light' }), {
    theme: 'light'
  })
})
