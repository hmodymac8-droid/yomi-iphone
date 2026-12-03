/*
 * Chapters saved on the iPhone: real files in the app's own storage (saved/<chapter>/<page>), written by the app itself
 * so the pictures never pass through the screen's memory, and shown from there (yomi-img://saved/…).
 */
import type { DownloadItem } from '../preload/index.d'
import { NoRoom, type Shelf } from '../web/downloads'
import { Native, savedUrl } from './native'

const FULL = "Your iPhone's storage is full. Delete some saved chapters, then try again."
const BROKEN = "Some pages couldn't be saved. Try again, or try this series on another site."

const info = (dir: string): string => `chapters/${dir}.json`

export const phoneShelf: Shelf = {
  supported: () => true,
  ready: async () => undefined,
  infos: async () => {
    const { names } = await Native.list({ path: 'chapters' })
    const out: DownloadItem[] = []
    for (const n of names) {
      if (!n.endsWith('.json')) continue
      const { text } = await Native.readText({ path: 'chapters/' + n }).catch(() => ({
        text: null
      }))
      try {
        if (text) out.push(JSON.parse(text) as DownloadItem)
      } catch {
        /* a broken note: that chapter isn't listed */
      }
    }
    return out
  },
  putInfo: async (i) => {
    try {
      await Native.writeText({ path: info(i.dir), text: JSON.stringify(i) })
    } catch (e) {
      throw (e as { code?: string })?.code === 'full' ? new NoRoom(FULL) : e
    }
  },
  dropInfo: (dir) => Native.remove({ path: info(dir) }),
  keep: async (_r, picture, dir, file, referer) => {
    try {
      const { size } = await Native.savePicture({
        url: picture,
        referer: referer || undefined,
        path: `pages/${dir}/${file}`
      })
      return size
    } catch (e) {
      if ((e as { code?: string })?.code === 'full') throw new NoRoom(FULL)
      throw new Error(BROKEN, { cause: e })
    }
  },
  has: async (dir, file) => {
    const { names } = await Native.list({ path: `pages/${dir}` }).catch(() => ({
      names: [] as string[]
    }))
    return names.includes(file)
  },
  dropPicture: (dir, file) => Native.remove({ path: `pages/${dir}/${file}` }),
  dropPages: async (dirs) => {
    for (const d of dirs) await Native.remove({ path: `pages/${d}` }).catch(() => undefined)
  },
  url: (dir, file) => savedUrl(`pages/${dir}/${file}`)
}
