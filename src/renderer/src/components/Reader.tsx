import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import ZoomLens from './ZoomLens'
import { IS_PHONE, OpenChapter, OpenSeries, chapterNumber, localPage, pageSrc } from '../lib'
import { Icon } from './Icon'
import { ThemeToggle } from './ThemeToggle'
import { TranslationButton, TranslationMenu, TranslationNote } from './TranslationControls'
import TranslationLayer from './TranslationLayer'
import { TranslationDialog } from './TranslationSettings'
import { findBorders, type Insets } from '../pagetools'
import type { DownloadItem } from '../../../preload/index.d'
import { isRtl, t } from '../i18n'
import { useChapterTranslation, type PagesFrom } from '../useChapterTranslation'
import {
  ORIGINAL_DEFAULTS,
  loadSeriesOverride,
  resolveReaderSettings,
  saveSeriesOverride,
  seriesKey,
  snapSpreadStart,
  spreadView,
  type Dir,
  type Mode,
  type SeriesReaderOverride,
  type SeriesType
} from '../readerSettings'

// Page width control: 480 to 1100 px in steps of 80 (Ctrl + wheel and the + / - keys use the same steps).
/** A touch screen (a phone or tablet): no mouse to bring the bar back, so a tap or scrolling up does. */
const TOUCH =
  IS_PHONE ||
  (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) ||
  (typeof window !== 'undefined' && 'ontouchstart' in window)

const WMIN = 480
const WMAX = 1100
const WSTEP = 80
const clampW = (n: number): number => Math.max(WMIN, Math.min(WMAX, n))

type Bg = 'dark' | 'black' | 'sepia'
type Tone = 'off' | 'warm' | 'dim' | 'gray'
const TONES = ['off', 'warm', 'dim', 'gray'] as const
// shown through t() where it is drawn
const TONE_NAMES: Record<Tone, string> = {
  off: 'Original',
  warm: 'Warm (night)',
  dim: 'Dim',
  gray: 'Gray'
}
const TONE_FILTER: Record<Tone, string> = {
  off: '',
  warm: 'sepia(0.35) saturate(1.1) brightness(0.92)',
  dim: 'brightness(0.72)',
  gray: 'grayscale(1)'
}
// Auto-scroll speeds, in pixels per second
// 20 steps from slow (12 px/s) to fast (about 280 px/s), each about a fifth faster than the one before
const SPEEDS = Array.from({ length: 20 }, (_, i) => Math.round(12 * Math.pow(1.18, i)))

// Page brightness, in percent: the lowest it goes and how much one press of [ or ] changes it
const BRIGHT_MIN = 15
const BRIGHT_STEP = 5

// Reader settings are remembered between chapters and launches (per viewer, so plain localStorage is enough).
function saved<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem('reader.' + key)
    return allowed.includes(v as T) ? (v as T) : fallback
  } catch {
    return fallback
  }
}
function savedNum(key: string, min: number, max: number, fallback: number): number {
  try {
    const raw = localStorage.getItem('reader.' + key)
    const n = Number(raw)
    return raw !== null && Number.isFinite(n) && n >= min && n <= max ? n : fallback
  } catch {
    return fallback
  }
}
function remember(key: string, value: string | number): void {
  try {
    localStorage.setItem('reader.' + key, String(value))
  } catch {
    /* private window or blocked storage: the setting just won't stick */
  }
}

interface Props {
  chapter: OpenChapter
  series: OpenSeries
  onBack: () => void
  onNavigate: (c: OpenChapter) => void
  /** Small always-on-top window: keep the bar, drop the extra controls. */
  compact?: boolean
}

/** How far down the scrolling area an element inside it starts. */
function topIn(scroller: HTMLElement, el: HTMLElement): number {
  return scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
}

/** The site a saved chapter comes from; null when it can be another one (it was saved from there, or may have been). */
function savedFrom(dl: DownloadItem): string | null {
  return dl.notice || dl.urls.length !== 1 ? null : dl.sourceId
}

/** The next chapter's first pages, shown under the end of the one you read. */
interface Preview {
  url: string
  title: string
  pages: string[]
  referer: string
  /** The site they come from; null when that is not known for sure. */
  site: string | null
}

