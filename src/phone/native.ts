/*
 * What the iPhone app does natively (ios/App/App/YomiNativePlugin.swift), and the two ways it reads a site's page:
 *   - plainGet: the page as the site sends it, read by the phone itself (no shared helper in between, any site)
 *   - browserGet: the page as a browser shows it, after its scripts ran, in a hidden web view (sites built in JavaScript)
 * A "verify you are human" page is never worked around: it is simply what comes back, and the callers say so.
 */
import { CapacitorHttp, registerPlugin } from '@capacitor/core'
import type { GetPage } from '../core/series'

export interface YomiNative {
  readPage(o: {
    url: string
    timeoutMs?: number
    scroll?: boolean
    script?: string
  }): Promise<{
    html: string
    finalUrl: string
    title: string
    result?: string
    scriptError?: string
  }>
  savePicture(o: { url: string; referer?: string; path: string }): Promise<{ size: number }>
  writeText(o: { path: string; text: string }): Promise<void>
  readText(o: { path: string }): Promise<{ text: string | null }>
  remove(o: { path: string }): Promise<void>
  list(o: { path: string }): Promise<{ names: string[] }>
}
export const Native = registerPlugin<YomiNative>('YomiNative')

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

/** A few requests at a time, and fewer to one site: light on the phone and polite to the sites. */
const ALL = 6
const PER_SITE = 3
let running = 0
const perSite = new Map<string, number>()
const waiting: { host: string; go: () => void }[] = []
function next(): void {
  for (let i = 0; i < waiting.length && running < ALL; i++) {
    const w = waiting[i]
    if ((perSite.get(w.host) ?? 0) >= PER_SITE) continue
    waiting.splice(i--, 1)
    running++
    perSite.set(w.host, (perSite.get(w.host) ?? 0) + 1)
    w.go()
  }
}
async function turn<T>(url: string, work: () => Promise<T>): Promise<T> {
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    throw new Error('That is not a website address.')
  }
  await new Promise<void>((go) => {
    waiting.push({ host, go })
    next()
  })
  try {
    return await work()
  } finally {
    running--
    const n = (perSite.get(host) ?? 1) - 1
    if (n > 0) perSite.set(host, n)
    else perSite.delete(host)
    next()
  }
}

export const plainGet: GetPage = (url, method = 'GET') =>
  turn(url, async () => {
    if (!/^https?:\/\//i.test(url)) throw new Error('That is not a website address.')
    const r = await CapacitorHttp.request({
      url,
      method,
      headers: {
        'User-Agent': UA,
        Accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,ar;q=0.8'
      },
      responseType: 'text',
      connectTimeout: 15000,
      readTimeout: 20000
    })
    const html = typeof r.data === 'string' ? r.data : r.data == null ? '' : JSON.stringify(r.data)
    return { status: r.status, html, finalUrl: r.url || url }
  })

/** The page after its scripts ran; `scroll` also scrolls it down, for pictures that only load when seen. */
export const browserRead = (url: string, scroll = false): ReturnType<GetPage> =>
  turn(url, async () => {
    if (!/^https?:\/\//i.test(url)) throw new Error('That is not a website address.')
    const r = await Native.readPage({ url, scroll, timeoutMs: 25000 })
    return { status: 200, html: r.html ?? '', finalUrl: r.finalUrl || url }
  })
export const browserGet: GetPage = (url) => browserRead(url, false)

/** Where a picture is shown from: the app fetches it itself, saying which site it is for (many refuse otherwise). */
export function phoneImage(img: string, referer = ''): string {
  if (!img || /^(?:data:|blob:|yomi-img:)/.test(img)) return img
  let ref = referer
  if (!ref)
    try {
      ref = new URL(img).origin + '/'
    } catch {
      return img
    }
  const q = `?u=${encodeURIComponent(img)}&r=${encodeURIComponent(ref)}`
  // (on a computer, `npm run dev:phone`: the dev server fetches it instead)
  return import.meta.env.DEV ? '/dev-img' + q : 'yomi-img://remote/' + q
}

/** Where a saved picture is shown from (yomi-img://saved/… on the phone). */
export const savedUrl = (path: string): string =>
  import.meta.env.DEV ? '/dev-saved/' + encodeURIComponent(path) : 'yomi-img://saved/' + path
