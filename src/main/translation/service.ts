// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Decides what is read and translated, and when. It knows nothing of Electron: all it needs is
 * given to it (see index.ts).
 *
 * Whenever something changes, pump() looks at what every open chapter wants, most urgent first, and
 * from that alone decides what to show, to start and to stop. Two things are done at a time, over
 * all the windows: one page is read (on this computer), and one page is translated (the internet).
 */
import type {
  SeriesTranslation,
  TranslatedPage,
  TranslationSession,
  TranslationSettings,
  TranslationState,
  TranslationUpdate,
  TranslationView
} from '../../core/translation/api'
import { planQueue, type AheadPage } from '../../core/translation/queue'
import {
  TranslationError,
  type ReadPage,
  type TranslateOptions,
  type TranslationErrorCode,
  type TranslatorId
} from '../../core/translation/types'
import { MAX_TRANSLATION, pageKey, type Cache, type Texts } from './cache'
import { languageOf, sameLanguage, TOLD_BY_LETTERS } from './language'
import type { PageReader, Reading } from './pageReader'
import { checkPage } from './validate'

/** Chapters one window can have open. With more, the oldest is closed. */
const MAX_SESSIONS = 4
/** Pages read ahead that may wait for their translation: more would be read for nothing. */
const MAX_UNTRANSLATED = 3
/** The same as in ocr/decode.ts, which would load sharp into this process. */
const MAX_BYTES = 40 * 1024 * 1024
const FETCH_TIMEOUT = 30_000
/** A page that stopped the reading process (or could not be had) this often is left alone. */
const MAX_CRASHES = 2
/** A page the translator answered nonsense for this often stays as it is. */
const MAX_NONSENSE = 3
/** How long to wait when the translator did not say (seconds): longer after each failure. */
const BACKOFF = [5, 15, 30, 60]
const LIMIT_WAIT = 60
const LONGEST_WAIT = 24 * 3600
/** Seconds one page is expected to take before any has been read. */
const FIRST_GUESS = 3
/** Seconds a reader is expected to stay on a page that nothing is known about. */
const USUAL_STAY = 10
const WARM_AFTER = 1000
const WARM_FOR = 60_000

export interface ServiceParts {
  reader: Pick<PageReader, 'read' | 'warm' | 'stop' | 'retry' | 'failed' | 'running'>
  cache: Cache
  /** The bytes of a page (mr-img:// address). null: they cannot be had. */
  pageBytes(src: string): Promise<Uint8Array | null>
  translate(
    translator: TranslatorId,
    texts: string[],
    target: string,
    options: TranslateOptions
  ): Promise<string[]>
  settings(): TranslationSettings
  series(name: string): SeriesTranslation
  /** The reader's own key, if there is one. */
  key(translator: TranslatorId): string | undefined
  /** Are the reading models there? */
  models(): Promise<boolean>
  /** Nothing can be read: the models are damaged, or what uses them can't start. */
  unusable?(code: 'models' | 'runtime'): void
  onBattery(): boolean
  send(window: number, update: TranslationUpdate): void
  /** Milliseconds that only go forward. */
  now?(): number
}

interface Page {
  src: string
  /** What the picture is known by: always of the same bytes that `read` came from. */
  key: string
  read: ReadPage | null
  /** What has been found so far, while it is being read. */
  partial: ReadPage | null
  /** Every translation received, in the session's language and from its translator. */
  texts: Texts
  /** Were its saved translations looked for? */
  looked: 'no' | 'now' | 'yes'
  /** Some of `texts` have not been saved. */
  unsaved: boolean
  /** There is something new to show. */
  changed: boolean
  /** Shown as it will stay, or known to have nothing. */
  done: boolean
  /** Nothing more will be tried. */
  given: boolean
  crashes: number
  nonsense: number
}

interface Session extends TranslationSession {
  window: number
  view: TranslationView | null
  loaded: Set<string>
  /** Everything known about its pages. It is gone when the chapter is closed. */
  known: Map<string, Page>
  mode: NonNullable<SeriesTranslation['mode']>
  target: string
  translator: TranslatorId
  sounds: boolean
  revision: number
  /** Goes up when the translations received so far are of no more use. */
  round: number
  /** What its first two pages with text are written in, for when the site does not say. */
  letters: string[]
  /** The translator cannot go on until something is changed ('language' or 'key'). */
  error: TranslationErrorCode | null
  wasOn: boolean
  /** The last state that was sent. */
  told: string
}

