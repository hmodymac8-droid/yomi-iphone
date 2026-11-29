/*
 * Chapters saved on this device, to read without the internet.
 *
 * The pictures come straight from the manga sites (not through the site reader, whose free plan is shared by everyone,
 * except for the few that only load that way), saved by the service worker (sw.js). Most picture servers let a browser
 * show and keep a picture but not read it: each saved picture is checked by showing it, and the browser counts about
 * 7 MB for it whatever its size. So this stays modest: one chapter at a time, three pictures at a time, with pauses,
 * only while Yomi is open.
 *
 * Everything is in this browser's own storage: 'yomi-pages' has the pictures, 'yomi-chapters' what each chapter is.
 */
import type { DownloadItem, DownloadRequest } from '../preload/index.d'
import { pictureSite } from '../core/pictureHosts'
import { keepSafe } from './account'
import * as store from './store'

export interface Reader {
  pages(url: string): Promise<string[]>
  /** The address a picture is loaded from. */
  image(url: string): string
}

const PAGES = 'yomi-pages'
const CHAPTERS = 'yomi-chapters'
const PAUSE = 1500
const TRIES = 4
const FULL = "The browser's space for Yomi is full. Delete some saved chapters, then try again."
const BROKEN = "Some pages couldn't be saved. Try again, or try this series on another site."
const CANT = "This browser can't save chapters. Try another one, and not a private window."

let reader: Reader | null = null
const watchers = new Set<(i: DownloadItem) => void>()
/** Other open tabs hear about every change. */
const others = 'BroadcastChannel' in window ? new BroadcastChannel('yomi-downloads') : null

export const supported = (): boolean => 'serviceWorker' in navigator && 'caches' in window
export const paused = (): boolean => store.read('downloadsPaused', false)
/** Whether anything is saved (known at once, before the list is read). */
export const anySaved = (): boolean => store.read('downloadsSaved', 0) > 0

// ---- the list ----
let listP: Promise<Map<string, DownloadItem>> | null = null
function all(): Promise<Map<string, DownloadItem>> {
  listP ??= (async () => {
    const map = new Map<string, DownloadItem>()
    if (!supported()) return map
    try {
      const c = await caches.open(CHAPTERS)
      for (const key of await c.keys()) {
        const i = (await (await c.match(key))?.json().catch(() => null)) as DownloadItem | null
        if (i?.id && i.dir) map.set(i.id, i)
      }
    } catch {
      /* storage blocked: nothing is saved */
    }
    return map
  })()
  return listP
}

const infoKey = (dir: string): string => `/saved/${dir}/info`
const pageKey = (dir: string, file: string): string => `/saved/${dir}/${file}`

function show(i: DownloadItem, map: Map<string, DownloadItem>): void {
  store.write('downloadsSaved', [...map.values()].filter((x) => x.status === 'done').length)
  watchers.forEach((w) => w({ ...i }))
}
/** Changes a chapter: remembers it first (`save`), then tells every screen and tab. */
async function update(i: DownloadItem, patch: Partial<DownloadItem>, save = true): Promise<void> {
  const map = await all()
  const had = map.has(i.id)
  if (save) {
    const c = await caches.open(CHAPTERS)
    await c.put(infoKey(i.dir), new Response(JSON.stringify({ ...i, ...patch })))
    if (had && !map.has(i.id)) {
      await c.delete(infoKey(i.dir)) // deleted meanwhile: it stays deleted
      return
    }
  }
  Object.assign(i, patch)
  map.set(i.id, i)
  show(i, map)
  others?.postMessage(i)
}

if (others)
  others.onmessage = (e) => {
    const i = e.data as DownloadItem
    void all().then((map) => {
      if (i.status === 'removed') map.delete(i.id)
      else map.set(i.id, i)
      show(i, map)
    })
  }

export function onDownload(cb: (i: DownloadItem) => void): () => void {
  watchers.add(cb)
  return () => watchers.delete(cb)
}
export const list = async (): Promise<DownloadItem[]> =>
  [...(await all()).values()].sort((a, b) => a.queuedAt - b.queuedAt)
export async function get(url: string): Promise<DownloadItem | null> {
  const i = (await all()).get(url)
  if (i?.status !== 'done') return null
  // (its pictures are shown by the service worker)
  await within(worker(), 5000).catch(() => undefined)
  return i
}

async function dirOf(url: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url))
  return [...new Uint8Array(hash).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---- the service worker ----
let workerP: Promise<ServiceWorker> | null = null
const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    p,
    new Promise<T>((_, no) => setTimeout(() => no(new Error('No answer in time')), ms))
  ])

