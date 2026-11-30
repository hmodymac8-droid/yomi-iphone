// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Starts the reading process when a page has to be read, stops it when it has not been needed for a while, and starts
 * it again (a few times) if it crashes. It knows nothing of Electron: what starts the process is given to it.
 */
import {
  TranslationError,
  type FromWorker,
  type ReadPage,
  type ToWorker
} from '../../core/translation/types'

/** What is used of Electron's UtilityProcess. */
export interface WorkerProcess {
  postMessage(message: ToWorker): void
  on(event: 'message', cb: (message: FromWorker) => void): unknown
  on(event: 'exit', cb: (code: number) => void): unknown
  kill(): boolean
}

export interface PageReaderTimes {
  /** Stopped after this long with nothing to do. */
  idle: number
  /** It must be ready within this time, */
  start: number
  /** and say something about a page within this one. */
  silence: number
  /** Crashes are counted over this time. */
  crashes: number
  /** How long to wait before starting it again, after each crash. */
  again: number[]
}

export const TIMES: PageReaderTimes = {
  idle: 3 * 60_000,
  start: 20_000,
  silence: 60_000,
  crashes: 5 * 60_000,
  again: [2_000, 10_000]
}

interface Job {
  id: number
  image: Uint8Array
  focus: number
  onPartial?: (page: ReadPage) => void
  resolve: (page: ReadPage | null) => void
  reject: (e: Error) => void
}

export interface Reading {
  /** The page, or null when it was cancelled. */
  page: Promise<ReadPage | null>
  /** Tells it the reader has moved on this page (0: top, 1: bottom). */
  focus: (at: number) => void
  cancel: () => void
}

export class PageReader {
  private readonly start: () => WorkerProcess
  private readonly times: PageReaderTimes
  private child: WorkerProcess | null = null
  private ready = false
  private job: Job | null = null
  private nextId = 1
  private crashes: number[] = []
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private watchTimer: ReturnType<typeof setTimeout> | undefined
  private againTimer: ReturnType<typeof setTimeout> | undefined

  constructor(start: () => WorkerProcess, times: PageReaderTimes = TIMES) {
    this.start = start
    this.times = times
  }

  get running(): boolean {
    return this.child !== null
  }

  get busy(): boolean {
    return this.job !== null
  }

  /** Too many crashes: nothing is read until retry(). */
  get failed(): boolean {
    this.crashes = this.crashes.filter((t) => Date.now() - t < this.times.crashes)
    return this.crashes.length > this.times.again.length
  }

  /** Starts it ahead of time, so the first page does not wait for it. */
  warm(): void {
    if (this.failed || this.againTimer) return
    if (!this.child) this.launch()
    if (!this.job) this.rest()
  }

  /** Reads one page. One at a time: wait for `page` before asking for another. */
  read(image: Uint8Array, focus = 0, onPartial?: (page: ReadPage) => void): Reading {
    if (this.job) throw new Error('A page is being read already')
    if (this.failed)
      return {
        page: Promise.reject(
          new TranslationError('internal', 'The reading process keeps crashing')
        ),
        focus: () => undefined,
        cancel: () => undefined
      }
    const id = this.nextId++
    const page = new Promise<ReadPage | null>((resolve, reject) => {
      this.job = { id, image, focus, onPartial, resolve, reject }
    })
    clearTimeout(this.idleTimer)
    if (this.child) {
      if (this.ready) this.send()
    } else if (!this.againTimer) this.launch()
    const mine = (): boolean => this.job?.id === id
    return {
      page,
      focus: (at) => {
        if (!mine()) return
        ;(this.job as Job).focus = at
        if (this.ready) this.child?.postMessage({ type: 'focus', id, focus: at })
      },
      cancel: () => {
        if (!mine()) return
        // (it stops after the slice it is on: about a second)
        if (this.ready) this.child?.postMessage({ type: 'cancel', id })
        else this.finish((j) => j.resolve(null))
      }
    }
  }

  /** After too many crashes: the reader asked to try again. */
  retry(): void {
    this.crashes = []
  }

  /** Stops it now. A page being read counts as cancelled. */
  stop(): void {
    clearTimeout(this.idleTimer)
    clearTimeout(this.watchTimer)
    clearTimeout(this.againTimer)
    this.againTimer = undefined
    const child = this.child
    this.child = null
    this.ready = false
    child?.kill()
    const job = this.job
    this.job = null
    job?.resolve(null)
  }

  private launch(): void {
    let child: WorkerProcess
    try {
      child = this.start()
    } catch (e) {
      this.finish((j) => j.reject(e instanceof Error ? e : new Error(String(e))))
      return
    }
    this.child = child
    this.ready = false
    this.watch(this.times.start)
    child.on('message', (m) => {
      if (this.child === child) this.heard(m)
    })
    child.on('exit', () => {
      if (this.child === child) this.crashed()
    })
  }

  private send(): void {
    const { id, image, focus } = this.job as Job
    this.watch(this.times.silence)
    this.child?.postMessage({ type: 'read', id, image, focus })
  }

  private heard(m: FromWorker): void {
    if (m.type === 'ready') {
      this.ready = true
      clearTimeout(this.watchTimer)
      if (this.job) this.send()
      else this.rest()
      return
    }
    if (m.type === 'error' && m.id === 0) {
      // the models would not load: starting again would not help
      const job = this.job
      this.job = null
      this.stop()
      job?.reject(new TranslationError(m.code, m.message))
      return
    }
    if (m.id !== this.job?.id) return
    if (m.type === 'partial') {
      this.watch(this.times.silence)
      this.job.onPartial?.(m.page)
    } else if (m.type === 'page') this.finish((j) => j.resolve(m.page))
    else if (m.type === 'cancelled') this.finish((j) => j.resolve(null))
    else if (m.type === 'error')
      this.finish((j) => j.reject(new TranslationError(m.code, m.message)))
  }

  private finish(settle: (job: Job) => void): void {
    const job = this.job
    this.job = null
    // (a page cancelled before it is ready: it must still become ready in time)
    if (this.ready) clearTimeout(this.watchTimer)
    this.rest()
    if (job) settle(job)
  }

  private rest(): void {
    clearTimeout(this.idleTimer)
    if (this.child) this.idleTimer = setTimeout(() => this.stop(), this.times.idle)
  }

  /** It is taken for stuck after `ms` without a word. */
  private watch(ms: number): void {
    clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => {
      const child = this.child
      this.crashed()
      child?.kill()
    }, ms)
  }

  private crashed(): void {
    clearTimeout(this.watchTimer)
    clearTimeout(this.idleTimer)
    this.child = null
    this.ready = false
    this.crashes.push(Date.now())
    const job = this.job
    this.job = null
    // The page may be what crashes it, so it is not read again by itself: whoever asked decides
    job?.reject(new TranslationError('internal', 'The reading process stopped'))
    if (this.failed) return
    const wait = this.times.again[this.crashes.length - 1] ?? 0
    clearTimeout(this.againTimer)
    this.againTimer = setTimeout(() => {
      this.againTimer = undefined
      if (this.job && !this.child) this.launch()
    }, wait)
  }
}