export default function Reader({
  chapter,
  series,
  onBack,
  onNavigate,
  compact = false
}: Props): React.JSX.Element {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [title, setTitle] = useState('')
  const [pages, setPages] = useState<string[]>([])
  // Layout is chosen per series: the series' own choice, else its type's default, else these global settings.
  const [gMode, setGMode] = useState<Mode>(() =>
    saved('mode', ['webtoon', 'paged'] as const, 'webtoon')
  )
  const [gDir, setGDir] = useState<Dir>(() => saved('dir', ['ltr', 'rtl'] as const, 'ltr'))
  const [gSpread, setGSpread] = useState(
    () => saved('spread', ['on', 'off'] as const, 'off') === 'on'
  )
  const [gCover, setGCover] = useState(() => saved('cover', ['on', 'off'] as const, 'off') === 'on')
  // "By type": manga reads right-to-left, manhwa scrolls. Off unless you turn it on.
  const [openByType, setOpenByType] = useState(
    () => saved('openByType', ['on', 'off'] as const, 'off') === 'on'
  )
  const [fit, setFitRaw] = useState<'width' | 'height'>(() =>
    saved('fit', ['width', 'height'] as const, 'width')
  )
  const [bg, setBg] = useState<Bg>(() => saved('bg', ['dark', 'black', 'sepia'] as const, 'dark'))
  const [zoom, setZoomRaw] = useState(() => clampW(savedNum('zoom', 400, 2000, 900))) // page width in px when fitting width
  const [pct, setPct] = useState(0)
  // Magnifying glass that follows the pointer (Z or the magnifier button)
  const [lens, setLens] = useState<{ x: number; y: number } | null>(null)
  const mouse = useRef({ x: 0, y: 0 })
  const [menu, setMenu] = useState(false)
  // Menu-only UI state (not remembered): the Reading mode fold, and whether changes go to this series or all.
  const [howOpen, setHowOpen] = useState(false)
  const [scope, setScope] = useState<'series' | 'all'>('series')
  const [index, setIndex] = useState(0)
  const [, setEager] = useState(false) // every page loads eagerly now; kept so resuming still flags it
  const scroller = useRef<HTMLDivElement>(null)
  // Making the pages narrower or wider changes how tall the chapter is. So that you stay where you are, note which page
  // is in the middle of the screen (and how far down it) before the change, and put that spot back in the middle after.
  const zoomAnchor = useRef<{ i: number; f: number } | null>(null)
  const markPlace = (): void => {
    const el = scroller.current
    zoomAnchor.current = null
    if (el && el.scrollHeight > el.clientHeight) {
      const boxes = el.querySelectorAll<HTMLElement>('.pagebox')
      const mid = el.getBoundingClientRect().top + el.clientHeight / 2
      for (let i = 0; i < boxes.length; i++) {
        const r = boxes[i].getBoundingClientRect()
        if (r.bottom >= mid) {
          zoomAnchor.current = {
            i,
            f: r.height > 0 ? Math.min(1, Math.max(0, (mid - r.top) / r.height)) : 0
          }
          break
        }
      }
    }
  }
  const setZoom: typeof setZoomRaw = (u) => {
    markPlace()
    setZoomRaw(u)
  }
  const setFit: typeof setFitRaw = (u) => {
    markPlace()
    setFitRaw(u)
  }
  useLayoutEffect(() => {
    const a = zoomAnchor.current
    zoomAnchor.current = null
    const el = scroller.current
    if (!a || !el) return
    const b = el.querySelectorAll<HTMLElement>('.pagebox')[a.i]
    if (!b) return
    const r = b.getBoundingClientRect()
    el.scrollTop += r.top + a.f * r.height - (el.getBoundingClientRect().top + el.clientHeight / 2)
  }, [zoom, fit])
  const root = useRef<HTMLDivElement>(null)
  // Pages can come from another site when this one fails (see fromOtherSites): they need that site as Referer.
  const [pageRef, setPageRef] = useState(chapter.referer)
  const [pagesFrom, setPagesFrom] = useState<PagesFrom>({ chapter: '', site: null })
  const [stage, setStage] = useState('')
  const [note, setNote] = useState('')
  // Keep scrolling at the end of a chapter to open the next one (on/off in the reading settings).
  const [autoNext, setAutoNext] = useState(
    () => saved('autonext', ['on', 'off'] as const, 'on') === 'on'
  )
  const [pull, setPull] = useState(0)
  const pullAcc = useRef(0)
  const bottomSince = useRef(0)
  const pullTimer = useRef<number | undefined>(undefined)
  /*
   * The first pages of the next chapter, shown under the end of this one, so scrolling never hits a wall: once you
   * scroll into them, the next chapter takes over right where you are (no blank screen, no stop). Kept as its own
   * state (not worked out from the chapter) so it stays on screen through the moment the chapter changes.
   */
  const [preview, setPreview] = useState<Preview | null>(null)
  const previewEl = useRef<HTMLDivElement>(null)
  /** Set when the next chapter was opened by scrolling into its first pages. */
  const handoff = useRef<Preview | null>(null)
  /** Where to stand once the new chapter's pages are on screen (applied before it is drawn). */
  const pendingTop = useRef<number | null>(null)
  // Which pages have arrived ('ok') or failed ('bad'), by page number. A page still on its way shows a loading frame,
  // so the end of the chapter never shows up before its pages do.
  const [pageState, setPageState] = useState<Record<number, 'ok' | 'bad'>>({})
  const [retry, setRetry] = useState<Record<number, number>>({})
  const mark = (i: number, s: 'ok' | 'bad'): void =>
    setPageState((p) => (p[i] === s ? p : { ...p, [i]: s }))
  const retryPage = (i: number): void => {
    setPageState((p) => {
      const n = { ...p }
      delete n[i]
      return n
    })
    setRetry((r) => ({ ...r, [i]: (r[i] ?? 0) + 1 }))
  }
  const loadedN = pages.reduce((n, _, i) => n + (pageState[i] === 'ok' ? 1 : 0), 0)
  const settledN = pages.reduce((n, _, i) => n + (pageState[i] ? 1 : 0), 0)
  const stillLoading = pages.length > 0 && settledN < pages.length
  const failedN = settledN - loadedN

  // ---- this series' own layout, and the type it falls back to ----
  const skey = seriesKey(series.title, chapter.seriesUrl)
  const [override, setOverride] = useState<SeriesReaderOverride>(
    () => loadSeriesOverride(skey) ?? {}
  )
  const [stype, setStype] = useState<SeriesType | undefined>(series.type)
  const resolved = resolveReaderSettings(
    override,
    stype,
    {
      mode: gMode,
      dir: gDir,
      spread: gSpread,
      coverSingle: gCover
    },
    openByType
  )
  const mode = resolved.mode
  const dir = resolved.dir
  const spread = resolved.spread
  const coverSingle = resolved.coverSingle
  const view = spreadView(index, pages.length, dir, coverSingle)

  // Changing a series' layout only writes that series' choice; the global default is left alone.
  const setSeries = (patch: SeriesReaderOverride): void => {
    const next: SeriesReaderOverride = { ...override, ...patch }
    setOverride(next)
    saveSeriesOverride(skey, next)
  }

  // The menu writes either this series' choice or the global default, depending on the scope picked.
  const setMode = (m: Mode): void => {
    if (scope === 'all') setGMode(m)
    else setSeries({ mode: m })
  }
  const setDir = (d: Dir): void => {
    if (scope === 'all') setGDir(d)
    else setSeries({ dir: d })
  }
  const setSpread = (on: boolean): void => {
    if (scope === 'all') setGSpread(on)
    else setSeries({ spread: on })
  }
  const setCover = (on: boolean): void => {
    if (scope === 'all') setGCover(on)
    else setSeries({ coverSingle: on })
  }
  // Back to the plain defaults: this series' choice is cleared, or the globals go back to the originals.
  // "By type" is left as it is.
  const resetLayout = (): void => {
    if (scope === 'all') {
      setGMode(ORIGINAL_DEFAULTS.mode)
      setGDir(ORIGINAL_DEFAULTS.dir)
      setGSpread(ORIGINAL_DEFAULTS.spread)
      setGCover(ORIGINAL_DEFAULTS.coverSingle)
    } else {
      saveSeriesOverride(skey, undefined)
      setOverride({})
    }
  }
  // Keyboard shortcuts (M / D) flip the resolved value, through the same scope-aware helpers.
  const cycleMode = (): void => setMode(mode === 'webtoon' ? 'paged' : 'webtoon')
  const cycleDir = (): void => setDir(dir === 'ltr' ? 'rtl' : 'ltr')

  // ---- page tools (all off until you turn them on in the reading settings) ----
  const [tone, setTone] = useState<Tone>(() => saved('tone', TONES, 'off'))
  const [sharpen, setSharpen] = useState(
    () => saved('sharpen', ['on', 'off'] as const, 'off') === 'on'
  )
  const [autocrop, setAutocrop] = useState(
    () => saved('crop', ['on', 'off'] as const, 'off') === 'on'
  )
  const [crops, setCrops] = useState<Record<number, Insets | null>>({})
  const cropAsked = useRef(new Set<string>())
  // In vertical scroll only the side borders are cut, so the gaps between panels stay as the artist made them.
  const cropOf = (i: number): Insets | null => {
    const raw = autocrop ? (crops[i] ?? null) : null
    return raw && mode === 'webtoon' ? (raw.l + raw.r > 0 ? { ...raw, t: 0, b: 0 } : null) : raw
  }
  const [aspect, setAspect] = useState<Record<number, number>>({}) // height / width of each page, once it has loaded
  useEffect(() => remember('tone', tone), [tone])
  useEffect(() => remember('sharpen', sharpen ? 'on' : 'off'), [sharpen])
  useEffect(() => remember('crop', autocrop ? 'on' : 'off'), [autocrop])
  const pageFilter =
    [TONE_FILTER[tone], sharpen ? 'url(#yomi-sharpen)' : ''].filter(Boolean).join(' ') || 'none'

  // the chapter open right now (a page looked at for an older chapter is not applied to this one)
  const nowRef = useRef({ url: chapter.url })
  useEffect(() => {
    nowRef.current = { url: chapter.url }
  }, [chapter.url])

  // ---- auto-scroll (vertical scroll only; off until you start it) ----
  const [autoRun, setAutoRun] = useState(false)
  const [speed, setSpeed] = useState(() => savedNum('speed20', 0, SPEEDS.length - 1, 8))
  // How bright the pages are (percent): turned down for reading at night. Remembered like the other settings.
  const [bright, setBright] = useState(() => savedNum('brightness', BRIGHT_MIN, 100, 100))
  useEffect(() => remember('brightness', bright), [bright])
  // The auto-scroll control at the bottom: hides by itself (shows when the mouse goes to the bottom edge), always
  // shown, or never shown (the A key and Up / Down arrows still work).
  const [ctlMode, setCtlMode] = useState(() =>
    saved('autoctl', ['auto', 'show', 'hide'] as const, 'auto')
  )
  useEffect(() => remember('autoctl', ctlMode), [ctlMode])
  const [ctlSeen, setCtlSeen] = useState(false)
  const ctlHover = useRef(false)
  const ctlTimer = useRef<number | undefined>(undefined)
  const showCtl = (): void => {
    setCtlSeen(true)
    window.clearTimeout(ctlTimer.current)
    ctlTimer.current = window.setTimeout(() => {
      if (!ctlHover.current) setCtlSeen(false)
    }, 2500)
  }
  useEffect(() => {
    if (autoRun) showCtl()
    return () => window.clearTimeout(ctlTimer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, speed])
  useEffect(() => remember('speed20', speed), [speed])

  // The top bar is out of the way while you read: it shows when the mouse goes to the top edge (or when a chapter opens),
  // and hides again by itself after a moment, or at once when you scroll down.
  const [barVisible, setBarVisible] = useState(true)
  const barHover = useRef(false)
  const hideTimer = useRef<number | undefined>(undefined)
  const lastTop = useRef(0)
  const showBar = (): void => {
    setBarVisible(true)
    window.clearTimeout(hideTimer.current)
    if (compact || TOUCH) return // (on a phone it stays until you scroll down or tap)
    hideTimer.current = window.setTimeout(() => {
      if (!barHover.current) setBarVisible(false)
    }, 2200)
  }
  // Touch screens (the iPhone): scrolling down hides the bar, scrolling up brings it back, and a tap on the page shows
  // or hides it. Read from the finger itself and from any scrolling on the page, so it works however the phone scrolls.
  useEffect(() => {
    const el = root.current
    if (!TOUCH || !el) return
    let start: { x: number; y: number; t: number; y0: number } | null = null
    let deepest = 0 // where scrolling down last stopped
    let last = 0
    const onScroll = (e: Event): void => {
      const t = e.target
      // (only the pages' own scrolling, or the whole page's: not a menu or any other box inside)
      if (t instanceof HTMLElement && !t.classList.contains('reader') && t !== document.scrollingElement) return
      const y = t instanceof HTMLElement ? t.scrollTop : (document.scrollingElement?.scrollTop ?? 0)
      if (y > last) {
        // going down: the bar goes away
        if (y > last + 4) {
          window.clearTimeout(hideTimer.current)
          setBarVisible(false)
        }
        deepest = y
      } else if (y < last && (deepest - y > 40 || y < 30)) setBarVisible(true) // going up a little: it comes back
      last = y
    }
    const onStart = (e: TouchEvent): void => {
      const p = e.touches[0]
      if (!p || e.touches.length > 1) {
        start = null
        return
      }
      start = { x: p.clientX, y: p.clientY, t: Date.now(), y0: p.clientY }
    }
    const onMove = (e: TouchEvent): void => {
      const p = e.touches[0]
      if (!start || !p) return
      // the finger itself: pulling the page down (scrolling up) by a bit shows the bar, pushing it up hides it
      const dy = p.clientY - start.y0
      if (dy > 50) {
        setBarVisible(true)
        start.y0 = p.clientY
      } else if (dy < -30) {
        window.clearTimeout(hideTimer.current)
        setBarVisible(false)
        start.y0 = p.clientY
      }
    }
    const onEnd = (e: TouchEvent): void => {
      const p = e.changedTouches[0]
      const s0 = start
      start = null
      if (!s0 || !p) return
      if (Math.abs(p.clientX - s0.x) > 12 || Math.abs(p.clientY - s0.y) > 12 || Date.now() - s0.t > 400) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.('button, a, input, select, textarea, .bar, .rmenu, .autoctl')) return
      setBarVisible((v) => !v) // a tap
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: true })
    el.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      document.removeEventListener('scroll', onScroll, { capture: true })
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
    }
  }, [])
  // Reading time for your stats: counted while the reader is on screen and you used it in the last 90 s
  // (scrolling, the mouse, a key) or auto-scroll is running. Reported every 30 s.
  const autoRunRef = useRef(false)
  autoRunRef.current = autoRun
  useEffect(() => {
    let lastUse = Date.now()
    let lastTick = Date.now()
    const used = (): void => {
      lastUse = Date.now()
    }
    const evs = ['wheel', 'keydown', 'mousemove', 'mousedown', 'touchstart', 'scroll'] as const
    for (const ev of evs) window.addEventListener(ev, used, { passive: true, capture: true })
    const report = (): void => {
      const now = Date.now()
      const active =
        document.visibilityState === 'visible' && (autoRunRef.current || now - lastUse < 90000)
      if (active) void window.api.statsTime(now - lastTick)
      lastTick = now
    }
    const timer = window.setInterval(report, 30000)
    return () => {
      report()
      window.clearInterval(timer)
      for (const ev of evs) window.removeEventListener(ev, used, { capture: true })
    }
  }, [])
  const restoring = useRef(true) // true while we jump back to the saved position: don't overwrite it
  const lastSave = useRef(0)
  const finished = useRef(false)

  // ---- translation (off until you turn it on) ----
  const translation = useChapterTranslation({
    series: skey,
    chapter: chapter.url,
    pages,
    referer: pageRef,
    from: pagesFrom,
    preview,
    webtoon: mode === 'webtoon',
    shown: spread ? [view.left, view.right, view.single].filter((i) => i !== undefined) : [index],
    rebuilt: retry,
    cropOf,
    scroller,
    restoring
  })
  const pageLoaded = translation.loaded
  const [translationOpen, setTranslationOpen] = useState(false)
  const toggleTranslation = (): void => {
    // (status: there is none on the website)
    if (translation.status && !translation.toggle()) setTranslationOpen(true)
  }

  useEffect(() => {
    showBar()
    return () => window.clearTimeout(hideTimer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter.url])

  // Ctrl + mouse wheel (or a trackpad pinch) makes the pages smaller or bigger, like a browser would.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      setZoom((z) => clampW(z + (e.deltaY < 0 ? WSTEP : -WSTEP)))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Only the global defaults are written back; a type default or a series choice never overwrites them.
  useEffect(() => remember('mode', gMode), [gMode])
  useEffect(() => remember('dir', gDir), [gDir])
  useEffect(() => remember('spread', gSpread ? 'on' : 'off'), [gSpread])
  useEffect(() => remember('cover', gCover ? 'on' : 'off'), [gCover])
  useEffect(() => remember('openByType', openByType ? 'on' : 'off'), [openByType])
  useEffect(() => remember('fit', fit), [fit])
  useEffect(() => remember('bg', bg), [bg])
  useEffect(() => remember('zoom', zoom), [zoom])
  useEffect(() => remember('autonext', autoNext ? 'on' : 'off'), [autoNext])

  // Another series was opened: read its own layout.
  useEffect(() => {
    setOverride(loadSeriesOverride(skey) ?? {})
  }, [skey])

  // A series' type (manga / manhwa / manhua) decides its default layout; the saved chapter list knows it.
  useEffect(() => {
    if (series.type) {
      setStype(series.type)
      return
    }
    let cancelled = false
    void window.api.getSeriesCached(chapter.seriesUrl).then((d) => {
      if (!cancelled && d?.type) setStype(d.type)
    })
    return () => {
      cancelled = true
    }
  }, [chapter.seriesUrl, series.type])

  // Saves where you are (pos 0..1) for this series; markRead flags the chapter as finished.
  const persist = (pos: number, markRead = false): void => {
    void window.api.progressSave({
      seriesUrl: chapter.seriesUrl,
      sourceId: chapter.sourceId,
      title: series.title,
      cover: series.cover,
      coverReferer: series.coverReferer,
      chapterUrl: chapter.url,
      chapterTitle: chapter.title,
      pos,
      markRead: markRead ? chapter.url : undefined
    })
  }

  // chapters are listed newest-first on most sites; "next" = the one before it in the list.
  const pos = chapter.chapters.findIndex((c) => c.url === chapter.url)
  // The site this chapter is read from: the series' own site, or the other site a filled-in chapter comes from.
  // Failures, the site name and downloads go to that site; progress stays under the series' own site.
  const chapterSite = chapter.chapters[pos]?.fill ?? chapter.sourceId
  const chapterSiteName = chapter.chapters[pos]?.fillName
  const nextCh = pos > 0 ? chapter.chapters[pos - 1] : undefined
  // the next chapter's first pages show under this one, in vertical scroll with "keep scrolling" on
  // (it is cleared as soon as a chapter opens, so it stays up through the moment the next one takes over)
  const showPreview = mode === 'webtoon' && autoNext && !stillLoading && !!preview
  const prevCh =
    pos >= 0 && pos < chapter.chapters.length - 1 ? chapter.chapters[pos + 1] : undefined
  // a chapter filled in from another site loads its pages with that site's address; back on the series' own
  // chapters, the series' site is used again
  const refererFor = (c: { url: string; fill?: string }): string => {
    const here = chapter.chapters.find((x) => x.url === chapter.url)
    return c.fill
      ? new URL(c.url).origin + '/'
      : here?.fill
        ? new URL(chapter.seriesUrl).origin + '/'
        : chapter.referer
  }
  const go = (c?: { title: string; url: string; fill?: string }): void => {
    if (!c) return
    onNavigate({ ...chapter, url: c.url, title: c.title, referer: refererFor(c) })
  }

  // Save the spot you are on, then keep reading in the small window that stays above other apps.
  const popMini = async (): Promise<void> => {
    const el = scroller.current
    const pos =
      el && el.scrollHeight > el.clientHeight + 4
        ? el.scrollTop / (el.scrollHeight - el.clientHeight)
        : pages.length > 1
          ? index / (pages.length - 1)
          : 0
    await window.api.progressSave({
      seriesUrl: chapter.seriesUrl,
      sourceId: chapter.sourceId,
      title: series.title,
      cover: series.cover,
      coverReferer: series.coverReferer,
      chapterUrl: chapter.url,
      chapterTitle: chapter.title,
      pos: Math.max(0, Math.min(1, pos))
    })
    await window.api.miniOpen({ series, chapter })
    onBack()
  }

  useEffect(() => {
    let cancelled = false
    const from = handoff.current?.url === chapter.url ? handoff.current : null
    handoff.current = null
    setError('')
    if (from) {
      // scrolled into the next chapter's first pages: they become this chapter, at the very spot you are on
      const el = scroller.current
      const pv = previewEl.current
      pendingTop.current = el && pv ? Math.max(0, el.scrollTop - topIn(el, pv)) : 0
      setLoading(false)
      setTitle(from.title)
      setPages(from.pages)
      setPagesFrom({ chapter: chapter.url, site: from.site })
    } else {
      setLoading(true)
      setPages([])
    }
    setPreview(null)
    // pages already on screen (the next chapter's first pages you scrolled into) keep their size: a page still
    // counted as loading would take a tall loading frame for a moment and push everything under it
    const seenState: Record<number, 'ok'> = {}
    const seenAspect: Record<number, number> = {}
    if (from)
      previewEl.current?.querySelectorAll('img').forEach((im, i) => {
        if (im.complete && im.naturalWidth > 0) {
          seenState[i] = 'ok'
          seenAspect[i] = im.naturalHeight / im.naturalWidth
        }
      })
    setPageState(seenState)
    setRetry({})
    setCrops({})
    cropAsked.current = new Set()
    setAspect(seenAspect)
    setIndex(0)
    setNote('')
    setStage('')
    setPageRef(from?.referer ?? chapter.referer)
    pullAcc.current = 0
    bottomSince.current = 0
    setPull(0)
    if (!from) scroller.current?.scrollTo(0, 0)
    // Try the main link first, then any other providers that host the same chapter.
    const cur = chapter.chapters.find((c) => c.url === chapter.url)
    const urls = [chapter.url, ...(cur?.alts ?? [])]
    const bare = (u: string): string => {
      try {
        return new URL(u).hostname.replace(/^www\./i, '').toLowerCase()
      } catch {
        return ''
      }
    }
    restoring.current = true
    finished.current = false
    setEager(false)
    ;(async () => {
      // Resume where you stopped if you are reopening the chapter you last read.
      const rec = await window.api.progressGet(chapter.seriesUrl)
      const startPos =
        !from && rec && rec.chapterUrl === chapter.url && !rec.read.includes(chapter.url)
          ? rec.pos
          : 0
      persist(startPos) // registers "last read" right away, before any scrolling
      const show = (
        list: string[],
        ttl: string,
        site: string | null,
        referer = chapter.referer
      ): void => {
        const n = list.length
        setPageRef(referer)
        setStage('')
        setLoading(false)
        setTitle(ttl)
        setPages(list)
        setPagesFrom({ chapter: chapter.url, site })
        // Get the neighbouring chapters ready while you read, so Next / Prev open instantly.
        setTimeout(() => {
          if (cancelled) return
          for (const c of [nextCh, prevCh]) {
            if (!c) continue
            const ref = refererFor(c)
            // A downloaded chapter opens from disk, so its preview shows the saved pages too: when it takes over, the
            // pages on screen stay the same pictures (website copies would be swapped for the saved ones, lose their
            // size for a moment, and the screen would slide past them into page 4).
            window.api
              .downloadGet(c.url)
              .then(async (dl) =>
                dl && dl.files.length > 0
                  ? {
                      first: dl.files.slice(0, 3).map((f) => localPage(dl, f)),
                      site: savedFrom(dl)
                    }
                  : {
                      first: await window.api.prefetchChapter(c.url),
                      site: c.fill ?? chapter.sourceId
                    }
              )
              .then(({ first, site }) => {
                first.forEach((p) => {
                  const img = new Image() // warms the image cache for the first pages
                  const src = pageSrc(p, ref)
                  if (c === nextCh) img.onload = () => pageLoaded(src)
                  img.src = src
                })
                if (!cancelled && c === nextCh && first.length > 0)
                  setPreview({ url: c.url, title: c.title, pages: first, referer: ref, site })
              })
              .catch(() => undefined) // no preview this time; the pull at the end still opens the chapter
          }
        }, 600)
        if (startPos > 0.02) {
          setEager(true) // load every page so the scroll height is real before jumping
          setIndex(Math.round(startPos * (n - 1)))
          setTimeout(() => {
            const el = scroller.current
            if (el && !cancelled) el.scrollTop = startPos * (el.scrollHeight - el.clientHeight)
            restoring.current = false
          }, 1800)
        } else {
          restoring.current = false
        }
      }

      // A downloaded chapter opens straight from disk: no network, no browser, works offline.
      const dl = await window.api.downloadGet(chapter.url)
      if (cancelled) return
      if (dl && dl.files.length > 0) {
        show(
          dl.files.map((f) => localPage(dl, f)),
          t('{series} · {chapter} (saved)', { series: dl.seriesTitle, chapter: dl.chapterTitle }),
          savedFrom(dl)
        )
        return
      }

      let lastError = t('No manga pages found on that chapter page.')
      // A source already out of rotation is not waited on: another copy of the chapter is opened at once.
      const state = await window.api.sourceState(chapterSite)
      let deadHost =
        state.availability === 'down' || state.availability === 'degraded'
          ? bare(state.baseUrl)
          : ''
      if (deadHost) setStage(t('{site} is down. Looking for another copy…', { site: state.name }))
      for (const u of urls) {
        if (deadHost && bare(u) === deadHost) continue
        const res = await window.api.grabChapter(u)
        if (cancelled) return
        if (res.ok && res.data.pages.length > 0) {
          // (one of its other providers can be in another language)
          show(res.data.pages, res.data.title, u === chapter.url ? chapterSite : null)
          return
        }
        if (!res.ok) {
          lastError = res.error
          const rep = await window.api.sourceFailed(chapterSite, res.error)
          if (rep.outOfRotation) deadHost = bare(state.baseUrl) || bare(u)
        }
      }
      // This site didn't give the chapter: look for the same chapter (by its number) on your other sites that have
      // this series, and read it from there.
      const here = state.name || chapterSiteName || chapterSite
      setStage(
        t("{site} didn't open this chapter. Looking for it on your other sites…", { site: here })
      )
      const other = await fromOtherSites(() => cancelled)
      if (cancelled) return
      if (other) {
        show(other.pages, other.title, other.siteId, other.referer)
        setNote(
          t("Opened from {other} — {site} didn't load this chapter.", {
            other: other.site,
            site: here
          })
        )
        return
      }
      setStage('')
      setLoading(false)
      setError(lastError)
      restoring.current = false
    })()
    return () => {
      cancelled = true
    }
  }, [chapter.url])

  /** The same chapter (same number) on another of your sites that has this series, read from there. */
  async function fromOtherSites(stop: () => boolean): Promise<{
    pages: string[]
    title: string
    site: string
    siteId: string | null
    referer: string
  } | null> {
    const num = chapterNumber(chapter.title)
    if (num === null) return null
    // Pin, then last read, then the fastest healthy site. Comix and sites already down are left out.
    const skip = [...new Set([chapterSite, chapter.sourceId])]
    let entries = await window.api.fallbackSites(series.title, skip)
    if (entries.length === 0) {
      entries = series.entries.filter((e) => !skip.includes(e.sourceId)).slice(0, 5)
    }
    for (const e of entries) {
      if (stop()) return null
      setStage(t('Trying {site}…', { site: e.sourceName }))
      const res = await window.api.getSeries(e.sourceId, e.url)
      if (!res.ok) continue
      const c = res.data.chapters.find((x) => chapterNumber(x.title) === num)
      if (!c) continue
      for (const u of [c.url, ...(c.alts ?? [])]) {
        if (stop()) return null
        const g = await window.api.grabChapter(u)
        if (g.ok && g.data.pages.length > 0)
          return {
            pages: g.data.pages,
            title: g.data.title,
            site: e.sourceName,
            siteId: u === c.url ? e.sourceId : null,
            referer: new URL(e.url).origin + '/'
          }
      }
    }
    return null
  }

  useLayoutEffect(() => {
    if (pendingTop.current === null || !scroller.current) return
    scroller.current.scrollTop = pendingTop.current
    lastTop.current = pendingTop.current
    pendingTop.current = null
  }, [pages])

  // Mouse wheel past the end of a chapter: keep scrolling and the next chapter opens. A short pause after reaching the
  // end keeps the momentum of getting there from skipping a chapter by accident (like "next page" on Discover).
  const PULL_NEED = 180 // about two notches of a mouse wheel
  const onWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    if (mode !== 'webtoon' || e.ctrlKey) return
    const el = e.currentTarget
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    // while pages are still arriving, scrolling on never skips to the next chapter
    if (!autoNext || !nextCh || !atEnd || e.deltaY <= 0 || stillLoading) {
      bottomSince.current = 0
      if (pullAcc.current !== 0) {
        pullAcc.current = 0
        setPull(0)
      }
      return
    }
    const now = Date.now()
    if (bottomSince.current === 0) bottomSince.current = now
    if (now - bottomSince.current < 300) return
    pullAcc.current += e.deltaY
    setPull(Math.min(1, pullAcc.current / PULL_NEED))
    window.clearTimeout(pullTimer.current)
    pullTimer.current = window.setTimeout(() => {
      pullAcc.current = 0
      setPull(0)
    }, 700)
    if (pullAcc.current >= PULL_NEED) {
      pullAcc.current = 0
      bottomSince.current = 0
      setPull(0)
      go(nextCh)
    }
  }

  // Webtoon mode: save the scroll position (throttled) and mark the chapter read near the end.
  const onScroll = (): void => {
    const el = scroller.current
    if (el) {
      if (el.scrollTop > lastTop.current + 8 && !barHover.current) {
        window.clearTimeout(hideTimer.current)
        setBarVisible(false)
      }
      lastTop.current = el.scrollTop
    }
    if (!el || restoring.current || mode !== 'webtoon' || pages.length === 0) return
    const pv = showPreview ? previewEl.current : null
    // scrolled into the next chapter's first pages: it takes over from here
    const pvTop = pv ? topIn(el, pv) : 0
    // (also at the very bottom, in case its pictures have not arrived yet and it is too short to scroll into)
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    if (pv && preview && preview.url !== chapter.url && (el.scrollTop >= pvTop || atBottom)) {
      const c = chapter.chapters.find((x) => x.url === preview.url)
      if (c) {
        if (!finished.current) {
          finished.current = true
          persist(1, true)
        }
        handoff.current = preview
        go(c)
        return
      }
    }
    // this chapter ends where the next one's first pages start
    const max = (pv ? pvTop : el.scrollHeight) - el.clientHeight
    if (max <= 0) return
    const f = Math.min(1, el.scrollTop / max)
    root.current?.style.setProperty('--prog', String(f))
    setPct(Math.round(f * 100))
    const now = Date.now()
    if (f > 0.9 && !finished.current) {
      finished.current = true
      lastSave.current = now
      persist(f, true)
    } else if (now - lastSave.current > 1500) {
      lastSave.current = now
      persist(f)
    }
  }

  // Paged mode: save the page you are on; the last page (or the last spread) counts as finished.
  useEffect(() => {
    if (mode !== 'paged' || pages.length === 0 || restoring.current) return
    const v = spreadView(index, pages.length, dir, coverSingle)
    const last = spread ? Math.min(pages.length - 1, v.start + v.size - 1) : index
    const f = pages.length > 1 ? last / (pages.length - 1) : 1
    const done = last >= pages.length - 1
    if (done) finished.current = true
    persist(f, done)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, mode, pages.length, spread, dir, coverSingle])

  // A spread always starts on its first page, even when the saved position was the second one.
  useEffect(() => {
    if (mode !== 'paged' || !spread || pages.length === 0) return
    const s = snapSpreadStart(index, pages.length, coverSingle)
    if (s !== index) setIndex(s)
  }, [index, mode, spread, pages.length, coverSingle])

  // Paged mode: load the pages of this spread and the next one ahead of time, so turning a page never waits.
  useEffect(() => {
    if (mode !== 'paged' || pages.length === 0) return
    const want = new Set<number>()
    if (spread) {
      const v = spreadView(index, pages.length, dir, coverSingle)
      for (const i of [
        v.left,
        v.right,
        v.single,
        v.start + v.size,
        v.start + v.size + 1,
        v.start - 1
      ]) {
        if (i !== undefined && i >= 0 && i < pages.length) want.add(i)
      }
    } else {
      for (const i of [index + 1, index + 2, index + 3, index - 1]) {
        if (i >= 0 && i < pages.length) want.add(i)
      }
    }
    for (const i of want) {
      const img = new Image()
      const src = pageSrc(pages[i], pageRef)
      img.onload = () => pageLoaded(src)
      img.src = src
    }
  }, [index, mode, pages, pageRef, spread, dir, coverSingle, pageLoaded])

  // Cut white borders: each page is looked at once it has loaded.
  useEffect(() => {
    if (!autocrop) return
    pages.forEach((p, i) => {
      const src = pageSrc(p, pageRef)
      if (pageState[i] !== 'ok' || cropAsked.current.has(src)) return
      cropAsked.current.add(src)
      const url = chapter.url
      void findBorders(src).then((c) => {
        if (nowRef.current.url === url) setCrops((m) => ({ ...m, [i]: c }))
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autocrop, pageState, pages, pageRef])

  // Auto-scroll: moves the page down at your speed, waits at a page that is still loading, and at the end of the
  // chapter goes on to the next one (if "Scroll on to next chapter" is on), otherwise it stops.
  useEffect(() => {
    if (!autoRun || mode !== 'webtoon' || pages.length === 0 || loading) return
    let raf = 0
    let last = performance.now()
    let acc = 0
    let endSince = 0
    const tick = (now: number): void => {
      const el = scroller.current
      const dt = Math.min(100, now - last)
      last = now
      if (el) {
        const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
        if (atEnd) {
          if (!endSince) endSince = now
          if (now - endSince > 1500 && !stillLoading) {
            if (autoNext && nextCh) go(nextCh)
            else setAutoRun(false)
            return
          }
        } else {
          endSince = 0
          const wait = el.querySelector('.page.waiting')
          const blocked =
            !!wait && wait.getBoundingClientRect().top < el.getBoundingClientRect().bottom - 60
          if (!blocked) {
            acc += (SPEEDS[speed] * dt) / 1000
            const px = Math.floor(acc)
            if (px > 0) {
              acc -= px
              el.scrollTop += px
            }
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, mode, pages.length, loading, speed, autoNext, nextCh, stillLoading])

  // Turning pages: in right-to-left reading the next page is to the LEFT. A spread moves by two (or one for a cover).
  const nextPage = (): void => {
    if (!spread) {
      if (index >= pages.length - 1) go(nextCh)
      else setIndex((i) => i + 1)
      return
    }
    const next = view.start + view.size
    if (next >= pages.length) go(nextCh)
    else setIndex(next)
  }
  const prevPage = (): void => {
    if (!spread) {
      if (index <= 0) go(prevCh)
      else setIndex((i) => i - 1)
      return
    }
    if (view.start <= 0) go(prevCh)
    else setIndex(snapSpreadStart(view.start - 1, pages.length, coverSingle))
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (lens || translationOpen) return // the zoom lens and the translation settings have their own keys
      // (the key's place, as Arabic keyboards type another letter with it)
      if (e.code === 'KeyT' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
        const typing = (e.target as HTMLElement).closest?.(
          'input, textarea, select, [contenteditable]'
        )
        if (!typing) toggleTranslation()
        return
      }
      if ((e.key === 'z' || e.key === 'Z') && !e.ctrlKey && !e.metaKey && !e.altKey)
        return setLens({ ...mouse.current })
      if (e.key === 'Escape') return onBack()
      if (e.key === 'm') cycleMode()
      if (e.key === '[') setBright((b) => Math.max(BRIGHT_MIN, b - BRIGHT_STEP))
      if (e.key === ']') setBright((b) => Math.min(100, b + BRIGHT_STEP))
      if (e.key === 'f') setFit((f) => (f === 'width' ? 'height' : 'width'))
      if (e.key === 'd') cycleDir()
      if (e.key === '+' || e.key === '=') setZoom((z) => clampW(z + WSTEP))
      if (e.key === '-') setZoom((z) => clampW(z - WSTEP))
      if (e.key === 'a' && mode === 'webtoon') setAutoRun((r) => !r)
      if (autoRun && mode === 'webtoon' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        setSpeed((v) =>
          Math.max(0, Math.min(SPEEDS.length - 1, v + (e.key === 'ArrowUp' ? 1 : -1)))
        )
        return
      }
      const forward = dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft'
      const back = dir === 'ltr' ? 'ArrowLeft' : 'ArrowRight'
      if (mode === 'paged') {
        if (e.key === forward || e.key === ' ' || e.key === 'PageDown') {
          e.preventDefault()
          nextPage()
        }
        if (e.key === back || e.key === 'PageUp') {
          e.preventDefault()
          prevPage()
        }
      } else {
        // webtoon: the arrows jump chapters (the page scrolls with the mouse wheel, space and Page Up/Down as usual)
        if (e.key === forward) go(nextCh)
        if (e.key === back) go(prevCh)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Click the left or right third to turn the page (which side is "next" depends on the direction).
  const turnFromClick = (e: React.MouseEvent<HTMLElement>): void => {
    if ((e.target as HTMLElement).closest('button')) return
    const r = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const leftIsNext = dir === 'rtl'
    if (x < 0.33) (leftIsNext ? nextPage : prevPage)()
    else if (x > 0.67) (leftIsNext ? prevPage : nextPage)()
    else if (TOUCH) return // (a tap in the middle shows the bar on a phone: see the touch handling above)
    else nextPage()
  }

  // One page: its picture (with the optional border cut) and its loading frame.
  function renderPage(p: string, i: number, paged: boolean, clickable = true): React.JSX.Element {
    const st = pageState[i]
    const crop = cropOf(i)
    const src = pageSrc(p, pageRef)
    const ar = aspect[i]
    const arShown = ar && crop ? (ar * (1 - crop.t - crop.b)) / (1 - crop.l - crop.r) : ar
    const h = `calc((100vh - ${compact ? 88 : 56}px) * ${zoom / 900})`
    const half = paged && !clickable
    const innerStyle: React.CSSProperties =
      fit === 'width'
        ? { width: half ? '100%' : `min(100%, ${zoom}px)` }
        : arShown
          ? { width: `calc(${h} / ${arShown})` }
          : {}
    const sized = fit === 'width' || !!arShown
    const imgStyle = {
      // a page whose shape is known keeps its height while its picture is (re)loading, so nothing under it moves
      ...(fit === 'width'
        ? { width: '100%', ...(arShown ? { aspectRatio: `1 / ${arShown}` } : {}) }
        : { height: h }),
      ...(crop
        ? {
            objectViewBox: `inset(${crop.t * 100}% ${crop.r * 100}% ${crop.b * 100}% ${crop.l * 100}%)`
          }
        : {})
    } as React.CSSProperties
    return (
      <div className="pagebox" data-page={i} key={p + '#' + (retry[i] ?? 0)}>
        <div
          className={`pageinner${sized ? ' sized' : ''}`}
          style={innerStyle}
          onClick={paged && clickable ? turnFromClick : undefined}
        >
          <img
            className={`page fit-${fit}${st === 'ok' ? '' : ' waiting'}`}
            style={imgStyle}
            src={src}
            // every page starts loading at once (in order), so they are ready by the time you scroll to them
            loading="eager"
            ref={(el) => {
              if (el && !st && el.complete && el.naturalWidth > 0) {
                setAspect((m) => ({ ...m, [i]: el.naturalHeight / el.naturalWidth }))
                mark(i, 'ok') // came from the cache
                pageLoaded(src)
              }
            }}
            onLoad={(e) => {
              const im = e.currentTarget
              if (im.naturalWidth > 0)
                setAspect((m) => ({ ...m, [i]: im.naturalHeight / im.naturalWidth }))
              mark(i, 'ok')
              pageLoaded(src)
            }}
            onError={() => mark(i, 'bad')}
          />
          {st === 'ok' && <TranslationLayer src={src} crop={crop} contain={fit === 'height'} />}
          {st !== 'ok' && (
            <PageWait n={i + 1} of={pages.length} bad={st === 'bad'} onRetry={() => retryPage(i)} />
          )}
        </div>
      </div>
    )
  }

  // Arabic: the bar flips by itself, so its arrows swap to point the right way. The page area stays left to right (for
  // the pages), so the text in it is set right to left here.
  const rtl = isRtl()
  const uiDir = rtl ? 'rtl' : undefined
  // A left-to-right mark after a site's chapter name keeps a "?" or "!" at its end in a right-to-left sentence.
  const keepEnd = (s: string): string => (rtl ? s + String.fromCharCode(0x200e) : s)

  return (
    <div
      className={`readerview${compact ? ' compact' : ''}`}
      ref={root}
      style={{ ['--page-bright' as string]: String(bright / 100) }}
      onMouseMove={(e) => {
        mouse.current = { x: e.clientX, y: e.clientY }
        if (e.clientY < 60) showBar()
        if (autoRun && e.clientY > window.innerHeight - 110) showCtl()
      }}
    >
      <header
        className={`bar${barVisible ? '' : ' hidden'}`}
        onMouseEnter={() => {
          barHover.current = true
          showBar()
        }}
        onMouseLeave={() => {
          barHover.current = false
          showBar() // starts the countdown to hide again
        }}
      >
        <button
          className="iconbtn round"
          onClick={onBack}
          title={t('Back to the chapter list (Esc)')}
          aria-label={t('Back')}
        >
          <Icon name={rtl ? 'right' : 'back'} />
        </button>
        <div className="rtitle">
          <b>{series.title}</b>
          <span>
            {chapter.title} ·{' '}
            {chapterSiteName ??
              series.entries.find((e) => e.sourceId === chapterSite)?.sourceName ??
              chapterSite}
          </span>
        </div>
        <span className="grow" />
        <button
          className="iconbtn"
          onClick={() => go(prevCh)}
          disabled={!prevCh}
          title={t('Previous chapter')}
          aria-label={t('Previous chapter')}
        >
          <Icon name={rtl ? 'right' : 'left'} />
        </button>
        <button className="chpill" onClick={onBack} title={t('All chapters')}>
          <Icon name="list" />
          {/^chapter\s*/i.test(chapter.title)
            ? t('Ch. {n}', { n: chapter.title.replace(/^chapter\s*/i, '') })
            : chapter.title}
        </button>
        <button
          className="iconbtn"
          onClick={() => go(nextCh)}
          disabled={!nextCh}
          title={t('Next chapter')}
          aria-label={t('Next chapter')}
        >
          <Icon name={rtl ? 'left' : 'right'} />
        </button>
        <span className="vdiv" data-nophone />
        <div
          className="widthctl"
          data-nophone
          title={t('Page width (- / + keys, or Ctrl + wheel)')}
        >
          <button
            className="iconbtn"
            onClick={() => setZoom((z) => clampW(z - WSTEP))}
            disabled={zoom <= WMIN}
            aria-label={t('Narrower pages')}
          >
            <Icon name="minus" />
          </button>
          <span>{zoom}px</span>
          <button
            className="iconbtn"
            onClick={() => setZoom((z) => clampW(z + WSTEP))}
            disabled={zoom >= WMAX}
            aria-label={t('Wider pages')}
          >
            <Icon name="plus" />
          </button>
        </div>
        <button
          className="iconbtn"
          data-nophone
          title={t('Zoom in on a page (Z). Scroll to zoom, drag to move')}
          aria-label={t('Zoom in on a page')}
          onClick={() => setLens((l) => (l ? null : { ...mouse.current }))}
        >
          <Icon name="search" />
        </button>
        <TranslationButton translation={translation} onClick={toggleTranslation} />
        {!compact && (
          <button
            className="iconbtn"
            data-desktop
            title={t('Mini reader: a small window that stays on top')}
            aria-label={t('Mini reader')}
            onClick={() => void popMini()}
          >
            <Icon name="pip" />
          </button>
        )}
        <button
          className="iconbtn"
          data-desktop
          title={t('Download this chapter')}
          aria-label={t('Download this chapter')}
          onClick={() => {
            const cur = chapter.chapters.find((c) => c.url === chapter.url)
            void window.api.downloadEnqueue([
              {
                chapterUrl: chapter.url,
                alts: cur?.alts,
                chapterTitle: chapter.title,
                seriesUrl: chapter.seriesUrl,
                seriesTitle: series.title,
                sourceId: chapterSite,
                referer: chapter.referer
              }
            ])
          }}
        >
          <Icon name="download" />
        </button>
        {document.fullscreenEnabled && ( // (not on an iPhone)
          <button
            className="iconbtn"
            title={t('Full screen')}
            aria-label={t('Full screen')}
            onClick={() =>
              document.fullscreenElement
                ? void document.exitFullscreen()
                : void document.documentElement.requestFullscreen()
            }
          >
            <Icon name="expand" />
          </button>
        )}
        <div className="rmenu">
          <button
            className={`iconbtn${menu ? ' on' : ''}`}
            onClick={() =>
              setMenu((m) => {
                if (m) setHowOpen(false)
                return !m
              })
            }
            title={t('Reading settings')}
            aria-label={t('Reading settings')}
          >
            <Icon name="settings" />
          </button>
          {menu && (
            <div className="rmenupop">
              <div className="rbright">
                <div className="rlabel">
                  {t('Brightness')} <b>{bright}%</b>
                </div>
                <div className="rbrightrow">
                  <button
                    className="iconbtn"
                    aria-label={t('Darker')}
                    title={t('Darker ( [ )')}
                    disabled={bright <= BRIGHT_MIN}
                    onClick={() => setBright((b) => Math.max(BRIGHT_MIN, b - BRIGHT_STEP))}
                  >
                    −
                  </button>
                  <input
                    type="range"
                    min={BRIGHT_MIN}
                    max={100}
                    step={BRIGHT_STEP}
                    value={bright}
                    aria-label={t('Page brightness')}
                    onChange={(e) => setBright(Number(e.target.value))}
                  />
                  <button
                    className="iconbtn"
                    aria-label={t('Brighter')}
                    title={t('Brighter ( ] )')}
                    disabled={bright >= 100}
                    onClick={() => setBright((b) => Math.min(100, b + BRIGHT_STEP))}
                  >
                    +
                  </button>
                </div>
              </div>
              <button
                className="rfold"
                onClick={() => setHowOpen((v) => !v)}
                aria-expanded={howOpen}
                title={t('Reading mode')}
              >
                <span>{t('Reading mode')}</span>
                <b>{mode === 'webtoon' ? t('Scroll down') : t('Page by page')}</b>
                <span className="rchev">{howOpen ? '▴' : '▾'}</span>
              </button>
              {howOpen && (
                <>
                  <div className="rgroup">
                    <div className="rlabel">{t('Mode')}</div>
                    <div className="rseg">
                      <button
                        className={mode === 'webtoon' ? 'on' : ''}
                        onClick={() => setMode('webtoon')}
                      >
                        {t('Scroll down')}
                      </button>
                      <button
                        className={mode === 'paged' ? 'on' : ''}
                        onClick={() => setMode('paged')}
                      >
                        {t('Page by page')}
                      </button>
                    </div>
                  </div>
                  {mode === 'paged' && (
                    <>
                      <div className="rgroup">
                        <div className="rlabel">{t('Direction')}</div>
                        <div className="rseg">
                          <button
                            className={dir === 'rtl' ? 'on' : ''}
                            onClick={() => setDir('rtl')}
                          >
                            {t('Right to left')}
                          </button>
                          <button
                            className={dir === 'ltr' ? 'on' : ''}
                            onClick={() => setDir('ltr')}
                          >
                            {t('Left to right')}
                          </button>
                        </div>
                      </div>
                      <div className="rgroup">
                        <div className="rlabel">{t('Pages')}</div>
                        <div className="rseg">
                          <button className={!spread ? 'on' : ''} onClick={() => setSpread(false)}>
                            {t('Single page')}
                          </button>
                          <button className={spread ? 'on' : ''} onClick={() => setSpread(true)}>
                            {t('Two pages')}
                          </button>
                        </div>
                        {spread && (
                          <button
                            className={`rmini${coverSingle ? ' on' : ''}`}
                            onClick={() => setCover(!coverSingle)}
                          >
                            {t('Cover on its own')}
                          </button>
                        )}
                      </div>
                    </>
                  )}
                  <div className="rgroup">
                    <div className="rlabel">{t('By type')}</div>
                    <div className="rseg">
                      <button
                        className={!openByType ? 'on' : ''}
                        onClick={() => setOpenByType(false)}
                      >
                        {t('Off')}
                      </button>
                      <button
                        className={openByType ? 'on' : ''}
                        onClick={() => setOpenByType(true)}
                      >
                        {t('On — manga RTL, manhwa scroll')}
                      </button>
                    </div>
                  </div>
                  <div className="rgroup">
                    <div className="rlabel">{t('Apply to')}</div>
                    <div className="rseg">
                      <button
                        className={scope === 'series' ? 'on' : ''}
                        onClick={() => setScope('series')}
                      >
                        {t('This series')}
                      </button>
                      <button
                        className={scope === 'all' ? 'on' : ''}
                        onClick={() => setScope('all')}
                      >
                        {t('All series')}
                      </button>
                    </div>
                    <button className="rreset" onClick={resetLayout}>
                      {t('Reset to default')}
                    </button>
                  </div>
                </>
              )}
              <div className="sub">{t('Extras (all optional)')}</div>
              <button
                onClick={() => setFit(fit === 'width' ? 'height' : 'width')}
                title={t('Shortcut: F')}
              >
                {t('Fit')} <b>{fit === 'width' ? t('Width') : t('Height')}</b>
              </button>
              <button
                onClick={() => setAutoNext((a) => !a)}
                title={t('At the end of a chapter, keep scrolling down to open the next one')}
              >
                {t('Scroll on to next chapter')} <b>{autoNext ? t('On') : t('Off')}</b>
              </button>
              <button
                onClick={() => setBg(bg === 'dark' ? 'black' : bg === 'black' ? 'sepia' : 'dark')}
              >
                {t('Background')}{' '}
                <b>{bg === 'dark' ? t('Theme') : bg === 'black' ? t('Black') : t('Sepia')}</b>
              </button>
              <button
                onClick={() => setAutoRun((r) => !r)}
                disabled={mode !== 'webtoon'}
                title={
                  mode === 'webtoon'
                    ? t('Shortcut: A · Up / Down arrows change the speed')
                    : t('Works in vertical scroll')
                }
              >
                {t('Auto-scroll')} <b>{autoRun ? t('On') : t('Off')}</b>
              </button>
              <button
                onClick={() =>
                  setCtlMode(ctlMode === 'auto' ? 'show' : ctlMode === 'show' ? 'hide' : 'auto')
                }
                title={t('The speed control at the bottom while auto-scrolling')}
              >
                {t('Auto-scroll controls')}{' '}
                <b>
                  {ctlMode === 'auto'
                    ? t('Hide by themselves')
                    : ctlMode === 'show'
                      ? t('Always show')
                      : t('Never show')}
                </b>
              </button>
              <button onClick={() => setTone(TONES[(TONES.indexOf(tone) + 1) % TONES.length])}>
                {t('Page colour')} <b>{t(TONE_NAMES[tone])}</b>
              </button>
              <button
                onClick={() => setSharpen((v) => !v)}
                title={t('Makes blurry, low-quality pages crisper')}
              >
                {t('Sharpen')} <b>{sharpen ? t('On') : t('Off')}</b>
              </button>
              <button
                onClick={() => setAutocrop((v) => !v)}
                title={t('Cuts the plain white or black margins around pages')}
              >
                {t('Cut white borders')} <b>{autocrop ? t('On') : t('Off')}</b>
              </button>
              <TranslationMenu
                translation={translation}
                onSettings={() => setTranslationOpen(true)}
              />
              {pages.length > 0 && (
                <div className="sub">
                  {mode === 'paged'
                    ? spread && view.size === 2
                      ? t('Pages {a}–{b} of {n}', {
                          a: view.start + 1,
                          b: view.start + 2,
                          n: pages.length
                        })
                      : t('Page {i} of {n}', { i: index + 1, n: pages.length })
                    : t('{n} pages', { n: pages.length })}
                </div>
              )}
            </div>
          )}
        </div>
        <ThemeToggle />
      </header>
      <div className="progline">
        <span />
      </div>

      {loading && <div className="hint">{stage || t('Opening chapter and collecting pages…')}</div>}
      {note && <div className="readnote">{note}</div>}
      {error && <div className="error">{error}</div>}

      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
        <filter id="yomi-sharpen">
          <feConvolveMatrix
            order="3"
            kernelMatrix="0 -0.5 0 -0.5 3 -0.5 0 -0.5 0"
            preserveAlpha="true"
          />
        </filter>
      </svg>
      {autoRun && mode === 'webtoon' && pages.length > 0 && (
        <div
          className={`autoscroll${ctlMode === 'show' || (ctlMode === 'auto' && ctlSeen) ? '' : ' hidden'}`}
          role="group"
          aria-label={t('Auto-scroll')}
          onMouseEnter={() => {
            ctlHover.current = true
            showCtl()
          }}
          onMouseLeave={() => {
            ctlHover.current = false
            showCtl()
          }}
        >
          <span className="spin slow" />
          {t('Auto-scroll')}
          <button
            className="iconbtn"
            onClick={() => setSpeed((v) => Math.max(0, v - 1))}
            disabled={speed === 0}
            aria-label={t('Slower')}
          >
            <Icon name="minus" />
          </button>
          <input
            type="range"
            className="speedbar"
            min={0}
            max={SPEEDS.length - 1}
            step={1}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label={t('Auto-scroll speed')}
            title={t('Drag to set the speed (or use the Up / Down arrows)')}
          />
          <b className="speednum">{speed + 1}</b>
          <button
            className="iconbtn"
            onClick={() => setSpeed((v) => Math.min(SPEEDS.length - 1, v + 1))}
            disabled={speed === SPEEDS.length - 1}
            aria-label={t('Faster')}
          >
            <Icon name="plus" />
          </button>
          <button className="secondary" onClick={() => setAutoRun(false)} title={t('Shortcut: A')}>
            {t('Stop')}
          </button>
        </div>
      )}
      {pages.length > 0 && mode === 'webtoon' && (
        <div className="readpct">
          {stillLoading && (
            <span className="loadingpages" title={t('Pages still downloading')}>
              <span className="spin" />
              {t('{done}/{n} pages', { done: settledN, n: pages.length })} ·{' '}
            </span>
          )}
          {pct}%
        </div>
      )}
      {pages.length > 0 && (
        <div
          className={`reader bg-${bg}`}
          ref={scroller}
          onScroll={onScroll}
          onWheel={onWheel}
          style={{ '--pagefilter': pageFilter } as React.CSSProperties}
        >
          <div className="title">{title}</div>
          {mode === 'webtoon' ? (
            <>
              {pages.map((p, i) => renderPage(p, i, false))}
              <div className="endch" dir={uiDir}>
                {stillLoading ? (
                  <div className="pagesleft">
                    <span className="spin" />
                    {t('Pages are still loading · {done} of {n}', {
                      done: settledN,
                      n: pages.length
                    })}
                    <span className="pullbar">
                      <span style={{ width: `${(settledN / pages.length) * 100}%` }} />
                    </span>
                  </div>
                ) : (
                  failedN > 0 && (
                    <div className="pagesleft bad">
                      {failedN === 1
                        ? t("1 page didn't load. Scroll up and press Try again on it.")
                        : t("{n} pages didn't load. Scroll up and press Try again on it.", {
                            n: failedN
                          })}
                    </div>
                  )
                )}
                <div className="endk">
                  終 · {t('End of {chapter}', { chapter: keepEnd(chapter.title) })}
                </div>
                <div className="upnext">
                  {nextCh
                    ? t('Up next: {chapter}', { chapter: keepEnd(nextCh.title) })
                    : t("You're all caught up")}
                </div>
                <div className="endact">
                  {nextCh && (
                    <button className="primary" onClick={() => go(nextCh)}>
                      {t('Next chapter')}
                    </button>
                  )}
                  <button className="secondary" onClick={onBack}>
                    {t('All chapters')}
                  </button>
                </div>
                {nextCh && autoNext && !stillLoading && !showPreview && (
                  <div className="hint2 pullhint">
                    {t('or keep scrolling down')}
                    <span className="pullbar">
                      <span style={{ width: `${pull * 100}%` }} />
                    </span>
                  </div>
                )}
              </div>
              {showPreview && preview && (
                <div className="nextpreview" ref={previewEl}>
                  <div className="title">{preview.title}</div>
                  {preview.pages.map((p) => (
                    <div className="pagebox" key={p}>
                      <div
                        className={`pageinner${fit === 'width' ? ' sized' : ''}`}
                        style={fit === 'width' ? { width: `min(100%, ${zoom}px)` } : {}}
                      >
                        <img
                          className={`page fit-${fit}`}
                          style={
                            fit === 'width'
                              ? { width: '100%' }
                              : { height: `calc((100vh - ${compact ? 88 : 56}px) * ${zoom / 900})` }
                          }
                          src={pageSrc(p, preview.referer)}
                          alt=""
                        />
                        <TranslationLayer
                          src={pageSrc(p, preview.referer)}
                          contain={fit === 'height'}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : spread ? (
            view.size === 2 && view.left !== undefined && view.right !== undefined ? (
              <div
                className="spread"
                style={{ width: `min(100%, ${zoom * 2}px)` }}
                onClick={turnFromClick}
              >
                {renderPage(pages[view.left], view.left, true, false)}
                {renderPage(pages[view.right], view.right, true, false)}
              </div>
            ) : (
              renderPage(pages[view.single ?? view.start], view.single ?? view.start, true)
            )
          ) : (
            renderPage(pages[index], index, true)
          )}
        </div>
      )}
      <TranslationNote translation={translation} onSettings={() => setTranslationOpen(true)} />
      {translationOpen && (
        <TranslationDialog
          choice={translation.choice}
          onChoice={translation.setChoice}
          onChange={translation.refresh}
          onClose={() => setTranslationOpen(false)}
        />
      )}
      {lens && root.current && (
        <ZoomLens
          root={root.current}
          start={lens}
          filter={pageFilter}
          onClose={() => setLens(null)}
        />
      )}
    </div>
  )
}

/** Shown over a page that hasn't arrived yet (a spinner), or that failed to load (with Try again). */
function PageWait({
  n,
  of,
  bad,
  onRetry
}: {
  n: number
  of: number
  bad: boolean
  onRetry: () => void
}): React.JSX.Element {
  return (
    // dir: the page area is kept left to right, so Arabic text in it is set right to left here
    <div className={`pagewait${bad ? ' bad' : ''}`} dir={isRtl() ? 'rtl' : undefined}>
      {bad ? (
        <>
          <span>{t("Page {n} didn't load", { n })}</span>
          <button className="secondary" onClick={onRetry}>
            {t('Try again')}
          </button>
        </>
      ) : (
        <>
          <span className="spin" />
          <span>{t('Loading page {n} of {of}…', { n, of })}</span>
        </>
      )}
    </div>
  )
}
