import { app, nativeImage, net, protocol, session } from 'electron'
import { join, resolve, sep } from 'path'
import { pathToFileURL } from 'url'
import { createHash } from 'crypto'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'fs/promises'
import { downloadsRoot } from './downloads'
import { ensureSession, refererHints } from './grabber'
import { unseal } from './sealed'

export const IMG_SCHEME = 'mr-img'

// Must run before app is ready.
export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: IMG_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
  ])
}

// ---- on-disk image cache: every cover/page is downloaded once, then served from disk ----
const CACHE_CAP = 500 * 1024 * 1024
const TYPES: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/avif': 'avif'
}
const MIME = Object.fromEntries(Object.entries(TYPES).map(([m, e]) => [e, m]))
const cacheDir = (): string => join(app.getPath('userData'), 'imgcache')
let writes = 0

function cachePath(url: string, ext: string): string {
  const key = createHash('sha1').update(url).digest('hex')
  return join(cacheDir(), key.slice(0, 2), `${key}.${ext}`)
}

/** The picture as it is, for a Response (a view of the same memory: copying every page was extra work for the
 * main process, and extra garbage to clear while you scroll). */
const bytes = (b: Buffer): Uint8Array<ArrayBuffer> =>
  new Uint8Array(b.buffer, b.byteOffset, b.byteLength) as Uint8Array<ArrayBuffer>

// The disk cache is read and written in the background (never while the app waits), so covers arriving while you
// scroll don't make it stutter. extOf remembers which kind of file each cached image is, to find it in one go.
const extOf = new Map<string, string>()

async function cacheGet(url: string): Promise<{ buf: Buffer; type: string } | null> {
  const known = extOf.get(url)
  for (const ext of known ? [known] : Object.keys(MIME)) {
    try {
      const buf = await readFile(cachePath(url, ext))
      extOf.set(url, ext)
      return { buf, type: MIME[ext] }
    } catch {
      /* not this kind */
    }
  }
  extOf.delete(url)
  return null
}

function cachePut(url: string, type: string, buf: Buffer): void {
  const ext = TYPES[type]
  if (!ext || buf.length < 200 || buf.length > 12 * 1024 * 1024) return
  const p = cachePath(url, ext)
  void mkdir(join(p, '..'), { recursive: true })
    .then(() => writeFile(p, buf))
    .then(() => {
      extOf.set(url, ext)
      if (++writes % 150 === 0) setTimeout(() => void trimCache(), 2000)
    })
    .catch(() => undefined) // the cache is best-effort
}

/**
 * Delete the oldest cached images once the cache grows past its cap. It looks at every cached file, so it runs in the
 * background a few files at a time: done in one go it held the main process (and every picture it hands out) for a
 * moment every 150 pictures, which showed as a stall while reading.
 */
let trimming = false
async function trimCache(): Promise<void> {
  if (trimming) return
  trimming = true
  try {
    const files: { p: string; size: number; t: number }[] = []
    let total = 0
    for (const d of await readdir(cacheDir())) {
      const dir = join(cacheDir(), d)
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        continue // not a folder
      }
      for (let i = 0; i < names.length; i += 32) {
        const batch = names.slice(i, i + 32).map((f) => join(dir, f))
        const sts = await Promise.all(batch.map((f) => stat(f).catch(() => null)))
        sts.forEach((st, j) => {
          if (!st?.isFile()) return
          files.push({ p: batch[j], size: st.size, t: st.mtimeMs })
          total += st.size
        })
      }
    }
    if (total <= CACHE_CAP) return
    files.sort((x, y) => x.t - y.t)
    for (const f of files) {
      if (total <= CACHE_CAP * 0.8) break
      await unlink(f.p).catch(() => undefined)
      total -= f.size
    }
  } catch {
    /* ignore: tried again later */
  } finally {
    trimming = false
  }
}

// ---- politeness: a few requests at a time per image server, so a screen full of covers can't trip rate limits ----
const MAX_PER_HOST = 6
const active = new Map<string, number>()
const waiting = new Map<string, (() => void)[]>()

