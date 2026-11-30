// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The reader's side of the translation: opens a session for the chapter, says where the reader is, and gives the
 * button and the menu what they need. The translations themselves go to the pages through translationStore.ts. While
 * it is off, or on the website, none of this listens to anything.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject
} from 'react'
import type {
  SeriesTranslation,
  TranslatedPage,
  TranslationStatus
} from '../../core/translation/api'
import { NO_CROP, wholeFocus, type Crop } from '../../core/translation/place'
import { IS_WEB, pageSrc } from './lib'
import {
  Pace,
  atMostEvery,
  stripSeconds,
  translations,
  type Progress,
  type Sender
} from './translationStore'

/** Which chapter the pages are of, and the site they really come from (null: not known for sure). */
export interface PagesFrom {
  chapter: string
  site: string | null
}

interface Reading {
  /** The series (seriesKey()), and the chapter's address. */
  series: string
  chapter: string
  pages: string[]
  referer: string
  from: PagesFrom
  /** The first pages of the next chapter, once they are known. */
  preview: { pages: string[]; referer: string } | null
  /** Vertical scroll: the pages on screen are watched. Otherwise they are `shown`. */
  webtoon: boolean
  shown: number[]
  /** Changes when the pages' elements are made again. */
  rebuilt: unknown
  /** What is cut off a page's borders. */
  cropOf: (page: number) => Crop | null
  scroller: RefObject<HTMLDivElement | null>
  /** True until the reader has been taken back to the saved place. */
  restoring: RefObject<boolean>
}

export interface ChapterTranslation {
  /** null until it is known, and on the website. */
  status: TranslationStatus | null
  /** It can be used, it is turned on, and not turned off for this series. */
  enabled: boolean
  /** Hidden by the reader, until this reader is closed. */
  hidden: boolean
  choice: SeriesTranslation
  setChoice: (choice: SeriesTranslation) => void
  /** Hides or shows the translations. False when they are not enabled: nothing is changed then. */
  toggle: () => boolean
  retry: () => void
  /** Asks for the settings again. */
  refresh: () => void
  /** This picture has arrived (it was loaded for the reader in any case). */
  loaded: (src: string) => void
}

/** At most 4 a second. */
const VIEW_GAP = 250
/** Pages this many screens high are long strips. */
const LONG = 2

const pace = new Pace()
const NO_PAGES: string[] = []
const NO_CHOICE: SeriesTranslation = {}

const newSession = (): string =>
  Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)

/** The pages' boxes: not those of the next chapter, which have no number. */
const boxesIn = (root: HTMLElement): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>('.pagebox[data-page]')
]
const pageOf = (box: Element): number => Number((box as HTMLElement).dataset.page)

