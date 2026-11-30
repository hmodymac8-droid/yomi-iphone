// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type {
  SeriesTranslation,
  TranslationSettings,
  TranslationState,
  TranslationUpdate,
  TranslationView
} from '../src/core/translation/api'
import {
  TranslationError,
  type Bubble,
  type ReadPage,
  type TranslatorId
} from '../src/core/translation/types'
import { pageKey, type Cache, type Texts } from '../src/main/translation/cache'
import { languageOf, sameLanguage } from '../src/main/translation/language'
import { TranslationService } from '../src/main/translation/service'

const bubble = (text: string, kind: Bubble['kind'] = 'speech'): Bubble => ({
  kind,
  box: [0.1, 0.1, 0.2, 0.1],
  erase: [],
  shape: [],
  size: 0.02,
  background: [255, 255, 255],
  colour: [0, 0, 0],
  text
})
const pageWith = (...bubbles: (string | Bubble)[]): ReadPage => ({
  width: 800,
  height: 1200,
  bubbles: bubbles.map((b) => (typeof b === 'string' ? bubble(b) : b))
})
const src = (name: string | number): string => `mr-img://img/?u=${name}`

/** Lets everything that is under way finish, until `done`. Only setTimeout is faked, not this. */
async function until(done: () => unknown, what = 'it'): Promise<void> {
  const end = Date.now() + 3000
  while (!done()) {
    if (Date.now() > end) assert.fail(`${what} did not happen: ${done}`)
    await new Promise((r) => setImmediate(r))
  }
}
async function quiet(): Promise<void> {
  const end = Date.now() + 25
  while (Date.now() < end) await new Promise((r) => setImmediate(r))
}

class MemoryCache implements Cache {
  readings = new Map<string, ReadPage>()
  saved = new Map<string, Texts>()
  async reading(key: string): Promise<ReadPage | null> {
    return this.readings.get(key) ?? null
  }
  async saveReading(key: string, page: ReadPage): Promise<void> {
    this.readings.set(key, page)
  }
  async texts(key: string, target: string, translator: TranslatorId): Promise<Texts | null> {
    const texts = this.saved.get([key, target, translator].join())
    return texts ? new Map(texts) : null
  }
  async saveTexts(key: string, target: string, by: TranslatorId, texts: Texts): Promise<void> {
    this.saved.set([key, target, by].join(), new Map(texts))
  }
}

interface FakeRead {
  name: string
  focus: number[]
  cancelled: boolean
  partial: (page: ReadPage) => void
  /** Ends it. With nothing: cancelled. */
  end: (page: ReadPage | Error | null) => void
}

interface Request {
  translator: TranslatorId
  target: string
  texts: string[]
  key?: string
  aborted: boolean
  end: (answer?: Error) => void
}

/** A service with a reader, a translator, a cache and a clock of our own. */
class Bench {
  settings: TranslationSettings = {
    enabled: true,
    target: 'ar',
    translator: 'google',
    sounds: false,
    ahead: true,
    aheadOnBattery: false
  }
  series: SeriesTranslation = {}
  keyOfReader: string | undefined
  battery = false
  haveModels = true
  unusable: string[] = []
  now = 0
  cache = new MemoryCache()
  /** What each page says. Pages not in here say "Text of <name>". */
  pages = new Map<string, ReadPage>()
  /** The bytes of a page, when they are not simply its name. null: they cannot be had. */
  bytes = new Map<string, Uint8Array | null>()
  fetched: string[] = []
  reads: FakeRead[] = []
  requests: Request[] = []
  updates: (TranslationUpdate & { window: number })[] = []
  /** Reads and requests end by themselves. */
  auto = { read: true, translate: true }
  reading = 0
  reader = {
    running: false,
    failed: false,
    warmed: 0,
    stops: 0,
    retries: 0
  }
  service: TranslationService