async function withHostSlot<T>(host: string, fn: () => Promise<T>): Promise<T> {
  while ((active.get(host) ?? 0) >= MAX_PER_HOST) {
    await new Promise<void>((r) => waiting.set(host, [...(waiting.get(host) ?? []), r]))
  }
  active.set(host, (active.get(host) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    active.set(host, (active.get(host) ?? 1) - 1)
    waiting.get(host)?.shift()?.()
  }
}

async function fetchRemote(target: string, referer: string | undefined): Promise<Response> {
  ensureSession() // makes sure the browser-like header hook is installed
  const ses = session.fromPartition('persist:sources')
  const host = new URL(target).hostname
  return withHostSlot(host, async () => {
    // Electron blocks a Referer set through fetch(); the header hook in grabber.ts adds it from this table.
    if (referer) refererHints.set(target, referer)
    try {
      let res = await ses.fetch(target)
      // rate-limited or a hiccup: wait a moment and try again, up to twice
      for (let i = 0; i < 2 && (res.status === 429 || res.status >= 500); i++) {
        await new Promise((r) => setTimeout(r, 800 * (i + 1)))
        res = await ses.fetch(target)
      }
      return res
    } finally {
      refererHints.delete(target)
    }
  })
}

/*
 * Covers (&c=1) are shown on cards about 200 px wide. Some sites send the full poster (up to 4,600 px), which the screen
 * then keeps in memory at full size. A big JPEG or PNG cover is shrunk to COVER_W px wide once, when it is first
 * downloaded, and the small copy is what gets cached and shown. Other kinds (WebP, AVIF, GIF) are passed on as they are.
 */
const COVER_W = 400
function shrinkCover(buf: Buffer, type: string): { buf: Buffer; type: string } {
  if (type !== 'image/jpeg' && type !== 'image/png') return { buf, type }
  try {
    const img = nativeImage.createFromBuffer(buf)
    if (img.isEmpty()) return { buf, type }
    const { width } = img.getSize()
    if (width <= COVER_W * 1.2) return { buf, type }
    const small = img.resize({ width: COVER_W, quality: 'good' }).toJPEG(86)
    return small.length > 0 && small.length < buf.length ? { buf: small, type: 'image/jpeg' } : { buf, type }
  } catch {
    return { buf, type }
  }
}

/** A picture that was asked for, or what to answer instead. */
type Fetched = { buf: Buffer; type: string } | { status: number; text: string }

async function fetchPicture(
  target: string,
  referer: string | undefined,
  key: string,
  cover: boolean
): Promise<Fetched> {
  try {
    const res = await fetchRemote(target, referer)
    if (!res.ok) return { status: res.status, text: `upstream ${res.status}` }
    // (an encrypted picture comes as plain bytes: decrypted here, see sealed.ts)
    const got = unseal(
      target,
      Buffer.from(await res.arrayBuffer()),
      (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    )
    if (!got.type.startsWith('image/')) return { status: 502, text: 'upstream not an image' }
    const out = cover ? shrinkCover(got.buf, got.type) : got
    cachePut(key, out.type, out.buf)
    return out
  } catch {
    return { status: 502, text: 'fetch failed' }
  }
}

// The same picture asked for again while it is still on its way (the reader shows it, finds its white borders and
// translates it) is downloaded once. Every request makes its own Response from it.
const onTheWay = new Map<string, Promise<Fetched>>()

function fetchOnce(
  target: string,
  referer: string | undefined,
  key: string,
  cover: boolean
): Promise<Fetched> {
  const id = key + '\n' + (referer ?? '')
  let p = onTheWay.get(id)
  if (!p) {
    p = fetchPicture(target, referer, key, cover).finally(() => onTheWay.delete(id))
    onTheWay.set(id, p)
  }
  return p
}

// Two kinds of URLs:
//   mr-img://img/?u=<image url>&r=<referer url>   remote image (cached on disk after the first download)
//   mr-img://local/?f=<dir>/<file>                a page saved by the download manager
export function installImageProxy(): void {
  // The renderer lives in the default session, so the scheme is registered there;
  // the actual fetch goes through the "sources" session (shares cookies with the grabber).
  protocol.handle(IMG_SCHEME, async (req) => {
    const url = new URL(req.url)

    if (url.hostname === 'local') {
      const rel = url.searchParams.get('f') ?? ''
      const root = resolve(downloadsRoot())
      const full = resolve(join(root, rel))
      // never serve anything outside the downloads folder
      if (!full.startsWith(root + sep)) return new Response('forbidden', { status: 403 })
      try {
        return await net.fetch(pathToFileURL(full).toString())
      } catch {
        return new Response('not found', { status: 404 })
      }
    }

    const target = url.searchParams.get('u')
    const referer = url.searchParams.get('r') ?? undefined
    if (!target || !/^https?:/i.test(target)) return new Response('bad request', { status: 400 })

    const cover = url.searchParams.get('c') === '1'
    const key = cover ? target + '#cover' : target // the small cover copy is cached apart from the original
    const cached = await cacheGet(key)
    if (cached) return new Response(bytes(cached.buf), { headers: { 'content-type': cached.type, 'cache-control': 'max-age=31536000' } })
    if (cover) {
      // the original is already saved from before: make the small copy from it instead of downloading again
      const orig = await cacheGet(target)
      if (orig) {
        const s = shrinkCover(orig.buf, orig.type)
        cachePut(key, s.type, s.buf)
        return new Response(bytes(s.buf), { headers: { 'content-type': s.type, 'cache-control': 'max-age=31536000' } })
      }
    }

    const got = await fetchOnce(target, referer, key, cover)
    try {
      if ('status' in got) return new Response(got.text, { status: got.status })
      return new Response(bytes(got.buf), { headers: { 'content-type': got.type, 'cache-control': 'max-age=31536000' } })
    } catch {
      return new Response('fetch failed', { status: 502 }) // (a status like 304 cannot be passed on with a text)
    }
  })
}

/**
 * A cover as a picture for a Windows notice (new chapters): the small cached copy when there is one, else it is
 * downloaded (and cached) like a cover card would. Null when it can't be had within a few seconds.
 */
export async function coverBytes(
  url: string,
  referer: string | undefined
): Promise<{ buf: Buffer; type: string } | null> {
  if (!/^https?:/i.test(url)) return null
  const key = url + '#cover'
  const hit = (await cacheGet(key)) ?? (await cacheGet(url))
  if (hit) return hit
  try {
    const res = await Promise.race([
      fetchRemote(url, referer),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('slow')), 8000))
    ])
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!res.ok || !type.startsWith('image/')) return null
    const s = shrinkCover(Buffer.from(await res.arrayBuffer()), type)
    cachePut(key, s.type, s.buf)
    return s
  } catch {
    return null
  }
}
