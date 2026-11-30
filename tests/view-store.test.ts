// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import test from 'node:test'
import type { TranslatedPage, TranslationUpdate } from '../src/core/translation/api'
import {
  Pace,
  TranslationStore,
  atMostEvery,
  stripSeconds
} from '../src/renderer/src/translationStore'

const page = (target = 'ar'): TranslatedPage => ({
  width: 100,
  height: 100,
  bubbles: [],
  target,
  translations: []
})
const pageUpdate = (patch: Partial<TranslationUpdate> = {}): TranslationUpdate =>
  ({
    type: 'page',
    session: 's',
    revision: 1,
    src: 'a',
    page: page(),
    partial: false,
    ...patch
  }) as TranslationUpdate
const stateUpdate = (patch: Partial<TranslationUpdate> = {}): TranslationUpdate =>
  ({
    type: 'state',
    session: 's',
    revision: 1,
    state: 'working',
    error: null,
    retryIn: null,
    ...patch
  }) as TranslationUpdate

test('only the page that changed is told', () => {
  const store = new TranslationStore()
  store.open('s', [])
  const told: string[] = []
  const stopA = store.subscribe('a', () => told.push('a'))
  store.subscribe('b', () => told.push('b'))
  store.subscribe('', () => told.push('progress'))
  store.apply(pageUpdate())
  assert.deepEqual(told, ['a'])
  stopA()
  store.apply(pageUpdate({ page: null }))
  assert.deepEqual(told, ['a'])
  assert.equal(store.shown('a'), null)
})

test('other sessions and older revisions are ignored', () => {
  const store = new TranslationStore()
  store.apply(pageUpdate({ session: '' }))
  store.open('s', [])
  store.apply(pageUpdate({ session: 'other' }))
  assert.equal(store.shown('a'), null)
  store.apply(pageUpdate({ revision: 3, page: page('fr') }))
  store.apply(pageUpdate({ revision: 2, page: page('ar') }))
  store.apply(stateUpdate({ revision: 2, state: 'error', error: 'key' }))
  assert.equal(store.shown('a')?.target, 'fr')
  assert.equal(store.progress().state, 'idle')
  store.close('s')
  store.apply(pageUpdate({ revision: 4, src: 'b' }))
  assert.equal(store.shown('b'), null)
})

test('a newer revision removes what is out of date', () => {
  const store = new TranslationStore()
  store.open('s', [])
  store.apply(pageUpdate())
  store.apply(pageUpdate({ src: 'b' }))
  store.apply(stateUpdate({ revision: 2 }))
  assert.equal(store.shown('a'), null)
  assert.equal(store.shown('b'), null)
})

test('a part of a page never replaces the whole of it, until it is out of date', () => {
  const store = new TranslationStore()
  const [part, whole, newer] = [page(), page(), page()]
  store.open('s', [])
  store.apply(pageUpdate({ page: part, partial: true }))
  assert.equal(store.shown('a'), part)
  store.apply(pageUpdate({ page: whole }))
  store.apply(pageUpdate({ page: part, partial: true }))
  assert.equal(store.shown('a'), whole)
  store.apply(pageUpdate({ revision: 2, page: newer, partial: true }))
  assert.equal(store.shown('a'), newer)
})

test('the next chapter keeps its first pages while it takes over, whatever its revision', () => {
  const store = new TranslationStore()
  const first = page()
  store.open('s', [])
  store.apply(pageUpdate({ revision: 5 }))
  store.apply(pageUpdate({ revision: 5, src: 'next', page: first }))
  store.close('s')
  assert.equal(store.shown('next'), first, 'still there between the two')
  store.open('t', ['next', 'next2'])
  assert.equal(store.shown('a'), null)
  assert.equal(store.shown('next'), first)
  // the new session counts from the start, and may send a part of the page first
  store.apply(stateUpdate({ session: 't' }))
  store.apply(pageUpdate({ session: 't', src: 'next', partial: true }))
  assert.equal(store.shown('next'), first)
  store.clear()
  assert.equal(store.shown('next'), null)
  assert.equal(store.progress().state, 'off')
})