  constructor() {
    const state = this.reader
    this.service = new TranslationService({
      reader: {
        get running() {
          return state.running
        },
        get failed() {
          return state.failed
        },
        warm: () => {
          state.warmed++
          state.running = true
        },
        retry: () => {
          state.retries++
          state.failed = false
        },
        stop: () => {
          state.stops++
          state.running = false
          for (const r of this.reads) r.end(null)
        },
        read: (image, focus = 0, onPartial) => {
          assert.equal(this.reading, 0, 'only one page is read at a time')
          this.reading++
          state.running = true
          const name = new TextDecoder().decode(image)
          let end: FakeRead['end'] = () => undefined
          const page = new Promise<ReadPage | null>((resolve, reject) => {
            let ended = false
            end = (result) => {
              if (ended) return
              ended = true
              this.reading--
              if (result instanceof Error) reject(result)
              else resolve(result)
            }
          })
          const one: FakeRead = {
            name,
            focus: [focus],
            cancelled: false,
            partial: (p) => onPartial?.(p),
            end
          }
          this.reads.push(one)
          if (this.auto.read) end(this.says(name))
          return {
            page,
            focus: (at) => one.focus.push(at),
            cancel: () => {
              one.cancelled = true
            }
          }
        }
      },
      cache: this.cache,
      pageBytes: async (address) => {
        const name = address.split('u=')[1]
        this.fetched.push(name)
        const bytes = this.bytes.get(name)
        return bytes === undefined ? new TextEncoder().encode(name) : bytes
      },
      translate: (translator, texts, target, { key, signal }) =>
        new Promise((resolve, reject) => {
          const request: Request = {
            translator,
            target,
            texts,
            key,
            aborted: false,
            end: (error) =>
              error ? reject(error) : resolve(texts.map((t) => `${translator}-${target}:${t}`))
          }
          signal?.addEventListener('abort', () => {
            request.aborted = true
            reject(signal.reason)
          })
          this.requests.push(request)
          if (this.auto.translate) request.end()
        }),
      settings: () => this.settings,
      series: () => this.series,
      key: () => this.keyOfReader,
      models: async () => this.haveModels,
      unusable: (code) => this.unusable.push(code),
      onBattery: () => this.battery,
      send: (window, update) => this.updates.push({ ...update, window }),
      now: () => this.now
    })
  }

  says(name: string): ReadPage {
    return this.pages.get(name) ?? pageWith(`Text of ${name}`)
  }

  open(count = 12, patch: object = {}, window = 1, id = 'a'): void {
    this.service.open(window, {
      id,
      series: 'one',
      language: 'en',
      pages: Array.from({ length: count }, (_, i) => src(i)),
      nextChapter: [],
      ...patch
    })
  }

  look(visible: number[], patch: Partial<TranslationView> = {}, window = 1, id = 'a'): void {
    this.service.view(window, {
      session: id,
      visible,
      focus: 0,
      loaded: Array.from({ length: 30 }, (_, i) => src(i)),
      readSeconds: Array.from({ length: 30 }, () => 10),
      longStrips: false,
      active: true,
      ...patch
    })
  }

  change(patch: Partial<TranslationSettings>): void {
    this.settings = { ...this.settings, ...patch }
    this.service.settingsChanged()
  }

  names(): string[] {
    return this.reads.map((r) => r.name)
  }

  sent(name: string | number, window = 1): Extract<TranslationUpdate, { type: 'page' }>[] {
    return this.updates.filter(
      (u): u is Extract<TranslationUpdate, { type: 'page' }> & { window: number } =>
        u.type === 'page' && u.src === src(name) && u.window === window
    )
  }

  state(window = 1): Extract<TranslationUpdate, { type: 'state' }> | undefined {
    return this.updates.findLast(
      (u): u is Extract<TranslationUpdate, { type: 'state' }> & { window: number } =>
        u.type === 'state' && u.window === window
    )
  }

  is(state: TranslationState, window = 1): () => boolean {
    return () => this.state(window)?.state === state
  }
}

test('the page on screen first, then what comes next, then the page before', async () => {
  const b = new Bench()
  b.open()
  assert.equal(b.state()?.state, 'idle')
  b.look([5])
  await until(b.is('idle'), 'idle')
  assert.deepEqual(b.names(), ['5', '6', '7', '8', '4'])
  assert.deepEqual(b.fetched, ['5', '6', '7', '8', '4'], 'bytes are only asked for at their turn')
  assert.deepEqual(b.sent(5)[0].page?.translations, ['google-ar:Text of 5'])
  assert.equal(b.sent(5)[0].partial, false)
  assert.equal(b.sent(5).length, 1)
  assert.deepEqual(
    b.updates.flatMap((u) => (u.type === 'state' ? [u.state] : [])),
    ['idle', 'working', 'idle']
  )
  // Nothing is done twice
  b.look([5])
  b.look([6])
  await quiet()
  assert.deepEqual(b.names(), ['5', '6', '7', '8', '4', '9'])
})

test('pages that have not loaded are not asked for', async () => {
  const b = new Bench()
  b.open()
  b.look([5], { loaded: [src(5), src(7)] })
  await quiet()
  assert.deepEqual(b.fetched, ['5', '7'])
  b.look([5], { loaded: [src(5), src(6), src(7)] })
  await until(() => b.sent(6).length === 1)
})