export function useChapterTranslation(reading: Reading): ChapterTranslation {
  const { series, chapter, pages, referer, from, preview, webtoon, shown, rebuilt } = reading
  const { scroller, restoring } = reading
  const [status, setStatus] = useState<TranslationStatus | null>(null)
  const [chosen, setChosen] = useState<{ series: string; choice: SeriesTranslation } | null>(null)
  const [languages, setLanguages] = useState<Record<string, string | undefined> | null>(null)
  const [hidden, setHidden] = useState(false)

  // ---- whether it is on ----

  const refresh = useCallback((): void => {
    if (!IS_WEB) void window.api.translationStatus().then(setStatus, () => undefined)
  }, [])
  useEffect(refresh, [refresh, chapter])

  const turnedOn = !!status?.available && status.settings.enabled
  useEffect(() => {
    if (!turnedOn) return
    let cancelled = false
    void window.api.translationSeriesGet(series).then(
      (choice) => !cancelled && setChosen({ series, choice }),
      () => !cancelled && setChosen({ series, choice: {} })
    )
    return () => {
      cancelled = true
    }
  }, [turnedOn, series])
  useEffect(() => {
    if (!turnedOn) return
    let cancelled = false
    void window.api.listSources().then(
      (list) => !cancelled && setLanguages(Object.fromEntries(list.map((s) => [s.id, s.lang]))),
      () => !cancelled && setLanguages({})
    )
    return () => {
      cancelled = true
    }
  }, [turnedOn])

  const known = chosen?.series === series
  const choice = known ? chosen.choice : NO_CHOICE
  const enabled = turnedOn && known && choice.mode !== 'never'
  // (for a moment after the chapter changes, the pages are still those of the one before)
  const ready = languages !== null && from.chapter === chapter && pages.length > 0
  const on = enabled && ready

  // 'other' only says that the site is neither Arabic nor English
  const siteLanguage = from.site === null ? undefined : languages?.[from.site]
  const language = siteLanguage === 'ar' || siteLanguage === 'en' ? siteLanguage : null

  const srcs = useMemo(() => pages.map((p) => pageSrc(p, referer)), [pages, referer])
  const next = useMemo(
    () => preview?.pages.map((p) => pageSrc(p, preview.referer)) ?? NO_PAGES,
    [preview]
  )

  // ---- the session ----

  const arrived = useRef(new Set<string>())
  /** The pages on screen in vertical scroll; null until that has been looked at. */
  const onScreen = useRef<Set<number> | null>(null)
  const live = useRef<{ id: string; view: Sender } | null>(null)
  const latest = useRef({ reading, srcs, next, hidden })
  useLayoutEffect(() => {
    latest.current = { reading, srcs, next, hidden }
  })

  useEffect(() => {
    const known = new Set([...srcs, ...next])
    for (const src of arrived.current) if (!known.has(src)) arrived.current.delete(src)
  }, [srcs, next])

  useEffect(() => {
    if (!on) return
    const id = newSession()
    const { srcs, next } = latest.current
    translations.open(id, [...srcs, ...next])
    const off = window.api.onTranslation((u) => translations.apply(u))
    const view = atMostEvery(VIEW_GAP, () => {
      const { reading, srcs, next, hidden } = latest.current
      const root = reading.scroller.current
      // Told too early, the first page would be translated instead of the one the reader comes back to
      if (!root || reading.restoring.current) return false
      const active = !hidden && document.visibilityState === 'visible'
      if (reading.webtoon && !onScreen.current && active) return false
      const place = placeIn(root, reading, onScreen.current, srcs, arrived.current)
      window.api.translationView({
        session: id,
        ...place,
        loaded: [...srcs, ...next].filter((src) => arrived.current.has(src)),
        active
      })
      return true
    })
    live.current = { id, view }
    return () => {
      live.current = null
      view.stop()
      off()
      translations.close(id)
      window.api.translationClose(id)
    }
  }, [on, chapter])

  useEffect(() => {
    if (!on || !live.current) return
    const { id, view } = live.current
    window.api.translationOpen({ id, series, language, pages: srcs, nextChapter: next })
    view.ask()
  }, [on, chapter, series, language, srcs, next])

  // Turned off, or the reader was closed: nothing is kept
  useEffect(() => (enabled ? () => translations.clear() : undefined), [enabled])
  useEffect(() => translations.setHidden(hidden), [hidden])
  useEffect(() => () => translations.setHidden(false), [])

  // ---- where the reader is ----

  useEffect(() => {
    const root = scroller.current
    if (!on || !webtoon || !root) return
    // (a page that only touches the edge of the screen is not on it)
    const watcher = new IntersectionObserver(
      (entries) => {
        const visible = (onScreen.current ??= new Set())
        for (const e of entries) {
          if (e.isIntersecting) visible.add(pageOf(e.target))
          else visible.delete(pageOf(e.target))
        }
        live.current?.view.ask()
      },
      { root, rootMargin: '-1px 0px' }
    )
    for (const box of boxesIn(root)) watcher.observe(box)
    return () => {
      watcher.disconnect()
      onScreen.current = null
    }
  }, [on, webtoon, srcs, rebuilt, scroller])

  useEffect(() => {
    const root = scroller.current
    if (!on || !root) return
    let top = root.scrollTop
    const moved = (): void => {
      if (webtoon && !restoring.current && root.clientHeight > 0)
        pace.move((root.scrollTop - top) / root.clientHeight, Date.now())
      top = root.scrollTop
      live.current?.view.ask()
    }
    root.addEventListener('scroll', moved, { passive: true })
    return () => root.removeEventListener('scroll', moved)
  }, [on, webtoon, chapter, scroller, restoring])

  useEffect(() => pace.reset(), [webtoon])

  const first = Math.min(...shown)
  const before = useRef(first)
  useEffect(() => {
    if (on && !webtoon && !restoring.current) pace.move(first - before.current, Date.now())
    before.current = first
    live.current?.view.ask()
  }, [on, webtoon, first, shown.length, restoring])

  // Time only counts while the reader can be reading
  useEffect(() => {
    if (!on) return
    const look = (): void => {
      const visible = document.visibilityState === 'visible'
      pace.run(visible && document.hasFocus(), Date.now())
      translations.setActive(visible && !hidden)
      live.current?.view.ask()
    }
    // (the settings may have been changed in Yomi's other window)
    const back = (): void => {
      look()
      refresh()
    }
    look()
    window.addEventListener('focus', back)
    window.addEventListener('blur', look)
    document.addEventListener('visibilitychange', look)
    return () => {
      window.removeEventListener('focus', back)
      window.removeEventListener('blur', look)
      document.removeEventListener('visibilitychange', look)
      pace.run(false, Date.now())
    }
  }, [on, hidden, refresh])

  // ---- what the reader can do ----

  const loaded = useCallback((src: string): void => {
    arrived.current.add(src)
    live.current?.view.ask()
  }, [])
  const retry = useCallback((): void => {
    if (live.current) window.api.translationRetry(live.current.id)
  }, [])
  const toggle = (): boolean => {
    if (enabled) setHidden(!hidden)
    return enabled
  }
  const setChoice = (next: SeriesTranslation): void => {
    setChosen({ series, choice: next })
    void window.api.translationSeriesSet(series, next)
  }

  return { status, enabled, hidden, choice, setChoice, toggle, retry, refresh, loaded }
}

