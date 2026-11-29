/*
 * Putting the website on a phone's home screen (or a computer's desktop), where it opens like an app. The browser does
 * the installing (public/manifest.webmanifest tells it how): Chrome, Edge and Samsung Internet can be asked to by a
 * button, others (iPhone) only from their own menu. Nothing runs in the background.
 */
export interface InstallApi {
  /** 'button': install() works now. 'menu': only from the browser's menu. 'done': this is the installed app. */
  state(): 'button' | 'menu' | 'done'
  /** An iPhone or iPad, where it is in the Share menu. */
  apple: boolean
  install(): Promise<void>
  onState(cb: () => void): () => void
}

/** What Chrome and the like hand over when the site can be installed. */
interface InstallEvent extends Event {
  prompt(): Promise<unknown>
}

let offer: InstallEvent | null = null
let installed = false
const watchers = new Set<() => void>()
const tell = (): void => watchers.forEach((w) => w())

const standalone = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

export const installApi: InstallApi = {
  state: () => (installed || standalone() ? 'done' : offer ? 'button' : 'menu'),
  // (an iPad says it is a Mac, but a Mac has no touch screen)
  apple:
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1),
  install: async () => {
    const e = offer
    // (it can only be used once)
    offer = null
    tell()
    await e?.prompt().catch(() => undefined)
  },
  onState: (cb) => {
    watchers.add(cb)
    return () => watchers.delete(cb)
  }
}

/** Must run before the browser makes its offer, so as early as possible. */
export function startInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // no banner over what you are reading: the button in Settings asks
    offer = e as InstallEvent
    tell()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    offer = null
    tell()
  })
}