test('a page ahead is cancelled for one on screen, not for another page ahead', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.reads[0].end(b.says('0'))
  await until(() => b.reads.length === 2)
  assert.equal(b.reads[1].name, '1')
  b.reads[1].end(b.says('1'))
  await until(() => b.reads.length === 3)
  assert.equal(b.reads[2].name, '2')
  // On screen is done: 2 is now before 3 and 4 in another order, but goes on
  b.look([1])
  assert.equal(b.reads[2].cancelled, false)
  b.look([0])
  assert.equal(b.reads[2].cancelled, false)
  // It becomes the page on screen: it goes on too
  b.look([2], { focus: 0.4 })
  assert.equal(b.reads[2].cancelled, false)
  assert.deepEqual(b.reads[2].focus, [0, 0.4])
  // Another page on screen: this one stops, and only then the other starts
  b.look([3])
  assert.equal(b.reads[2].cancelled, true)
  await quiet()
  assert.equal(b.reads.length, 3)
  b.reads[2].end(null)
  await until(() => b.reads.length === 4)
  assert.equal(b.reads[3].name, '3')
})

test('a page that finishes although it was cancelled is kept', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.look([6])
  assert.equal(b.reads[0].cancelled, true)
  b.reads[0].end(b.says('0'))
  await until(() => b.reads.length === 2)
  b.reads[1].end(b.says('6'))
  b.look([0])
  await until(() => b.sent(0).length === 1)
  assert.equal(b.names().filter((n) => n === '0').length, 1)
})

test('the page before is read from its bottom up', async () => {
  const b = new Bench()
  b.open()
  b.look([5], { focus: 0.3 })
  await until(b.is('idle'))
  const focus = new Map(b.reads.map((r) => [r.name, r.focus[0]]))
  assert.deepEqual([focus.get('5'), focus.get('6'), focus.get('4')], [0.3, 0, 1])
})

test('two windows share the reader, and each only gets its own pages', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.reads[0].end(b.says('0'))
  await until(() => b.reads.length === 2) // a page ahead, for the first window
  b.open(1, { pages: [src('other')] }, 2)
  b.look([0], { loaded: [src('other')] }, 2)
  assert.equal(b.reads[1].cancelled, true, 'the page on screen in the other window goes first')
  b.reads[1].end(null)
  await until(() => b.reads.length === 3)
  assert.equal(b.reads[2].name, 'other')
  b.reads[2].end(b.says('other'))
  await until(() => b.sent('other', 2).length === 1)
  assert.equal(b.sent('other', 1).length, 0)
  assert.equal(b.sent(0, 2).length, 0)
  // Nobody can speak for another window's chapter
  b.service.close(2, 'a')
  const before = b.reads.length
  b.service.closeWindow(3)
  assert.equal(b.reads.length, before)
  assert.equal(b.reads.at(-1)?.cancelled, false)
})

test('closing a chapter or a window stops its work', async () => {
  for (const close of [
    (b: Bench) => b.service.close(1, 'a'),
    (b: Bench) => b.service.closeWindow(1),
    (b: Bench) => b.look([0], { active: false })
  ]) {
    const b = new Bench()
    b.auto = { read: false, translate: false }
    b.open()
    b.look([0])
    await until(() => b.reads.length === 1)
    b.reads[0].end(b.says('0'))
    await until(() => b.requests.length === 1 && b.reads.length === 2)
    close(b)
    assert.equal(b.requests[0].aborted, true)
    assert.equal(b.reads[1].cancelled, true)
    b.reads[1].end(null)
    await quiet()
    assert.equal(b.reads.length, 2)
    assert.equal(b.requests.length, 1)
    assert.equal(b.sent(0).length, 0)
  }
})

test('a window can only have so many chapters open', async () => {
  const b = new Bench()
  b.auto.read = false
  for (const id of ['a', 'b', 'c', 'd', 'e']) b.open(3, {}, 1, id)
  b.look([0])
  await quiet()
  assert.equal(b.reads.length, 0, 'the oldest was closed')
  b.look([0], {}, 1, 'b')
  await until(() => b.reads.length === 1)
})

test('translating does not hold up reading, but reading ahead waits for it', async () => {
  const b = new Bench()
  b.auto.translate = false
  b.open(20)
  b.look([0], { readSeconds: Array.from({ length: 20 }, () => 1) })
  await until(() => b.reads.length === 3)
  await quiet()
  // 0 is being translated; 1 and 2 wait for it too. A fourth would be read for nothing
  assert.deepEqual(b.names(), ['0', '1', '2'])
  assert.equal(b.requests.length, 1)
  b.look([6], { readSeconds: Array.from({ length: 20 }, () => 1) })
  await until(() => b.names().includes('6'), 'the page on screen is read all the same')
})

