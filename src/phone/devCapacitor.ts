/*
 * Only for trying the iPhone app's screens on a computer (`npm run dev:phone`): stands in for @capacitor/core, with
 * the dev server (vite.web.config.ts, phoneDev) reading the sites instead of the phone. Never in a build.
 */
import type { YomiNative } from './native'

interface HttpOptions {
  url: string
  method?: string
}

export const CapacitorHttp = {
  async request(o: HttpOptions): Promise<{ status: number; data: string; url: string }> {
    const r = await fetch(`/dev-http?u=${encodeURIComponent(o.url)}&m=${o.method ?? 'GET'}`)
    return (await r.json()) as { status: number; data: string; url: string }
  }
}

const files = new Map<string, string>()
const dev: YomiNative = {
  // (no scripts run here: the page as sent)
  readPage: async ({ url }) => {
    const r = await CapacitorHttp.request({ url })
    return { html: r.data, finalUrl: r.url, title: '' }
  },
  savePicture: async ({ url, referer, path }) => {
    const r = await fetch(
      `/dev-save?u=${encodeURIComponent(url)}&r=${encodeURIComponent(referer ?? '')}&p=${encodeURIComponent(path)}`
    )
    if (!r.ok) throw new Error('not a picture')
    return (await r.json()) as { size: number }
  },
  writeText: async ({ path, text }) => {
    files.set(path, text)
  },
  readText: async ({ path }) => ({ text: files.get(path) ?? null }),
  remove: async ({ path }) => {
    for (const k of [...files.keys()]) if (k === path || k.startsWith(path + '/')) files.delete(k)
  },
  list: async ({ path }) => ({
    names: [...files.keys()]
      .filter((k) => k.startsWith(path + '/'))
      .map((k) => k.slice(path.length + 1))
  })
}

export function registerPlugin<T>(): T {
  return dev as unknown as T
}
