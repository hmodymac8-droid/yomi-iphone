/* eslint-disable @typescript-eslint/explicit-function-return-type -- (plain JavaScript) */
/*
 * Reading without the internet (a service worker). It only starts once someone saves a chapter (downloads.ts). It:
 *   - keeps a copy of the website itself, only used when the internet doesn't answer: the page always comes from the
 *     internet first, so nobody gets stuck on an old version
 *   - saves chapter pictures when Yomi's own page asks, and shows them again
 * It never touches anything else (the catalog, the account, the manga sites).
 *
 * Saved pictures are only ever given out as pictures, so a site can't have a page of its own open under Yomi's
 * address. It is the only part that may connect to picture servers: see securityHeaders in vite.web.config.ts.
 *
 * The build puts the website's files in the three values below.
 */
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
const ENTRY = '__ENTRY__'

const SHELL = 'yomi-shell-' + VERSION
const PAGES = 'yomi-pages'
const SAVED = /^\/saved\/[0-9a-f]{32}\/(?:cover|\d{1,4})$/
const PICTURE = /^image\/(?:jpeg|png|webp|gif|avif)$/

async function keepWebsite() {
  const shell = await caches.open(SHELL)
  await Promise.all(
    FILES.map(async (file) => {
      const res = await fetch(file, { cache: 'no-cache' })
      const type = res.headers.get('Content-Type') || ''
      // (a missing file is answered with the page itself)
      if (!res.ok || (file !== '/' && type.includes('text/html')))
        throw new Error('missing ' + file)
      // while a new version is being put online, the page and its files can be of different ones
      if (file === '/' && !(await res.clone().text()).includes(ENTRY)) throw new Error('mixed')
      await shell.put(file, res)
    })
  )
}

self.addEventListener('install', (e) => {
  e.waitUntil(keepWebsite().then(() => self.skipWaiting()))
})
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('yomi-shell-') && name !== SHELL) await caches.delete(name)
      await self.clients.claim()
    })()
  )
})

async function page(request) {
  const kept = async () => (await caches.open(SHELL)).match('/', { ignoreVary: true })
  const fresh = fetch(request).then((r) => {
    if (r.status >= 500) throw new Error('the website is down')
    return r
  })
  // (very slow internet counts as none)
  const slow = new Promise((resolve) => setTimeout(resolve, 5000)).then(kept)
  try {
    return (await Promise.race([fresh, slow])) || (await fresh)
  } catch (err) {
    const copy = await kept()
    if (copy) return copy
    throw err
  }
}

const notFound = () => new Response(null, { status: 404 })

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (url.origin !== self.location.origin || e.request.method !== 'GET') return
  if (url.pathname.startsWith('/saved/')) {
    e.respondWith(
      e.request.destination === 'image' && SAVED.test(url.pathname)
        ? caches
            .open(PAGES)
            .then((c) => c.match(url.pathname, { ignoreVary: true }))
            .then((r) => r || notFound())
        : notFound()
    )
  } else if (e.request.mode === 'navigate') {
    if (FILES.includes('/')) e.respondWith(page(e.request))
  } else if (FILES.includes(url.pathname)) {
    e.respondWith(
      caches
        .open(SHELL)
        .then((c) => c.match(url.pathname, { ignoreVary: true }))
        .then((r) => r || fetch(e.request))
    )
  }
})

/**
 * Saves one picture. `read`: its server lets us read it, so it is checked here and takes its real size. Otherwise the
 * browser keeps it without showing us what is in it, and the page checks that it is a picture by showing it.
 */
async function keep({ url, key, read }) {
  const from = new URL(url, self.location.origin)
  if (from.protocol === 'http:' && from.origin !== self.location.origin) from.protocol = 'https:'
  if (!/^https?:$/.test(from.protocol) || !SAVED.test(key)) throw new Error('not allowed')
  const res = await fetch(from.href, {
    mode: read ? 'cors' : 'no-cors',
    // (a copy the browser already has from showing it may not be readable)
    cache: read ? 'reload' : 'default',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(60_000)
  })
  const pages = await caches.open(PAGES)
  if (!read) {
    if (res.type !== 'opaque') throw new Error('not allowed')
    await pages.put(key, res)
    return 0
  }
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const type = (res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase()
  if (!PICTURE.test(type)) throw new Error('not a picture')
  const body = await res.blob()
  await pages.put(
    key,
    new Response(body, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' } })
  )
  return body.size
}

self.addEventListener('message', (e) => {
  const port = e.ports[0]
  if (!e.data || !port) return
  if (e.data.type === 'claim')
    e.waitUntil(self.clients.claim().then(() => port.postMessage({ ok: true })))
  else if (e.data.type === 'keep')
    e.waitUntil(
      keep(e.data).then(
        (size) => port.postMessage({ ok: true, size }),
        (err) =>
          port.postMessage({
            ok: false,
            full: err?.name === 'QuotaExceededError',
            error: String(err?.message || err)
          })
      )
    )
})