/** The service worker, running and in charge of this page (it only shows saved pictures then). */
function worker(): Promise<ServiceWorker> {
  workerP ??= (async () => {
    if (!supported()) throw new Error(CANT)
    const ready = navigator.serviceWorker.ready
    try {
      await navigator.serviceWorker.register('/sw.js')
    } catch (e) {
      // without the internet, the one that is already here does
      if (!(await navigator.serviceWorker.getRegistration())) throw e
    }
    const active = (await within(ready, 60_000)).active!
    if (!navigator.serviceWorker.controller) await ask(active, { type: 'claim' })
    return active
  })().catch((e) => {
    workerP = null
    throw e
  })
  return workerP
}
if (supported())
  navigator.serviceWorker.addEventListener('controllerchange', () => (workerP = null))

interface Answer {
  ok: boolean
  size?: number
  full?: boolean
  error?: string
}
function ask(w: ServiceWorker, message: object): Promise<Answer> {
  const { port1, port2 } = new MessageChannel()
  const answer = new Promise<Answer>((yes) => (port1.onmessage = (e) => yes(e.data as Answer)))
  w.postMessage(message, [port2])
  return within(answer, 90_000).finally(() => port1.close())
}

class NoRoom extends Error {}
const noRoom = (e: unknown): boolean =>
  e instanceof NoRoom || (e as Error | null)?.name === 'QuotaExceededError'

/** Picture servers whose pictures can't be read, only kept (found out as we go). */
const closed = new Set<string>()

/** Saves one picture and makes sure it really is one. Returns its size (0: can't be known). */
async function keepPicture(r: Reader, picture: string, key: string): Promise<number> {
  const url = r.image(picture)
  const host = new URL(url, location.href).host
  const w = await worker()
  let a: Answer = { ok: false }
  if (!closed.has(host)) a = await ask(w, { type: 'keep', url, key, read: true })
  if (!a.ok && !a.full && !pictureSite(picture)) {
    a = await ask(w, { type: 'keep', url, key, read: false })
    if (a.ok && (await isPicture(key))) {
      closed.add(host)
      return 0
    }
  }
  if (a.full) throw new NoRoom(FULL)
  if (!a.ok || !(await isPicture(key))) throw new Error(BROKEN)
  return a.size ?? 0
}

function isPicture(key: string): Promise<boolean> {
  return new Promise((yes) => {
    const img = new Image()
    const end = (ok: boolean): void => {
      clearTimeout(timer)
      img.onload = img.onerror = null
      img.src = ''
      yes(ok)
    }
    const timer = setTimeout(() => end(false), 30_000)
    img.onload = () => end(img.naturalWidth > 0)
    img.onerror = () => end(false)
    img.src = key + '?check=' + Math.random() // (not from the browser's memory)
  })
}

// ---- saving ----
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const online = (): boolean => navigator.onLine !== false

/** Deletes these chapters' pictures (or series' covers). */
async function deletePages(dirs: string[]): Promise<void> {
  const gone = new Set(dirs)
  const c = await caches.open(PAGES)
  for (const key of await c.keys())
    if (gone.has(new URL(key.url).pathname.split('/')[2])) await c.delete(key)
}

/** A series' cover, so it shows without the internet too. */
async function keepCover(r: Reader, seriesUrl: string): Promise<void> {
  const cover =
    store.followGet(seriesUrl)?.cover ||
    store.progressGet(seriesUrl)?.cover ||
    store.seriesCached(seriesUrl)?.cover
  if (!cover) return
  const key = pageKey(await dirOf(seriesUrl), 'cover')
  const c = await caches.open(PAGES)
  if (await c.match(key, { ignoreVary: true })) return
  await keepPicture(r, cover, key).catch(() => c.delete(key))
}

async function run(r: Reader, i: DownloadItem): Promise<void> {
  // (cancelled, deleted or paused, here or in another tab)
  const stopped = async (): Promise<boolean> =>
    (await all()).get(i.id)?.status !== 'downloading' || paused()
  await update(i, {
    status: 'downloading',
    error: undefined,
    done: 0,
    total: 0,
    files: [],
    bytes: 0
  })
  let failure: unknown = null
  try {
    await worker()
    let pages: string[] = []
    for (const u of i.urls) {
      try {
        pages = await r.pages(u)
        if (pages.length > 0) break
      } catch (e) {
        failure = e
      }
    }
    if (pages.length === 0) throw failure ?? new Error('No pages were found in this chapter')
    failure = null
    const files = pages.map((_, n) => String(n + 1))
    let next = 0
    let bytes = 0
    let done = 0
    const one = async (): Promise<void> => {
      while (next < pages.length && failure === null && !(await stopped())) {
        const n = next++
        for (let attempt = 1; ; attempt++) {
          try {
            bytes += await keepPicture(r, pages[n], pageKey(i.dir, files[n]))
            break
          } catch (e) {
            if (noRoom(e) || attempt === TRIES || !online()) {
              failure ??= e
              return
            }
            await sleep(2000 * attempt * attempt) // (a site can stumble for a few seconds)
          }
        }
        done++
        const now = (await all()).get(i.id)
        if (now?.status === 'downloading') await update(now, { done, total: pages.length }, false)
      }
    }
    await Promise.all([one(), one(), one()])
    if (failure === null && !(await stopped())) {
      await keepCover(r, i.seriesUrl)
      const now = (await all()).get(i.id)
      if (now?.status === 'downloading') {
        await update(now, { status: 'done', files, done, total: pages.length, bytes })
        return
      }
    }
  } catch (e) {
    failure = e
  }
  await deletePages([i.dir])
  const now = (await all()).get(i.id)
  if (now?.status !== 'downloading') return
  if (failure === null || !online())
    await update(now, { status: 'queued', done: 0, total: 0 }) // on hold: it waits
  else {
    const full = noRoom(failure)
    const error = full ? FULL : failure instanceof Error ? failure.message : String(failure)
    const patch = { status: 'error', done: 0, error } as const
    await update(now, patch).catch(() => update(now, patch, false))
    // (the others would fail the same way)
    if (full) setPaused(true)
  }
}