test('a translation is stopped for a page on screen', async () => {
  const b = new Bench()
  b.auto.translate = false
  b.open()
  b.look([0])
  await until(() => b.requests.length === 1)
  b.requests[0].end()
  await until(() => b.requests.length === 2)
  assert.deepEqual(b.requests[1].texts, ['Text of 1'])
  b.look([2])
  await until(() => b.requests.length === 3)
  assert.equal(b.requests[1].aborted, true)
  assert.deepEqual(b.requests[2].texts, ['Text of 2'])
})

test('what has been found on screen is translated at once, and never sent twice', async () => {
  const b = new Bench()
  b.auto = { read: false, translate: false }
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.reads[0].partial(pageWith('One'))
  await until(() => b.requests.length === 1)
  b.reads[0].partial(pageWith('One', 'Two'))
  b.reads[0].partial(pageWith('One', 'Two', 'Three'))
  await quiet()
  assert.equal(b.requests.length, 1)
  b.requests[0].end()
  await until(() => b.requests.length === 2)
  assert.deepEqual(b.requests[1].texts, ['Two', 'Three'])
  assert.deepEqual(b.sent(0).at(-1)?.page?.translations, ['google-ar:One', null, null])
  assert.equal(b.sent(0).at(-1)?.partial, true)
  // The page that is finished replaces all of it
  b.reads[0].end(pageWith('Three', 'Four', 'One'))
  b.requests[1].end()
  await until(() => b.requests.length === 3)
  assert.deepEqual(b.requests[2].texts, ['Four'])
  assert.equal(b.cache.saved.size, 0, 'a part of a page is never saved')
  b.requests[2].end()
  await until(() => b.sent(0).at(-1)?.partial === false)
  const last = b.sent(0).at(-1)?.page
  assert.deepEqual(last?.translations, ['google-ar:Three', 'google-ar:Four', 'google-ar:One'])
  assert.deepEqual(
    [...b.cache.saved.values()].map((t) => [...t.keys()]),
    [['Three', 'Four', 'One']]
  )
})

test('what has been found on a page ahead is not translated yet', async () => {
  const b = new Bench()
  b.auto = { read: false, translate: true }
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.reads[0].end(b.says('0'))
  await until(() => b.reads.length === 2)
  b.reads[1].partial(pageWith('Found'))
  await quiet()
  assert.deepEqual(
    b.requests.map((r) => r.texts),
    [['Text of 0']]
  )
})

test('sound effects, signs and repeated texts are not sent; the same text is not drawn', async () => {
  const b = new Bench()
  b.pages.set('0', pageWith('Hello', 'Hello', '?!', '...', '100', bubble('BOOM', 'sound')))
  b.pages.set('1', pageWith('...', bubble('BOOM', 'sound')))
  b.open(2)
  b.look([0])
  await until(b.is('idle'))
  assert.deepEqual(
    b.requests.map((r) => r.texts),
    [['Hello']]
  )
  const hello = 'google-ar:Hello'
  assert.deepEqual(b.sent(0).at(-1)?.page?.translations, [hello, hello, null, null, null, null])
  assert.equal(b.sent(1).at(-1)?.page, null, 'nothing to draw')
  assert.equal(b.sent(1).at(-1)?.partial, false)
})

test('turning sound effects on asks only for them, and off again asks for nothing', async () => {
  const b = new Bench()
  b.pages.set('0', pageWith('Hello', bubble('BOOM', 'sound')))
  b.open(1)
  b.look([0])
  await until(() => b.sent(0).length === 1)
  const { revision } = b.sent(0)[0]
  b.change({ sounds: true })
  await until(() => b.sent(0).at(-1)?.partial === false && b.sent(0).length > 1)
  assert.deepEqual(
    b.requests.map((r) => r.texts),
    [['Hello'], ['BOOM']]
  )
  assert.deepEqual(b.sent(0).at(-1)?.page?.translations, ['google-ar:Hello', 'google-ar:BOOM'])
  assert.equal(b.sent(0).at(-1)?.revision, revision + 1)
  b.change({ sounds: false })
  await quiet()
  assert.deepEqual(b.sent(0).at(-1)?.page?.translations, ['google-ar:Hello', null])
  assert.equal(b.sent(0).at(-1)?.revision, revision + 2)
  assert.equal(b.requests.length, 2)
  assert.equal(b.reads.length, 1)
  // The saved translations have both, for next time
  assert.deepEqual([...[...b.cache.saved.values()][0].keys()], ['Hello', 'BOOM'])
})