test('nothing is drawn while hidden, off, or in the same language', () => {
  const store = new TranslationStore()
  store.open('s', [])
  store.apply(pageUpdate())
  let told = 0
  store.subscribe('a', () => told++)
  store.setHidden(true)
  assert.equal(store.shown('a'), null)
  store.setHidden(false)
  assert.ok(store.shown('a'))
  assert.equal(told, 2)
  for (const state of ['off', 'same-language'] as const) {
    store.apply(stateUpdate({ state }))
    assert.equal(store.shown('a'), null)
    store.apply(stateUpdate({ state: 'idle' }))
    assert.ok(store.shown('a'))
  }
})

test("'off' because this window hid it is not the same as turned off", () => {
  const store = new TranslationStore()
  store.open('s', [])
  store.apply(pageUpdate())
  store.setActive(false)
  store.apply(stateUpdate({ state: 'off' }))
  store.setActive(true)
  assert.ok(store.shown('a'), 'it comes back at once')
  store.apply(stateUpdate({ state: 'off' }))
  assert.equal(store.shown('a'), null)
})

test('when it tries again is kept as a time', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const store = new TranslationStore()
  store.open('s', [])
  store.apply(stateUpdate({ state: 'waiting', error: 'limit', retryIn: 30 }))
  assert.deepEqual(store.progress(), { state: 'waiting', error: 'limit', retryAt: 31_000 })
})

test('at most four are sent a second, the last one included', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let place = 0
  const sent: number[] = []
  const sender = atMostEvery(250, () => {
    sent.push(place)
    return true
  })
  for (let i = 0; i < 100; i++) {
    place = i
    sender.ask()
    t.mock.timers.tick(10)
  }
  assert.ok(sent.length <= 5, `${sent.length} in a second`)
  t.mock.timers.tick(1000)
  assert.equal(sent.at(-1), 99)
  const count = sent.length
  t.mock.timers.tick(5000)
  assert.equal(sent.length, count, 'nothing is sent unasked')
})

test('a place that is not ready is sent later, and nothing is sent after stop', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let ready = false
  let sent = 0
  const sender = atMostEvery(250, () => {
    if (ready) sent++
    return ready
  })
  sender.ask()
  t.mock.timers.tick(2000)
  assert.equal(sent, 0)
  ready = true
  t.mock.timers.tick(250)
  assert.equal(sent, 1)
  sender.ask()
  sender.stop()
  sender.ask()
  t.mock.timers.tick(1000)
  assert.equal(sent, 1)
})

test('the pace counts only the time the window is read', () => {
  const pace = new Pace()
  assert.equal(pace.seconds(), 10)
  let now = 0
  pace.run(true, now)
  for (let i = 0; i < 3; i++) {
    now += 3000
    pace.run(false, now) // away for an hour
    now += 3_600_000
    pace.run(true, now)
    now += 2000
    pace.move(1, now)
  }
  assert.equal(pace.seconds(), 5)
})

test('two pages at once count as two; going back or jumping does not count', () => {
  const pace = new Pace()
  pace.run(true, 0)
  pace.move(2, 12_000)
  pace.move(2, 24_000)
  assert.equal(pace.seconds(), 6)
  pace.move(-1, 64_000)
  pace.move(40, 104_000)
  pace.move(0.4, 109_000)
  pace.move(-0.1, 110_000) // a little back, as everyone does
  pace.move(0.7, 112_000)
  assert.equal(pace.seconds(), 6)
})

test('a strip takes as long as it is high; an unknown one, as the others on average', () => {
  assert.deepEqual(stripSeconds([2, null, 4], 5), [10, 15, 20])
  assert.deepEqual(stripSeconds([null, null], 8), [8, 8])
  assert.deepEqual(stripSeconds([], 8), [])
})