let running = false
let again = false
/** Saves what is waiting, one chapter at a time, in one tab. */
async function pump(): Promise<void> {
  if (running) {
    again = true
    return
  }
  const r = reader
  if (!r || !supported()) return
  running = true
  const work = async (): Promise<void> => {
    // (this tab is the only one saving now: one that was being saved was cut short)
    for (const i of await list())
      if (i.status === 'downloading') await update(i, { status: 'queued', done: 0, total: 0 })
    while (!paused() && online()) {
      const next = (await list()).find((i) => i.status === 'queued')
      if (!next) return
      await run(r, next)
      await sleep(PAUSE)
    }
  }
  try {
    if (!(await list()).some((i) => i.status === 'queued' || i.status === 'downloading')) return
    if (navigator.locks) await navigator.locks.request('yomi-downloads', work)
    else await work()
  } catch {
    /* storage trouble: tried again later */
  } finally {
    running = false
    if (again) {
      again = false
      void pump()
    }
  }
}

export async function enqueue(reqs: DownloadRequest[]): Promise<void> {
  const map = await all()
  keepSafe()
  for (const [n, q] of reqs.entries()) {
    const old = map.get(q.chapterUrl)
    if (old && old.status !== 'error') continue
    const item: DownloadItem = {
      id: q.chapterUrl,
      seriesUrl: q.seriesUrl,
      seriesTitle: q.seriesTitle,
      sourceId: q.sourceId,
      referer: q.referer,
      chapterTitle: q.chapterTitle,
      urls: [q.chapterUrl, ...(q.alts ?? [])],
      dir: await dirOf(q.chapterUrl),
      status: 'queued',
      done: 0,
      total: 0,
      files: [],
      bytes: 0,
      queuedAt: Date.now() + n
    }
    if (!supported()) {
      show({ ...item, status: 'error', error: CANT }, map)
      continue
    }
    try {
      await update(item, {})
    } catch (e) {
      show({ ...item, status: 'error', error: noRoom(e) ? FULL : CANT }, map)
      return
    }
  }
  if (paused() && reqs.length > 0) setPaused(false)
  void pump()
}

export async function remove(ids: string[]): Promise<void> {
  const map = await all()
  const gone = ids.map((id) => map.get(id)).filter((i): i is DownloadItem => !!i)
  for (const i of gone) {
    map.delete(i.id)
    const last: DownloadItem = { ...i, status: 'removed' }
    show(last, map)
    others?.postMessage(last)
  }
  if (!supported()) return
  const chapters = await caches.open(CHAPTERS)
  for (const i of gone) await chapters.delete(infoKey(i.dir))
  const dirs = gone.map((i) => i.dir)
  for (const url of new Set(gone.map((i) => i.seriesUrl)))
    if (![...map.values()].some((i) => i.seriesUrl === url)) dirs.push(await dirOf(url))
  await deletePages(dirs)
}

export async function cancel(id: string): Promise<void> {
  const i = (await all()).get(id)
  if (i && (i.status === 'queued' || i.status === 'downloading')) await remove([id])
}

export function setPaused(on: boolean): boolean {
  store.write('downloadsPaused', on)
  if (!on) void pump()
  return on
}

/** Where a saved series' cover is. */
export const coverKey = async (seriesUrl: string): Promise<string> =>
  pageKey(await dirOf(seriesUrl), 'cover')

export function startDownloads(r: Reader): void {
  reader = r
  if (!supported()) return
  // (nothing saved, nothing waiting: the service worker isn't needed)
  void list().then((l) => {
    if (l.length === 0) return
    void worker().catch(() => undefined)
    void pump()
  })
  window.addEventListener('online', () => void pump())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pump()
  })
}