/** Where the reader is, and how long each page is expected to take. */
function placeIn(
  root: HTMLElement,
  { webtoon, shown, cropOf }: Reading,
  onScreen: Set<number> | null,
  srcs: string[],
  arrived: Set<string>
): { visible: number[]; focus: number; readSeconds: number[]; longStrips: boolean } {
  const screen = root.getBoundingClientRect()
  const middle = screen.top + screen.height / 2
  const rects = new Map(boxesIn(root).map((box) => [pageOf(box), box.getBoundingClientRect()]))

  let visible = webtoon ? [...(onScreen ?? [])] : shown
  visible = visible.filter((i) => i < srcs.length).sort((a, b) => a - b)
  // Between chapters no page may be on screen: the last one passed is still where the reader is
  if (visible.length === 0) {
    const passed = [...rects].filter(([, r]) => r.top <= middle).map(([i]) => i)
    visible = [Math.max(0, ...passed)]
  }
  const rect = rects.get(visible[0])
  const down = rect && rect.height > 0 ? (middle - rect.top) / rect.height : 0

  const seconds = pace.seconds()
  const screens = srcs.map((src, i) => {
    const height = arrived.has(src) ? rects.get(i)?.height : undefined
    return height ? height / Math.max(1, screen.height) : null
  })
  const known = screens.filter((n) => n !== null)
  return {
    visible,
    focus: wholeFocus(down, cropOf(visible[0]) ?? NO_CROP),
    readSeconds: webtoon ? stripSeconds(screens, seconds) : srcs.map(() => seconds),
    longStrips:
      webtoon && known.length > 0 && known.reduce((a, b) => a + b, 0) > known.length * LONG
  }
}

/** What to draw on a picture. Only that picture is drawn again when it changes. */
export function useTranslatedPage(src: string): TranslatedPage | null {
  const subscribe = useCallback((cb: () => void) => translations.subscribe(src, cb), [src])
  return useSyncExternalStore(subscribe, () => translations.shown(src))
}

const subscribeProgress = (cb: () => void): (() => void) => translations.subscribe('', cb)

/** How the translation is getting on. */
export function useTranslationProgress(): Progress {
  return useSyncExternalStore(subscribeProgress, () => translations.progress())
}
