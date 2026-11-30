// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The translations this window has received, kept outside React: each page listens for its own, so a new bubble
 * redraws one page and not the whole reader. No React here, so the tests can import this file.
 */
import type {
  TranslatedPage,
  TranslationState,
  TranslationUpdate
} from '../../core/translation/api'
import { readingPace } from '../../core/translation/queue'
import type { TranslationErrorCode } from '../../core/translation/types'

export interface Progress {
  state: TranslationState
  error: TranslationErrorCode | null
  /** When it tries again by itself (Date.now()), if that is known. */
  retryAt: number | null
}

const OFF: Progress = { state: 'off', error: null, retryAt: null }
const START: Progress = { state: 'idle', error: null, retryAt: null }

export class TranslationStore {
  private session = ''
  private revision = -1
  private readonly pages = new Map<string, TranslatedPage>()
  /** Pages that have arrived whole: a part of one that comes later never replaces it. */
  private readonly whole = new Set<string>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private now: Progress = OFF
  private hidden = false
  /** Whether the main process was told that the reader wants translations now. */
  private active = true

  /** Pages of the new chapter that were already translated (as the start of the next one) stay on screen. */
  open(session: string, keep: readonly string[]): void {
    this.session = session
    this.revision = -1
    const kept = new Set(keep)
    for (const src of [...this.pages.keys()]) if (!kept.has(src)) this.drop(src)
    for (const src of [...this.whole]) if (!kept.has(src)) this.whole.delete(src)
    this.setProgress(START)
  }

  /** Updates for this session are ignored from now on. Its translations stay until the next one opens. */
  close(session: string): void {
    if (this.session === session) this.session = ''
  }

  clear(): void {
    this.session = ''
    this.forget()
    this.setProgress(OFF)
  }

  apply(u: TranslationUpdate): void {
    if (!this.session || u.session !== this.session || u.revision < this.revision) return
    if (u.revision > this.revision) {
      // Another language, translator or choice: what is shown is out of date. (The first update of a session only says
      // where the count starts.)
      if (this.revision >= 0) this.forget()
      this.revision = u.revision
    }
    if (u.type === 'state') {
      // While hidden, 'off' only repeats what this window asked for
      if (u.state === 'off' && !this.active) return
      this.setProgress({
        state: u.state,
        error: u.error,
        retryAt: u.retryIn === null ? null : Date.now() + u.retryIn * 1000
      })
      return
    }
    if (u.partial && this.whole.has(u.src)) return
    if (!u.partial) this.whole.add(u.src)
    if (u.page) {
      this.pages.set(u.src, u.page)
      this.tell(u.src)
    } else this.drop(u.src)
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return
    this.hidden = hidden
    this.tellAll()
  }

  setActive(active: boolean): void {
    this.active = active
  }

  /** What to draw on this picture now. */
  shown(src: string): TranslatedPage | null {
    if (this.hidden || this.now.state === 'off' || this.now.state === 'same-language') return null
    return this.pages.get(src) ?? null
  }

  progress(): Progress {
    return this.now
  }

  /** Calls back when what is drawn on this picture may have changed ('' for progress()). */
  subscribe(src: string, cb: () => void): () => void {
    let set = this.listeners.get(src)
    if (!set) this.listeners.set(src, (set = new Set()))
    set.add(cb)
    return () => {
      set.delete(cb)
      if (set.size === 0 && this.listeners.get(src) === set) this.listeners.delete(src)
    }
  }

  private forget(): void {
    this.whole.clear()
    for (const src of [...this.pages.keys()]) this.drop(src)
  }

  private drop(src: string): void {
    if (this.pages.delete(src)) this.tell(src)
  }

  private setProgress(next: Progress): void {
    this.now = next
    this.tellAll()
  }

  private tell(src: string): void {
    for (const cb of [...(this.listeners.get(src) ?? [])]) cb()
  }

  private tellAll(): void {
    for (const src of [...this.listeners.keys()]) this.tell(src)
  }
}

/** A window reads one chapter at a time, so it has one store. */
export const translations = new TranslationStore()

export interface Sender {
  ask(): void
  stop(): void
}

/**
 * Sends at most once every `gap` ms, and always once more after the last ask(). `send` returns false when it could
 * not be done yet: it is tried again after `gap`.
 */
export function atMostEvery(gap: number, send: () => boolean): Sender {
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = -Infinity
  let stopped = false
  const run = (): void => {
    timer = undefined
    last = Date.now()
    if (!send() && !stopped) timer = setTimeout(run, gap)
  }
  return {
    ask: () => {
      if (!stopped) timer ??= setTimeout(run, Math.max(0, last + gap - Date.now()))
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
    }
  }
}

/**
 * How fast this reader reads, in seconds for one step: a page, or one screen of a long strip. Only time when the
 * reader can be reading is counted.
 */
export class Pace {
  private times: number[] = []
  private steps = 0
  private spent = 0
  private since: number | null = null

  /** The window is in front of the reader, or no longer. */
  run(on: boolean, now: number): void {
    this.count(now)
    this.since = on ? now : null
  }

  /** The reader has read this much further. Going well back, or jumping, is not reading: the step starts again. */
  move(steps: number, now: number): void {
    this.count(now)
    if (steps < -0.5 || steps > 2.5) {
      this.steps = 0
      this.spent = 0
      return
    }
    this.steps = Math.max(0, this.steps + steps)
    if (this.steps < 1) return
    this.times = [...this.times, this.spent / 1000 / this.steps].slice(-10)
    this.steps = 0
    this.spent = 0
  }

  seconds(): number {
    return readingPace(this.times)
  }

  /** The steps of another kind (pages or screens) do not compare. */
  reset(): void {
    this.times = []
    this.steps = 0
    this.spent = 0
  }

  private count(now: number): void {
    if (this.since === null) return
    this.spent += now - this.since
    this.since = now
  }
}

/** Seconds for each page of a long strip, from its height in screens (null: not known yet, so the average). */
export function stripSeconds(screens: (number | null)[], pace: number): number[] {
  const known = screens.filter((n): n is number => n !== null)
  const average = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1
  return screens.map((n) => (n ?? average) * pace)
}