test('another language or translator: nothing is read again, what is on screen comes first', async () => {
  const b = new Bench()
  b.open()
  b.look([3])
  await until(b.is('idle'))
  const reads = b.reads.length
  const revision = b.state()?.revision as number
  b.auto.translate = false
  b.requests = []
  b.change({ target: 'fr' })
  await until(() => b.requests.length === 1)
  assert.deepEqual(b.requests[0].texts, ['Text of 3'])
  b.change({ translator: 'mymemory' })
  await until(() => b.requests.length === 2)
  assert.equal(b.requests[0].aborted, true)
  assert.deepEqual(
    [b.requests[1].translator, b.requests[1].target, b.requests[1].texts],
    ['mymemory', 'fr', ['Text of 3']]
  )
  b.requests[1].end()
  await until(() => b.sent(3).at(-1)?.revision === revision + 2)
  assert.deepEqual(b.sent(3).at(-1)?.page?.translations, ['mymemory-fr:Text of 3'])
  // Back to the first one: it was saved
  b.auto.translate = true
  b.change({ translator: 'google', target: 'ar' })
  await until(b.is('idle'))
  assert.deepEqual(b.sent(3).at(-1)?.page?.translations, ['google-ar:Text of 3'])
  assert.equal(b.reads.length, reads)
  assert.ok(
    b.requests.slice(2).every((r) => r.target !== 'ar'),
    'no new request'
  )
})

test('saved pages need neither the reader nor the translator', async () => {
  const b = new Bench()
  b.haveModels = false
  for (const name of ['0', '1']) {
    const key = await pageKey(new TextEncoder().encode(name))
    b.cache.readings.set(key, pageWith(`Text of ${name}`))
    b.cache.saved.set([key, 'ar', 'google'].join(), new Map([[`Text of ${name}`, 'saved']]))
  }
  b.open(2)
  b.look([0])
  await until(b.is('idle'))
  assert.deepEqual(b.sent(0)[0].page?.translations, ['saved'])
  assert.equal(b.reads.length + b.requests.length, 0)
})

test('the same address with another picture is another page', async () => {
  const b = new Bench()
  b.open(1)
  b.look([0])
  await until(() => b.sent(0).length === 1)
  b.service.close(1, 'a')
  b.bytes.set('0', new TextEncoder().encode('new'))
  b.open(1, {}, 1, 'again')
  b.look([0], {}, 1, 'again')
  await until(() => b.sent(0).length === 2)
  assert.deepEqual(b.sent(0)[1].page?.translations, ['google-ar:Text of new'])
})

test('a reading is saved even when its translation fails', async () => {
  const b = new Bench()
  b.auto.translate = false
  b.open(1)
  b.look([0])
  await until(() => b.requests.length === 1)
  b.requests[0].end(new TranslationError('key'))
  await until(b.is('error'))
  assert.equal(b.cache.readings.size, 1)
  assert.equal(b.cache.saved.size, 0)
})

test('only what is on screen without "ahead", and on battery', async () => {
  const b = new Bench()
  b.settings.ahead = false
  b.open()
  b.look([2, 3])
  await until(b.is('idle'))
  assert.deepEqual(b.names(), ['2', '3'])

  b.battery = true
  b.change({ ahead: true })
  await quiet()
  assert.deepEqual(b.names(), ['2', '3'])
  b.battery = false
  b.service.powerChanged()
  await until(() => b.names().length > 2)

  const c = new Bench()
  c.battery = true
  c.settings.aheadOnBattery = true
  c.open()
  c.look([0])
  await until(() => c.names().length > 1)
})

test('a slow computer reads further ahead. Pages that were saved say nothing about it', async () => {
  const readWith = async (seconds: number, saved: number): Promise<string[]> => {
    const b = new Bench()
    b.auto.read = false
    for (let i = 0; i < saved; i++) {
      const name = String(i)
      b.cache.readings.set(await pageKey(new TextEncoder().encode(name)), b.says(name))
    }
    b.open(20)
    b.look([0], { readSeconds: Array.from({ length: 20 }, () => 12) })
    for (let i = 0; !b.is('idle')() || i === 0; i++) {
      await until(() => b.reads.length > i || b.is('idle')())
      if (b.reads.length <= i) break
      b.now += seconds * 1000
      b.reads[i].end(b.says(b.reads[i].name))
      await quiet()
    }
    return b.names()
  }
  // At least 30 seconds of reading are kept ready (3 pages of 12), or 4 times what a page takes
  assert.deepEqual(await readWith(1, 0), ['0', '1', '2', '3'])
  assert.deepEqual(await readWith(20, 0), ['0', '1', '2', '3', '4', '5', '6', '7'])
  // Three quick ones out of the cache, then one slow page: its 20 seconds are what counts
  assert.deepEqual(await readWith(20, 3), ['3', '4', '5', '6', '7'])
})

// ---- languages --------------------------------------------------------------------