/** A page an open chapter wants. */
interface Wanted {
  session: Session
  page: Page
  visible: boolean
}

interface ReadJob {
  src: string
  stop: AbortController
  reading: Reading | null
  focus: number
}

interface TranslateJob extends Wanted {
  round: number
  translator: TranslatorId
  stop: AbortController
}

/** No more requests to a translator until then. It is kept after that, to count the failures. */
interface Pause {
  until: number
  code: TranslationErrorCode
  failures: number
}

const newPage = (src: string): Page => ({
  src,
  key: '',
  read: null,
  partial: null,
  texts: new Map(),
  looked: 'no',
  unsaved: false,
  changed: false,
  done: false,
  given: false,
  crashes: 0,
  nonsense: 0
})

/** What the promise gives; null as soon as the signal is aborted, when it fails, or after `ms`. */
function orNull<T>(promise: Promise<T>, signal: AbortSignal, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const end = (value: T | null): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      resolve(value)
    }
    const stop = (): void => end(null)
    const timer = setTimeout(stop, ms)
    signal.addEventListener('abort', stop, { once: true })
    promise.then(end, stop)
  })
}

export class TranslationService {
  private readonly parts: ServiceParts
  private readonly now: () => number
  /** The one the reader was in last comes last. */
  private sessions = new Map<string, Session>()
  private reading: ReadJob | null = null
  private translating: TranslateJob | null = null
  private pauses = new Map<TranslatorId, Pause>()
  /** How long the last pages took to read, in seconds. */
  private took: number[] = []
  /** Nothing can be read until the reader asks to try again. */
  private broken: TranslationErrorCode | null = null
  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  private warmTimer: ReturnType<typeof setTimeout> | undefined
  private stopped = false

  constructor(parts: ServiceParts) {
    this.parts = parts
    this.now = parts.now ?? (() => performance.now())
  }

  // ---- what the windows ask for (already checked: see validate.ts) ------------------

  /** A series page was opened: a chapter may be next. */
  warm(series: string): void {
    if (this.stopped || this.reading || this.sessions.size > 0) return
    if (this.modeOf(series) === 'never' || this.broken) return
    const { reader, models } = this.parts
    // (a process that is already there stops by itself when it has not been used for a while)
    if (reader.running && this.warmTimer === undefined) return
    clearTimeout(this.warmTimer)
    if (reader.running) return this.coolLater()
    this.warmTimer = setTimeout(() => {
      void models().then((found) => {
        if (!found || this.stopped || this.sessions.size > 0) return
        if (this.modeOf(series) === 'never') return
        reader.warm()
        this.coolLater()
      })
    }, WARM_AFTER)
  }

  open(window: number, opened: TranslationSession): void {
    if (this.stopped) return
    const id = `${window}:${opened.id}`
    const before = this.sessions.get(id)
    clearTimeout(this.warmTimer)
    this.warmTimer = undefined
    if (before) {
      Object.assign(before, opened)
      const pages = new Set([...opened.pages, ...opened.nextChapter])
      for (const src of before.known.keys()) if (!pages.has(src)) before.known.delete(src)
      before.told = ''
      this.configure(before)
    } else {
      const mine = [...this.sessions].filter(([, s]) => s.window === window)
      if (mine.length >= MAX_SESSIONS) this.sessions.delete(mine[0][0])
      const session: Session = {
        ...opened,
        window,
        view: null,
        loaded: new Set(),
        known: new Map(),
        mode: 'never',
        target: '',
        translator: 'google',
        sounds: false,
        revision: 0,
        round: 0,
        letters: [],
        error: null,
        wasOn: false,
        told: ''
      }
      this.sessions.set(id, session)
      this.configure(session)
    }
    this.pump()
  }

  view(window: number, view: TranslationView): void {
    const id = `${window}:${view.session}`
    const session = this.sessions.get(id)
    if (!session) return
    session.view = view
    session.loaded = new Set(view.loaded)
    if (view.active) {
      this.sessions.delete(id)
      this.sessions.set(id, session)
    }
    this.pump()
  }

  close(window: number, id: string): void {
    if (this.sessions.delete(`${window}:${id}`)) this.pump()
  }

