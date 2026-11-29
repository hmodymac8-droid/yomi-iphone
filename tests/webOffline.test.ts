/* The service worker (src/web/sw.js): saving chapter pictures and opening Yomi without the internet. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const ORIGIN = 'https://yomi.example'
const KEY = '/saved/' + 'a'.repeat(32) + '/1'
type Handler = (e: object) => void
type Net = (url: string, init?: { mode?: string }) => Promise<Response>

/** The service worker in a pretend browser. */
function start(net: Net): {
  boxes: Map<string, Map<string, Response>>
  go(type: string, e?: object): Promise<unknown>
  open(path: string, over?: object): Promise<Response | undefined>
  keep(message: object): Promise<{ ok: boolean; size?: number; error?: string; full?: boolean }>
} {
  const boxes = new Map<string, Map<string, Response>>()
  const box = (name: string): Map<string, Response> => {
    if (!boxes.has(name)) boxes.set(name, new Map())
    return boxes.get(name)!
  }
  const on: Record<string, Handler> = {}
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: async () => undefined },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, h: Handler) => void (on[type] = h)
  }
  const code = readFileSync('src/web/sw.js', 'utf8')
    .replace("'__VERSION__'", "'v2'")
    .replace("['__FILES__']", "['/', '/assets/a.js']")
    .replace("'__ENTRY__'", "'/assets/a.js'")
  assert.ok(!code.includes("'__"), 'every value is put in (as vite.web.config.ts does)')
  runInNewContext(code, {
    self,
    caches: {
      open: async (name: string) => ({
        put: async (k: string, r: Response) => void box(name).set(k, r),
        match: async (k: string) => box(name).get(k)?.clone()
      }),
      keys: async () => [...boxes.keys()],
      delete: async (name: string) => boxes.delete(name)
    },
    fetch: (r: string | { url: string }, init?: { mode?: string }) =>
      net(typeof r === 'string' ? r : r.url, init),
    URL,
    Response,
    AbortSignal,
    Promise,
    Error,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms).unref()
  })
  return {
    boxes,
    go: async (type, e = {}) => {
      let wait: Promise<unknown> = Promise.resolve()
      on[type]({ ...e, waitUntil: (p: Promise<unknown>) => (wait = p) })
      return wait
    },
    open: async (path, over = {}) => {
      let answer: Promise<Response> | undefined
      on.fetch({
        request: {
          url: path.startsWith('http') ? path : ORIGIN + path,
          method: 'GET',
          mode: 'no-cors',
          destination: 'image',
          ...over
        },
        respondWith: (p: Promise<Response>) => (answer = Promise.resolve(p))
      })
      return answer
    },
    keep: (message) =>
      new Promise((yes) => {
        on.message({
          data: { type: 'keep', ...message },
          ports: [{ postMessage: yes }],
          waitUntil: () => undefined
        })
      })
  }
}

const page = '<script src="/assets/a.js"></script>'
const website: Net = async (url) =>
  url === '/' || url === ORIGIN + '/'
    ? new Response(page, { headers: { 'Content-Type': 'text/html' } })
    : new Response('js', { headers: { 'Content-Type': 'text/javascript' } })
const picture = (type: string, status = 200): Response =>
  new Response('12345', { status, headers: { 'Content-Type': type, Vary: 'Origin' } })

test('the website opens without the internet, and from the internet whenever it answers', async () => {
  let net: Net = website
  const sw = start((u, i) => net(u, i))
  sw.boxes.set('yomi-shell-v1', new Map())
  sw.boxes.set('yomi-pages', new Map())
  await sw.go('install')
  await sw.go('activate')
  assert.deepEqual(
    [...sw.boxes.keys()].sort(),
    ['yomi-pages', 'yomi-shell-v2'],
    'the old website goes, saved chapters stay'
  )
  const visit = { mode: 'navigate', destination: 'document' }
  net = async () => new Response('newer version')
  assert.equal(await (await sw.open('/', visit))!.text(), 'newer version')
  net = async () => new Response('broken', { status: 503 })
  assert.equal(await (await sw.open('/', visit))!.text(), page)
  net = async () => {
    throw new TypeError('no internet')
  }
  assert.equal(await (await sw.open('/', visit))!.text(), page)
  assert.equal(await (await sw.open('/assets/a.js', { destination: 'script' }))!.text(), 'js')
  // everything else is left to the browser
  for (const url of ['/assets/b.js', 'https://api.example/x', 'https://site.example' + KEY])
    assert.equal(await sw.open(url), undefined, url)
})

test('a half-updated website is never kept', async () => {
  for (const bad of [
    // another version's page
    async (u: string) => (u === '/' ? new Response('<script src="/assets/z.js">') : website(u)),
    // a missing file is answered with the page
    async (u: string) => website(u === '/' ? u : '/'),
    async (u: string) => (u === '/' ? website(u) : new Response('', { status: 404 }))
  ])
    await assert.rejects(start(bad).go('install'))
})

test('only pictures are saved, and they are only given out as pictures', async () => {
  let answer = (): Response => picture('image/webp')
  let asked: string[] = []
  const sw = start(async (url, init) => {
    asked.push(`${url} ${init?.mode}`)
    return answer()
  })
  const good = { url: 'http://pics.example/1.webp', key: KEY, read: true }
  assert.equal(JSON.stringify(await sw.keep(good)), '{"ok":true,"size":5}')
  assert.deepEqual(asked, ['https://pics.example/1.webp cors'], 'always https')
  const shown = (await sw.open(KEY))!
  assert.equal(shown.headers.get('Content-Type'), 'image/webp')
  assert.equal(shown.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(shown.headers.get('Vary'), null)
  for (const destination of ['document', 'iframe', 'script', 'object', ''])
    assert.equal((await sw.open(KEY, { destination }))!.status, 404, destination)
  assert.equal((await sw.open('/saved/other'))!.status, 404)

  for (const type of ['text/html', 'image/svg+xml', 'application/javascript', '']) {
    answer = () => picture(type)
    assert.equal((await sw.keep(good)).ok, false, type)
  }
  answer = () => picture('image/png', 403)
  assert.equal((await sw.keep(good)).error, 'HTTP 403')

  asked = []
  answer = () => picture('image/png')
  for (const bad of [
    { ...good, key: '/' },
    { ...good, key: '/assets/a.js' },
    { ...good, key: KEY + '/../x' },
    { ...good, url: 'data:text/html,x' },
    { ...good, url: 'file:///x' }
  ])
    assert.equal((await sw.keep(bad)).ok, false, JSON.stringify(bad))
  assert.deepEqual(asked, [], 'never even asked for')
  // a picture that can't be read must really be one the browser hides from us
  assert.equal((await sw.keep({ ...good, read: false })).ok, false)
})

test('a full device says so', async () => {
  const sw = start(async () => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  assert.equal((await sw.keep({ url: 'https://p.example/1', key: KEY, read: true })).full, true)
})