test('a chapter in the language already is not read, unless it is always translated', async () => {
  const b = new Bench()
  b.open(3, { language: 'ar' })
  b.look([0])
  await quiet()
  assert.equal(b.state()?.state, 'same-language')
  assert.equal(b.fetched.length, 0)
  b.series = { mode: 'always' }
  b.service.settingsChanged()
  await until(b.is('idle'))
  assert.equal(b.sent(0).length, 1)
  // Back, and once more: the window needs them again, but nothing is done again
  b.series = {}
  b.service.settingsChanged()
  assert.equal(b.state()?.state, 'same-language')
  b.series = { mode: 'always' }
  b.service.settingsChanged()
  await until(() => b.sent(0).length === 2)
  assert.equal(b.requests.length, 3)
  b.series = { mode: 'never' }
  b.service.settingsChanged()
  assert.equal(b.state()?.state, 'off')
})

test("a series' own language counts", async () => {
  const b = new Bench()
  b.series = { target: 'en' }
  b.open(1)
  b.look([0])
  assert.equal(b.state()?.state, 'same-language')
  b.series = { target: 'fr' }
  b.service.settingsChanged()
  await until(() => b.requests[0]?.target === 'fr')
})

const JAPANESE = 'これはとても長い文章ですね、そう思いませんか'

test('two pages in Japanese are enough, one is not', async () => {
  const b = new Bench()
  b.settings.target = 'ja'
  b.pages.set('0', pageWith('?!'))
  b.pages.set('1', pageWith(JAPANESE))
  b.pages.set('2', pageWith(JAPANESE))
  b.open(8, { language: null })
  b.look([0])
  await until(b.is('same-language'))
  assert.equal(b.requests.length, 0)
  assert.deepEqual(b.names(), ['0', '1', '2'])

  const c = new Bench()
  c.settings.target = 'ja'
  c.pages.set('0', pageWith(JAPANESE))
  c.pages.set('1', pageWith('This page is not in Japanese'))
  c.open(2, { language: null })
  c.look([0])
  await until(() => c.sent(0).at(-1)?.partial === false)
  await until(c.is('idle'))
  assert.deepEqual(
    c.requests.map((r) => r.texts),
    [[JAPANESE], ['This page is not in Japanese']]
  )
})

test('a language that letters do not tell is always translated', async () => {
  const b = new Bench()
  b.settings.target = 'en'
  b.open(2, { language: null })
  b.look([0])
  await until(b.is('idle'))
  assert.equal(b.requests.length, 2)
})

test('languageOf only says what is certain', () => {
  assert.equal(languageOf([JAPANESE]), 'ja')
  assert.equal(languageOf(['우리는 여기에서 기다려야 합니다']), 'ko')
  assert.equal(languageOf(['我们必须在这里等待他们回来']), 'other')
  assert.equal(languageOf(['Waiting here is all that we can do, ドキ']), 'other')
  assert.equal(languageOf(['هذه جملة عربية طويلة بما يكفي']), 'other')
  assert.equal(languageOf(['はい', '?!']), null)
  assert.ok(sameLanguage('pt-BR', 'pt'))
  assert.ok(!sameLanguage('ar', 'ary'))
})

// ---- what goes wrong --------------------------------------------------------------

test('after a limit nothing is asked until it ends, and no other translator is used', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const b = new Bench()
    b.auto.translate = false
    b.open()
    b.look([0])
    await until(() => b.requests.length === 1)
    b.requests[0].end(new TranslationError('limit', 'limit', 90))
    await until(b.is('waiting'))
    assert.equal(b.state()?.retryIn, 90)
    assert.equal(b.state()?.error, 'limit')
    await quiet()
    const reads = b.reads.length
    b.service.retry(1, 'a')
    b.look([1])
    b.now += 89_000
    mock.timers.tick(89_000)
    await quiet()
    assert.equal(b.requests.length, 1)
    assert.ok(b.reads.length <= reads + 1, 'it does not go on reading for nothing')
    b.auto.translate = true
    b.now += 1_100
    mock.timers.tick(1_100)
    await until(b.is('idle'))
    assert.ok(b.requests.every((r) => r.translator === 'google'))
  } finally {
    mock.timers.reset()
  }
})