  /** The window was closed, or is showing something else. */
  closeWindow(window: number): void {
    for (const [id, session] of this.sessions) {
      if (session.window === window) this.sessions.delete(id)
    }
    this.pump()
  }

  retry(window: number, id: string): void {
    const session = this.sessions.get(`${window}:${id}`)
    if (!session) return
    if (this.broken) {
      this.broken = null
      this.parts.reader.retry()
    }
    session.error = null
    // (a limit is the translator's own: asking before it ends would only make it longer)
    const pause = this.pauses.get(session.translator)
    if (pause && pause.code !== 'limit') this.pauses.delete(session.translator)
    for (const page of session.known.values()) {
      if (page.crashes < MAX_CRASHES && page.nonsense < MAX_NONSENSE) continue
      page.crashes = page.nonsense = 0
      page.given = page.done = false
    }
    this.pump()
  }

  // ---- what else can change ---------------------------------------------------------

  /** The settings, or a series' own choices, are not what they were. */
  settingsChanged(): void {
    for (const session of this.sessions.values()) {
      session.error = null
      this.configure(session)
    }
    if (!this.parts.settings().enabled) {
      this.broken = null
      this.rest()
    }
    this.pump()
  }

  keyChanged(translator: TranslatorId): void {
    if (this.translating?.translator === translator) this.translating.stop.abort()
    this.pauses.delete(translator) // (another key has its own limit)
    for (const session of this.sessions.values()) {
      if (session.translator === translator && session.error === 'key') session.error = null
    }
    this.pump()
  }

  /** What was missing may be there now. */
  partsChanged(): void {
    if (this.broken !== 'models' && this.broken !== 'runtime') return
    this.broken = null
    this.parts.reader.retry()
    this.pump()
  }

  powerChanged(): void {
    this.pump()
  }

  /** Yomi is closing. Nothing here is waited for. */
  stop(): void {
    this.stopped = true
    this.sessions.clear()
    this.rest()
    this.pump()
  }

  // ---- settings ---------------------------------------------------------------------

  private modeOf(series: string): Session['mode'] {
    return this.parts.settings().enabled ? (this.parts.series(series).mode ?? 'auto') : 'never'
  }

  private configure(session: Session): void {
    const { translator, sounds, target } = this.parts.settings()
    const wanted = this.parts.series(session.series).target ?? target
    session.mode = this.modeOf(session.series)
    const other = wanted !== session.target || translator !== session.translator
    if (!other && sounds === session.sounds) return
    Object.assign(session, { target: wanted, translator, sounds })
    session.revision++
    if (other) {
      session.round++
      session.error = null
    }
    for (const page of session.known.values()) {
      page.done = false
      page.changed = true
      if (!other) continue // (what was translated still counts, with or without sound effects)
      page.texts = new Map()
      page.looked = 'no'
      page.unsaved = false
      page.given = page.given && page.read === null
      page.nonsense = 0
    }
  }

  /** Stops the reading process and everything that waits. */
  private rest(): void {
    clearTimeout(this.warmTimer)
    this.warmTimer = undefined
    this.reading?.stop.abort()
    this.translating?.stop.abort()
    this.parts.reader.stop()
  }

