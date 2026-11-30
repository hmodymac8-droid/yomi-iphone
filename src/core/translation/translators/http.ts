// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.

/*
 * Waiting and asking the internet, both stopped at once by the caller's signal.
 */

import { TranslationError, type TranslateOptions } from '../types'

export const REQUEST_TIMEOUT = 15_000 // ms for the whole answer

/** The only place time comes from, so the tests can use a clock of their own. */
export const clock = {
  /**
   * Milliseconds. Not the time of day: changing the computer's clock must not make a pause longer.
   */
  now: (): number => performance.now(),
  /** Runs `then` in `ms` milliseconds. Returns what cancels it. */
  after(ms: number, then: () => void): () => void {
    const timer = setTimeout(then, ms)
    return () => clearTimeout(timer)
  }
}

/** `promise`, or the signal's own error as soon as it is aborted, even if `promise` never ends. */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (ms <= 0) return
  let cancel = (): void => {}
  const done = new Promise<void>((resolve) => {
    cancel = clock.after(ms, resolve)
  })
  try {
    await abortable(done, signal)
  } finally {
    cancel()
  }
}

export interface Answer {
  status: number
  /** The address that answered, after redirects. Empty when that is not known. */
  url: string
  text: string
}

/**
 * One request. Whatever its status, an answer is an answer; none at all (no connection, a
 * connection that drops halfway, 15 seconds gone by) is a 'network' error. Its words are always
 * ours, because an error from below can repeat the address, and the address can hold the text.
 */
export async function request(
  url: string,
  init: RequestInit,
  { fetch: ask = globalThis.fetch, signal }: TranslateOptions
): Promise<Answer> {
  signal?.throwIfAborted()
  const stopper = new AbortController()
  const cancel = clock.after(REQUEST_TIMEOUT, () => stopper.abort())
  const forward = (): void => stopper.abort()
  signal?.addEventListener('abort', forward, { once: true })

  const read = async (): Promise<Answer> => {
    // no-store: Electron's net.fetch must not keep an address with the reader's text in it on the
    // disk
    const response = await ask(url, { ...init, cache: 'no-store', signal: stopper.signal })
    return {
      status: response.status,
      url: response.url,
      text: await response.text()
    }
  }
  try {
    // Not only the signal given to fetch: some stop late, or not at all
    return await abortable(read(), stopper.signal)
  } catch {
    signal?.throwIfAborted()
    throw new TranslationError(
      'network',
      stopper.signal.aborted ? 'No answer in time' : 'The service could not be reached'
    )
  } finally {
    cancel()
    signal?.removeEventListener('abort', forward)
  }
}

/** A passing fault of the service's own computers: as good as no answer. */
export function throwIfDown(answer: Answer): void {
  if (answer.status >= 500) {
    throw new TranslationError('network', `The service is not working now (HTTP ${answer.status})`)
  }
}

/** The answer's JSON, or undefined when it is something else (a captcha page, an error page). */
export function parseJson(answer: Answer): unknown {
  try {
    return JSON.parse(answer.text)
  } catch {
    return undefined
  }
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