test('without an answer it waits longer each time, and "retry" asks at once', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const b = new Bench()
    b.auto.translate = false
    b.open(1)
    b.look([0])
    const waits: (number | null)[] = []
    for (let i = 0; i < 5; i++) {
      await until(() => b.requests.length === i + 1)
      b.requests[i].end(new TranslationError('network'))
      const told = b.updates.length
      await until(() => b.updates.length > told && b.state()?.state === 'waiting')
      const wait = b.state()?.retryIn as number
      waits.push(wait)
      b.now += wait * 1000
      mock.timers.tick(wait * 1000 + 10)
    }
    assert.deepEqual(waits, [5, 15, 30, 60, 60])
    await until(() => b.requests.length === 6)
    b.requests[5].end(new TranslationError('network'))
    await until(b.is('waiting'))
    b.service.retry(1, 'a')
    await until(() => b.requests.length === 7)
    b.requests[6].end()
    await until(b.is('idle'))
  } finally {
    mock.timers.reset()
  }
})

test('an answer that makes no sense three times: that page is left alone', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const b = new Bench()
    b.auto.translate = false
    b.open(2)
    b.look([0])
    for (let i = 0; i < 3; i++) {
      await until(() => b.requests.length === i + 1)
      assert.deepEqual(b.requests[i].texts, ['Text of 0'])
      b.requests[i].end(new TranslationError('service'))
      await until(() => b.state()?.error === 'service' || i === 2)
      await quiet()
      b.now += 60_000
      mock.timers.tick(60_010)
    }
    await until(() => b.requests.length === 4)
    assert.deepEqual(b.requests[3].texts, ['Text of 1'])
    assert.equal(b.sent(0).at(-1)?.page, null)
    assert.equal(b.cache.saved.size, 0)
  } finally {
    mock.timers.reset()
  }
})

test('a language or a key that is not accepted stops it until something changes', async () => {
  const b = new Bench()
  b.settings.translator = 'deepl'
  b.auto.translate = false
  b.open()
  b.look([0])
  await until(() => b.requests.length === 1)
  b.requests[0].end(new TranslationError('key'))
  await until(b.is('error'))
  assert.equal(b.state()?.error, 'key')
  await quiet()
  const reads = b.reads.length
  b.look([1])
  b.look([2])
  await quiet()
  assert.equal(b.requests.length, 1)
  assert.equal(b.reads.length, reads)
  b.keyOfReader = 'new'
  b.service.keyChanged('deepl')
  await until(() => b.requests.length === 2)
  assert.equal(b.requests[1].key, 'new')
  b.requests[1].end(new TranslationError('language'))
  await until(() => b.state()?.error === 'language')
  b.auto.translate = true
  b.change({ translator: 'google' })
  await until(b.is('idle'))
})

test('a new key stops the request made with the old one', async () => {
  const b = new Bench()
  b.settings.translator = 'deepl'
  b.auto.translate = false
  b.open(1)
  b.look([0])
  await until(() => b.requests.length === 1)
  b.service.keyChanged('deepl')
  await until(() => b.requests.length === 2)
  assert.equal(b.requests[0].aborted, true)
})

test('a picture that cannot be opened is left alone, the others go on', async () => {
  const b = new Bench()
  b.auto.read = false
  b.bytes.set('1', null)
  b.bytes.set('2', new Uint8Array(40 * 1024 * 1024 + 1))
  b.open(4)
  b.look([0])
  await until(() => b.reads.length === 1)
  b.reads[0].end(new TranslationError('bad-image'))
  await until(() => b.reads.length === 2)
  assert.equal(b.reads[1].name, '3')
  b.reads[1].end(b.says('3'))
  await until(b.is('idle'))
  for (const name of [0, 1, 2])
    assert.deepEqual(
      b.sent(name).map((u) => u.page),
      [null]
    )
  assert.deepEqual(b.fetched, ['0', '1', '1', '2', '3'])
})

test('a page that stops the reader twice is skipped, a reader that failed waits for "retry"', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open(3)
  b.look([0])
  for (let i = 0; i < 2; i++) {
    await until(() => b.reads.length === i + 1)
    assert.equal(b.reads[i].name, '0')
    b.reads[i].end(new TranslationError('internal'))
  }
  await until(() => b.reads.length === 3)
  assert.equal(b.reads[2].name, '1')
  b.reader.failed = true
  b.reads[2].end(new TranslationError('internal'))
  await until(b.is('error'))
  assert.equal(b.state()?.error, 'internal')
  b.look([2])
  await quiet()
  assert.equal(b.reads.length, 3)
  // It does not come back by itself, even when the crashes are long ago
  b.reader.failed = false
  b.look([1])
  await quiet()
  assert.equal(b.reads.length, 3)
  b.service.retry(1, 'a')
  assert.equal(b.reader.retries, 1)
  await until(() => b.reads.length === 4)
})