  /** It was started for a chapter that may never be opened. */
  private coolLater(): void {
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined
      if (this.sessions.size === 0 && !this.reading) this.parts.reader.stop()
    }, WARM_FOR)
  }

  // ---- what is wanted ---------------------------------------------------------------

  /** Is the chapter still being checked for being in the reader's language already? */
  private checking(session: Session): boolean {
    return (
      session.mode === 'auto' &&
      session.language === null &&
      TOLD_BY_LETTERS.includes(session.target) &&
      session.letters.every((found) => found === session.target)
    )
  }

  private stage(session: Session): 'off' | 'same-language' | 'on' {
    if (session.mode === 'never') return 'off'
    if (session.mode === 'auto' && session.language !== null) {
      if (sameLanguage(session.language, session.target)) return 'same-language'
    } else if (this.checking(session) && session.letters.length === 2) return 'same-language'
    return 'on'
  }

  private page(session: Session, src: string): Page {
    let page = session.known.get(src)
    if (!page) session.known.set(src, (page = newPage(src)))
    return page
  }

  /** What one chapter wants, the most urgent first. */
  private wantedBy(session: Session): Wanted[] {
    const { view } = session
    const on = this.stage(session) === 'on'
    if (!on && session.wasOn) {
      // The window shows nothing now, so when it is turned on again it needs them all again
      for (const page of session.known.values()) {
        page.done = false
        page.changed = true
      }
    }
    session.wasOn = on
    if (!on || !view?.active) return []
    const ahead = (src: string, seconds = USUAL_STAY): AheadPage => ({
      key: src,
      readSeconds: seconds,
      settled: session.known.get(src)?.done ?? false
    })
    const visible = new Set(view.visible.map((at) => session.pages[at]))
    const plan = planQueue({
      pages: session.pages.map((src, at) => ahead(src, view.readSeconds[at])),
      visible: view.visible,
      nextChapter: session.nextChapter.map((src) => ahead(src)),
      translateSeconds: this.translateSeconds(),
      longStrips: view.longStrips
    })
    const settings = this.parts.settings()
    const far = settings.ahead && (settings.aheadOnBattery || !this.parts.onBattery())
    return plan
      .filter((src) => far || visible.has(src))
      .map((src) => ({ session, page: this.page(session, src), visible: visible.has(src) }))
  }

  /** What all the windows want: everything on screen first, beginning where the reader was last. */
  private wanted(): Wanted[] {
    const all = [...this.sessions.values()].reverse().flatMap((s) => this.wantedBy(s))
    return [...all.filter((w) => w.visible), ...all.filter((w) => !w.visible)]
  }

  private translateSeconds(): number {
    const sorted = [...this.took].sort((a, b) => a - b)
    return sorted[Math.floor((sorted.length - 1) / 2)] ?? FIRST_GUESS
  }

  /** Where the reader is, or will come from, on a page that is about to be read. */
  private focusOn({ session, page }: Wanted): number {
    const view = session.view as TranslationView
    const first = Math.min(...view.visible)
    const at = session.pages.indexOf(page.src)
    if (at === first) return view.focus
    return at >= 0 && at < first ? 1 : 0
  }

  // ---- the next thing to do ---------------------------------------------------------

  private pump(): void {
    clearTimeout(this.pauseTimer)
    let wanted = this.wanted()
    for (const one of wanted) this.advance(one)
    wanted = wanted.filter((one) => !one.page.done)
    this.planReading(wanted)
    this.planTranslation(wanted)
    for (const session of this.sessions.values()) {
      this.tellState(
        session,
        wanted.filter((one) => one.session === session)
      )
    }
    const ends = wanted
      .map((one) => this.pauses.get(one.session.translator)?.until ?? 0)
      .filter((until) => until > this.now())
    if (ends.length > 0) {
      const wait = Math.min(...ends) - this.now()
      this.pauseTimer = setTimeout(() => this.pump(), Math.max(10, Math.ceil(wait)))
    }
  }

  /** The texts to translate: not a sound effect (unless asked for), and not only "?!" or "...". */
  private textsOf(session: Session, read: ReadPage): string[] {
    const bubbles = read.bubbles.filter((b) => session.sounds || b.kind === 'speech')
    return [...new Set(bubbles.map((b) => b.text))].filter((text) => /\p{L}/u.test(text))
  }

  private missing({ session, page }: Wanted): string[] {
    const read = page.read ?? page.partial
    return read ? this.textsOf(session, read).filter((text) => !page.texts.has(text)) : []
  }

  /** In the reader's language, as far as can be told. If the next page is not, it is translated. */
  private held({ session, page }: Wanted): boolean {
    const read = page.read ?? page.partial
    if (!read || !this.checking(session)) return false
    const speech = read.bubbles.filter((b) => b.kind === 'speech').map((b) => b.text)
    return languageOf(speech) === session.target
  }

  /** Looks for the saved translations of a page, and shows what there is to show. */
  private advance(one: Wanted): void {
    const { session, page } = one
    if (page.given || page.read) {
      const complete = page.given || this.missing(one).length === 0
      if (!complete && page.looked === 'no') this.lookUp(session, page)
      if (complete) {
        page.done = true
        page.changed = false
        this.show(session, page, false)
        if (page.read && page.unsaved && !page.given) this.save(session, page)
        return
      }
    }
    if (!page.changed) return
    page.changed = false
    this.show(session, page, true)
  }

  private lookUp(session: Session, page: Page): void {
    const { round, target, translator } = session
    page.looked = 'now'
    void this.parts.cache.texts(page.key, target, translator).then((saved) => {
      if (session.round !== round) return
      page.looked = 'yes'
      for (const [from, to] of saved ?? []) if (!page.texts.has(from)) page.texts.set(from, to)
      if (saved) page.changed = true
      this.pump()
    })
  }

  private save(session: Session, page: Page): void {
    const texts: Texts = new Map()
    for (const { text } of (page.read as ReadPage).bubbles) {
      const translated = page.texts.get(text)
      if (translated !== undefined) texts.set(text, translated)
    }
    page.unsaved = false
    void this.parts.cache.saveTexts(page.key, session.target, session.translator, texts)
  }

  private show(session: Session, page: Page, partial: boolean): void {
    const read = page.read ?? page.partial
    const asked = new Set(read ? this.textsOf(session, read) : [])
    const translations = (read?.bubbles ?? []).map(({ text }) => {
      const translated = asked.has(text) ? page.texts.get(text)?.trim() : undefined
      // (a name, or "HA HA": the original lettering looks better than the same text again)
      return translated && translated !== text.trim() ? translated : null
    })
    const some = translations.some((t) => t !== null)
    if (partial && !some) return
    const drawn: TranslatedPage | null =
      read && some ? { ...read, target: session.target, translations } : null
    this.parts.send(session.window, {
      type: 'page',
      session: session.id,
      revision: session.revision,
      src: page.src,
      page: drawn,
      partial
    })
  }

  private paused(translator: TranslatorId): Pause | null {
    const pause = this.pauses.get(translator)
    return pause && pause.until > this.now() ? pause : null
  }

  private tellState(session: Session, wanted: Wanted[]): void {
    const { revision } = session
    let error = this.broken ?? session.error
    let until: number | null = null
    let state: TranslationState
    const stage = this.stage(session)
    const waiting = this.paused(session.translator)
    if (stage !== 'on' || (session.view && !session.view.active)) {
      state = stage === 'on' ? 'off' : stage
      error = null
    } else if (error) state = 'error'
    else if (waiting && wanted.some((one) => !this.held(one) && this.missing(one).length > 0)) {
      state = 'waiting'
      error = waiting.code
      until = waiting.until
    } else {
      const busy = wanted.some(
        (one) => !this.held(one) && (one.page.read || session.loaded.has(one.page.src))
      )
      state = busy ? 'working' : 'idle'
    }
    const told = [revision, state, error, until].join(' ')
    if (told === session.told) return
    session.told = told
    const retryIn = until === null ? null : Math.ceil((until - this.now()) / 1000)
    const update = { type: 'state', session: session.id, revision, state, error, retryIn } as const
    this.parts.send(session.window, update)
  }

  // ---- reading ----------------------------------------------------------------------

  private planReading(wanted: Wanted[]): void {
    const untranslated = wanted.filter((one) => one.page.read && !this.held(one)).length
    const next = wanted.find(
      ({ session, page, visible }) =>
        !page.read &&
        !page.given &&
        !this.broken &&
        !session.error &&
        session.loaded.has(page.src) &&
        (visible || untranslated < MAX_UNTRANSLATED)
    )
    const job = this.reading
    if (!job) {
      if (next) this.startReading(next)
      return
    }
    if (job.stop.signal.aborted) return
    // (by its address: the other window may want the same page)
    const same = wanted.find((one) => one.page.src === job.src)
    if (!same || (!same.visible && next?.visible)) {
      job.stop.abort()
      return
    }
    const focus = this.focusOn(same)
    if (focus !== job.focus) {
      job.focus = focus
      job.reading?.focus(focus)
    }
  }

  private startReading(one: Wanted): void {
    const { session, page } = one
    const job: ReadJob = {
      src: page.src,
      stop: new AbortController(),
      reading: null,
      focus: this.focusOn(one)
    }
    this.reading = job
    void this.read(job, session, page)
      .catch((e) => this.readingFailed(page, e))
      .finally(() => {
        page.partial = null
        this.reading = null
        this.pump()
      })
  }

  private async read(job: ReadJob, session: Session, page: Page): Promise<void> {
    const { cache, reader } = this.parts
    const { signal } = job.stop
    const bytes = await orNull(this.parts.pageBytes(page.src), signal, FETCH_TIMEOUT)
    if (signal.aborted) return
    if (!bytes) throw new TranslationError('network', 'The picture cannot be had')
    if (bytes.length > MAX_BYTES) throw new TranslationError('too-large')
    const key = await pageKey(bytes)
    let read = await cache.reading(key)
    if (!read) {
      if (signal.aborted) return
      if (!(await this.parts.models())) throw new TranslationError('models')
      if (signal.aborted) return
      const began = this.now()
      const reading = reader.read(bytes, job.focus, (found) => {
        if (signal.aborted) return
        page.partial = checkPage(found)
        page.changed = true
        this.pump()
      })
      job.reading = reading
      signal.addEventListener('abort', () => reading.cancel(), { once: true })
      const answer = await reading.page
      if (!answer) return // cancelled
      read = checkPage(answer)
      if (!read) throw new TranslationError('internal', 'What was read makes no sense')
      this.took = [...this.took, (this.now() - began) / 1000].slice(-5)
      // Saved before anything else: the other window, or the next chapter, may want it right away
      await cache.saveReading(key, read)
    }
    page.key = key
    page.read = read
    page.changed = true
    const speech = read.bubbles.filter((b) => b.kind === 'speech').map((b) => b.text)
    const found = languageOf(speech)
    if (found && session.letters.length < 2) session.letters.push(found)
  }

  private readingFailed(page: Page, e: unknown): void {
    const code = e instanceof TranslationError ? e.code : null
    if (code === 'bad-image' || code === 'too-large') page.given = true
    else if (code === 'models' || code === 'runtime') {
      this.broken = code
      this.parts.unusable?.(code)
    }
    // (anything that is not our own error: the process could not be started at all)
    else if (code === null || this.parts.reader.failed) this.broken = 'internal'
    if (code === 'internal' || code === 'network') {
      page.crashes++
      if (page.crashes >= MAX_CRASHES) page.given = true
    }
  }

  // ---- translating ------------------------------------------------------------------

  private planTranslation(wanted: Wanted[]): void {
    const next = wanted.find(
      (one) =>
        !one.session.error &&
        !this.paused(one.session.translator) &&
        // Pages ahead wait until they are read, so a page takes one request. On screen, what has
        // been found so far is worth one: those bubbles are whole, and are not sent again
        (one.page.read ? one.page.looked === 'yes' : one.visible) &&
        !this.held(one) &&
        this.missing(one).length > 0
    )
    const job = this.translating
    if (!job) {
      if (next) this.startTranslation(next)
      return
    }
    const same = wanted.find((one) => one.page === job.page)
    const old = job.round !== job.session.round
    if (old || !same || (!same.visible && next?.visible)) job.stop.abort()
  }

  private startTranslation(one: Wanted): void {
    const { round, translator } = one.session
    const job: TranslateJob = { ...one, round, translator, stop: new AbortController() }
    this.translating = job
    void this.translate(job)
      .catch((e) => {
        if (!job.stop.signal.aborted) this.translationFailed(job, e)
      })
      .finally(() => {
        this.translating = null
        this.pump()
      })
  }

  private async translate(job: TranslateJob): Promise<void> {
    const { session, page, round, translator } = job
    const { target } = session
    const { signal } = job.stop
    const texts = this.missing(job)
    const key = this.parts.key(translator)
    const answers = await this.parts.translate(translator, texts, target, { key, signal })
    this.pauses.delete(translator)
    if (session.round !== round) return
    texts.forEach((text, i) => page.texts.set(text, answers[i].slice(0, MAX_TRANSLATION)))
    page.nonsense = 0
    page.unsaved = page.changed = true
  }

  private translationFailed({ session, page, translator }: TranslateJob, e: unknown): void {
    const code = e instanceof TranslationError ? e.code : 'internal'
    if (code === 'language' || code === 'key') {
      session.error = code
      return
    }
    if (code !== 'limit' && code !== 'network') {
      page.nonsense++
      if (page.nonsense >= MAX_NONSENSE) page.given = true
    }
    const failures = this.pauses.get(translator)?.failures ?? 0
    const usual = code === 'limit' ? LIMIT_WAIT : BACKOFF[Math.min(failures, BACKOFF.length - 1)]
    const asked = e instanceof TranslationError ? (e.retryIn ?? usual) : usual
    const seconds = Math.min(Math.max(asked, 1), LONGEST_WAIT)
    this.pauses.set(translator, {
      until: this.now() + seconds * 1000,
      code,
      failures: failures + 1
    })
  }
}