test('without models, or when the process cannot be started, it says so', async () => {
  const b = new Bench()
  b.haveModels = false
  b.open()
  b.look([0])
  await until(b.is('error'))
  assert.equal(b.state()?.error, 'models')
  assert.equal(b.reads.length, 0)

  const c = new Bench()
  c.auto.read = false
  c.open()
  c.look([0])
  await until(() => c.reads.length === 1)
  c.reads[0].end(new Error('spawn failed'))
  await until(c.is('error'))
  assert.equal(c.state()?.error, 'internal')
  await quiet()
  assert.equal(c.reads.length, 1)
})

test('what was missing or did not work: it goes on once that may have changed', async () => {
  const b = new Bench()
  b.haveModels = false
  b.open()
  b.look([0])
  await until(b.is('error'))
  assert.deepEqual(b.unusable, ['models'])
  b.haveModels = true
  b.service.partsChanged() // (they were downloaded)
  await until(() => b.sent(0).length > 0)
  assert.equal(b.reader.retries, 1)

  for (const code of ['models', 'runtime'] as const) {
    const c = new Bench()
    c.auto.read = false
    c.open()
    c.look([0])
    await until(() => c.reads.length === 1)
    c.reads[0].end(new TranslationError(code))
    await until(c.is('error'))
    assert.deepEqual([c.state()?.error, c.unusable], [code, [code]])
    await quiet()
    assert.equal(c.reads.length, 1) // not tried again by itself
    c.service.partsChanged()
    await until(() => c.reads.length === 2)
  }

  // anything else is not what this is about
  const d = new Bench()
  d.auto.read = false
  d.open()
  d.look([0])
  await until(() => d.reads.length === 1)
  d.reads[0].end(new Error('spawn failed'))
  await until(d.is('error'))
  d.service.partsChanged()
  await quiet()
  assert.deepEqual([d.reads.length, d.unusable, d.reader.retries], [1, [], 0])
})

test('what the reader answers is checked', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open(1)
  b.look([0])
  for (let i = 0; i < 2; i++) {
    await until(() => b.reads.length === i + 1)
    b.reads[i].partial({ width: 1 } as unknown as ReadPage)
    b.reads[i].end({ ...pageWith('x'), width: NaN })
  }
  await until(() => b.sent(0).length === 1)
  assert.equal(b.sent(0)[0].page, null)
  assert.equal(b.cache.readings.size + b.requests.length, 0)
})

// ---- off, and getting ready --------------------------------------------------------

test('off: nothing is started, and turning it off stops everything now', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const b = new Bench()
    b.settings.enabled = false
    b.service.warm('one')
    b.open()
    b.look([0])
    mock.timers.tick(120_000)
    await quiet()
    assert.equal(b.state()?.state, 'off')
    assert.equal(b.fetched.length + b.reads.length + b.reader.warmed, 0)

    b.auto = { read: false, translate: false }
    b.change({ enabled: true })
    await until(() => b.reads.length === 1)
    b.reads[0].end(b.says('0'))
    await until(() => b.requests.length === 1 && b.reads.length === 2)
    b.change({ enabled: false })
    assert.equal(b.reader.stops, 1)
    assert.equal(b.requests[0].aborted, true)
    assert.equal(b.state()?.state, 'off')
    await quiet()
    assert.equal(b.reads.length, 2)
  } finally {
    mock.timers.reset()
  }
})

test('a series page gets the reader ready, for a minute', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const b = new Bench()
    b.service.warm('one')
    mock.timers.tick(900)
    await quiet()
    assert.equal(b.reader.warmed, 0)
    mock.timers.tick(100)
    await until(() => b.reader.warmed === 1)
    mock.timers.tick(59_000)
    assert.equal(b.reader.stops, 0)
    mock.timers.tick(1_000)
    assert.equal(b.reader.stops, 1)

    // With a chapter opened in time it stays
    b.service.warm('one')
    mock.timers.tick(1000)
    await until(() => b.reader.warmed === 2)
    b.open()
    mock.timers.tick(120_000)
    assert.equal(b.reader.stops, 1)

    // A process that was there already is left to stop by itself
    b.service.close(1, 'a')
    b.service.warm('one')
    mock.timers.tick(120_000)
    await quiet()
    assert.deepEqual([b.reader.warmed, b.reader.stops], [2, 1])

    const c = new Bench()
    c.series = { mode: 'never' }
    c.service.warm('one')
    mock.timers.tick(2000)
    await quiet()
    assert.equal(c.reader.warmed, 0)
  } finally {
    mock.timers.reset()
  }
})

test('closing Yomi stops it for good', async () => {
  const b = new Bench()
  b.auto.read = false
  b.open()
  b.look([0])
  await until(() => b.reads.length === 1)
  b.service.stop()
  assert.equal(b.reader.stops, 1)
  b.open()
  b.look([0])
  b.service.warm('one')
  await quiet()
  assert.equal(b.reads.length, 1)
})
