import { useCallback, useEffect, useRef, useState } from 'react'
import DeleteSite from './DeleteSite'
import type {
  CrawlProgress,
  FollowInfo,
  ProgressRecord,
  SearchHit,
  SourceInfo,
  UpdateStatus
} from '../../../preload/index.d'
import {
  IS_WEB,
  OpenChapter,
  OpenSeries,
  fallbackCover,
  coverSrc,
  readingLang,
  shortSites
} from '../lib'
import { ago, isRtl, num, t } from '../i18n'
import Featured from './Featured'
import GenreProgress from './GenreProgress'
import { Icon } from './Icon'
import { BecauseYouRead } from './Similar'
import { useRowFit } from '../useRowFit'
import { MalTopRow } from './Mal'
import { notYetAdded } from '../siteDirectory'
import { chooseSort, parseSort, sortText } from '../../../core/sortOrder'

const PAGE = 60

interface Props {
  onOpen: (s: OpenSeries) => void
  /** True while this screen is the visible one (it stays mounted behind the reader). */
  active: boolean
  /** "all" is Discover; "added" shows only the titles you saved by address. */
  shelf: 'all' | 'added'
  /** The search text (the box lives in the top bar). */
  q: string
  onRead: (s: OpenSeries, c: OpenChapter) => void
}

interface AddedTitle {
  sourceId: string
  sourceName: string
  url: string
  title: string
  cover: string
  chapters: number
}

export default function Browse({
  onOpen,
  active,
  shelf,
  q: topQ,
  onRead
}: Props): React.JSX.Element {
  // The search box above All titles searches inside what you picked there (language, type, sites, genre). The search
  // bar at the top of the window, when it has text, wins.
  const [findText, setFindText] = useState('')
  const [findQ, setFindQ] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setFindQ(findText.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [findText])
  const q = topQ.trim() ? topQ : findQ
  // The row of site chips takes a lot of room: it can be folded away (and stays that way next time).
  const [sitesOpen, setSitesOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('browse.sitesOpen') === '1'
    } catch {
      return false
    }
  })
  const toggleSites = (): void =>
    setSitesOpen((o) => {
      try {
        localStorage.setItem('browse.sitesOpen', o ? '0' : '1')
      } catch {
        /* the choice just won't stick */
      }
      return !o
    })
  const [recent, setRecent] = useState<ProgressRecord[]>([])
  const [follows, setFollows] = useState<FollowInfo[]>([])
  const [upd, setUpd] = useState<UpdateStatus | null>(null)
  const [added, setAdded] = useState<AddedTitle[]>([])
  // Which sites are searched. null means all of them; otherwise the chosen ones (remembered between launches).
  const [picked, setPicked] = useState<string[] | null>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('pickedSites') ?? 'null')
      return Array.isArray(v) && v.length > 0 ? (v as string[]) : null
    } catch {
      return null
    }
  })
  const [pickerOpen, setPickerOpen] = useState(false)
  const choose = (next: string[] | null): void => {
    setPicked(next)
    try {
      localStorage.setItem('pickedSites', JSON.stringify(next))
    } catch {
      /* not critical */
    }
  }
  // one or more orders, the most important first (see core/sortOrder.ts)
  const [sort, setSort] = useState<string>(() => {
    try {
      return sortText(parseSort(localStorage.getItem('browse.sort')))
    } catch {
      return 'site'
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('browse.sort', sort)
    } catch {
      /* not critical */
    }
  }, [sort])
  const [genre, setGenre] = useState('')
  const [genreList, setGenreList] = useState<{ name: string; count: number }[]>([])
  const [noGenre, setNoGenre] = useState(0)
  // All / Manga / Manhwa / Manhua: only titles whose type a series page has stated are in the three type tabs
  const [kind, setKind] = useState<'' | 'manga' | 'manhwa' | 'manhua'>('')
  const [counts, setCounts] = useState<{ manga: number; manhwa: number; manhua: number } | null>(
    null
  )
  const [sources, setSources] = useState<SourceInfo[]>([])
  // The sites actually searched (a site that was removed can't stay ticked). Empty = all of them.
  // Language switch: All sites, only English sites, or only Arabic sites (remembered)
  const [lang, setLangState] = useState<'' | 'en' | 'ar'>(() => {
    try {
      const v = localStorage.getItem('browse.lang')
      return v === 'en' || v === 'ar' ? v : ''
    } catch {
      return ''
    }
  })
  const setLang = (v: '' | 'en' | 'ar'): void => {
    setLangState(v)
    try {
      localStorage.setItem('browse.lang', v)
    } catch {
      /* not critical */
    }
  }
  const langOk = (s: SourceInfo): boolean => !lang || s.lang === lang
  const pickedIds = picked ? picked.filter((id) => sources.some((s) => s.id === id)) : []
  // the sites searched: the ones you ticked (or all), narrowed to the chosen language
  const sourceIds = lang
    ? (pickedIds.length ? pickedIds : sources.map((s) => s.id)).filter((id) =>
        sources.some((s) => s.id === id && langOk(s))
      )
    : pickedIds
  const sourceKey = sourceIds.join(',')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [total, setTotal] = useState(0)
  const [unreachable, setUnreachable] = useState(false)
  const [siteUrl, setSiteUrl] = useState('')
  const [adding, setAdding] = useState(false)
  const [stage, setStage] = useState('')
  const [addError, setAddError] = useState('')
  // Popular sites start open; hiding them is remembered on this computer
  const [dirOpen, setDirOpen] = useState(() => {
    try {
      return localStorage.getItem('popularSitesHidden') !== '1'
    } catch {
      return true
    }
  })
  const toggleDir = (): void =>
    setDirOpen((o) => {
      try {
        localStorage.setItem('popularSitesHidden', o ? '1' : '0')
      } catch {
        /* not remembered */
      }
      return !o
    })
  const [progress, setProgress] = useState<Record<string, CrawlProgress>>({})
  const asked = useRef(new Set<string>())
  // Resting the mouse on a cover for a moment starts reading that series in the background.
  const hoverTimer = useRef<number | undefined>(undefined)
  const hoverPrefetch = (h: SearchHit): void => {
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = window.setTimeout(() => {
      void window.api.prefetchSeries(h.title, h.entries, readingLang())
    }, 350)
  }
  const scrollerRef = useRef<HTMLDivElement>(null)
  const gridTop = useRef<HTMLDivElement>(null)
  // Every search is a new "generation". Anything that comes back from an older one is dropped, so rows of the
  // previous site or page can never end up in front of the new ones.
  const gen = useRef(0)
  const lastRefresh = useRef(0)
  // While Discover is hidden (you are reading or on another screen) it doesn't search: every search walks all your
  // titles in the main process, which also hands the reader its pictures, so searches behind the reader made
  // scrolling stall. A search that was skipped runs once you come back.
  const activeRef = useRef(active)
  const missed = useRef(false)
  const searchDelay = useRef(150) // typing is debounced; clicking a page is immediate

  // Pages: the grid shows PAGE titles at a time.
  const [page, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(total / PAGE))
  // Scrolling past the end of a page turns to the next one (can be switched off; remembered).
  const [autoNext, setAutoNext] = useState<boolean>(() => {
    try {
      return localStorage.getItem('autoNextPage') !== '0'
    } catch {
      return true
    }
  })
  const [pull, setPull] = useState(0) // 0..1: how far the scroll-past-the-end gesture has got
  const pullAcc = useRef(0)
  const pullTimer = useRef<number | undefined>(undefined)
  const bottomSince = useRef(0)

  // Yomi Library sites hidden in Settings are left out here (search leaves them out too)
  const refreshSources = useCallback(async () => {
    try {
      setSources((await window.api.listSources()).filter((s) => !s.hidden))
    } finally {
      setSourcesKnown(true)
    }
  }, [])
  const [deleting, setDeleting] = useState<SourceInfo | null>(null)

  // a language or ticked sites were chosen: which sites that means is known once the site list has arrived (searching
  // before that was work for nothing)
  const [sourcesKnown, setSourcesKnown] = useState(false)
  const canSearch = sourcesKnown || (!lang && !picked)
  const answered = useRef(false)

  const runSearch = useCallback(async () => {
    if (!canSearch) return
    const myGen = ++gen.current
    const show = (r: Awaited<ReturnType<typeof window.api.search>>): void => {
      setTotal(r.total)
      setHits(r.hits)
      setCounts(r.counts ?? null)
      setGenreList(r.genres ?? [])
      setNoGenre(r.noGenre ?? 0)
    }
    // just opened: the first page as it was last time, while today's is put together
    if (!answered.current && !q && page === 0 && !kind && !genre)
      void window.api
        .searchSaved(sourceKey ? sourceKey.split(',') : [], sort)
        .then((r) => r && !answered.current && myGen === gen.current && show(r))
        .catch(() => undefined)
    let res: Awaited<ReturnType<typeof window.api.search>>
    try {
      res = await window.api.search(
        q,
        sourceKey ? sourceKey.split(',') : [],
        sort,
        page * PAGE,
        PAGE,
        kind || undefined,
        genre || undefined
      )
    } catch {
      return // a failed search leaves the grid as it is; the next one tries again
    }
    if (myGen !== gen.current) return // replaced while we waited
    answered.current = true
    setUnreachable(!!res.unreachable)
    show(res)
    // the list got shorter (a site was removed, a filter changed): don't sit on a page that no longer exists
    const last = Math.max(0, Math.ceil(res.total / PAGE) - 1)
    if (page > last) setPage(last)
  }, [canSearch, q, sourceKey, sort, page, kind, genre])

  // (on the web: tries again when the internet is back)
  useEffect(() => {
    if (!unreachable) return
    const again = (): void => void runSearch()
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [unreachable, runSearch])

  const goPage = (n: number): void => {
    const target = Math.min(Math.max(0, n), pages - 1)
    if (target === page) return
    searchDelay.current = 0
    setPage(target)
    gridTop.current?.scrollIntoView({ block: 'start' })
  }

  // A new query / site / sort starts again from page 1.
  useEffect(() => {
    setPage(0)
  }, [q, sourceKey, sort, kind, genre])

  // Mouse wheel past the bottom of the page: keep scrolling and the next page opens. A short pause after reaching
  // the bottom keeps the momentum of getting there from flipping the page by accident.
  const onWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    const el = e.currentTarget
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2
    if (!autoNext || !atBottom || e.deltaY <= 0 || page >= pages - 1) {
      bottomSince.current = 0
      if (pullAcc.current !== 0) {
        pullAcc.current = 0
        setPull(0)
      }
      return
    }
    const now = Date.now()
    if (bottomSince.current === 0) bottomSince.current = now
    if (now - bottomSince.current < 450) return
    pullAcc.current += e.deltaY
    setPull(Math.min(1, pullAcc.current / 500))
    window.clearTimeout(pullTimer.current)
    pullTimer.current = window.setTimeout(() => {
      pullAcc.current = 0
      setPull(0)
    }, 700)
    if (pullAcc.current >= 500) {
      pullAcc.current = 0
      bottomSince.current = 0
      setPull(0)
      goPage(page + 1)
    }
  }

  const setAuto = (on: boolean): void => {
    setAutoNext(on)
    try {
      localStorage.setItem('autoNextPage', on ? '1' : '0')
    } catch {
      /* not critical */
    }
  }

  /** Page bar: « ‹ 1 … 4 5 [6] 7 8 … 120 › » plus a "go to" box. */
  const pager = (): React.JSX.Element | null => {
    if (pages <= 1) return null
    const nums: (number | '…')[] = []
    const want = new Set([0, pages - 1, page - 2, page - 1, page, page + 1, page + 2])
    const sorted = [...want].filter((n) => n >= 0 && n < pages).sort((a, b) => a - b)
    sorted.forEach((n, i) => {
      if (i > 0 && n - sorted[i - 1] > 1) nums.push('…')
      nums.push(n)
    })
    return (
      <div className="pager">
        <button
          className="pg"
          disabled={page === 0}
          onClick={() => goPage(0)}
          title={t('First page')}
        >
          «
        </button>
        <button className="pg" disabled={page === 0} onClick={() => goPage(page - 1)}>
          {t('‹ Prev')}
        </button>
        {nums.map((n, i) =>
          n === '…' ? (
            <span key={`gap${i}`} className="gap">
              …
            </span>
          ) : (
            <button key={n} className={`pg${n === page ? ' on' : ''}`} onClick={() => goPage(n)}>
              {n + 1}
            </button>
          )
        )}
        <button className="pg" disabled={page >= pages - 1} onClick={() => goPage(page + 1)}>
          {t('Next ›')}
        </button>
        <button
          className="pg"
          disabled={page >= pages - 1}
          onClick={() => goPage(pages - 1)}
          title={t('Last page')}
        >
          »
        </button>
        <span className="goto">
          {t('go to')}{' '}
          <input
            type="number"
            min={1}
            max={pages}
            placeholder={String(page + 1)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const v = Number((e.target as HTMLInputElement).value)
                if (v >= 1) goPage(v - 1)
                ;(e.target as HTMLInputElement).value = ''
              }
            }}
          />{' '}
          {t('of {n}', { n: num(pages) })}
        </span>
        <label
          className="auto"
          title={t('Keep scrolling past the bottom of a page to open the next one')}
        >
          <input type="checkbox" checked={autoNext} onChange={(e) => setAuto(e.target.checked)} />{' '}
          {t('scroll down for next page')}
        </label>
      </div>
    )
  }

  useEffect(() => {
    refreshSources()
  }, [refreshSources])

  // Right after an install or update the data files can be busy for a moment: if the site list comes back empty,
  // ask again every 2 s for half a minute, so your library shows up by itself.
  const retried = useRef(0)
  useEffect(() => {
    if (sources.length > 0 || retried.current >= 15) return
    const timer = setTimeout(() => {
      retried.current++
      void refreshSources()
      void runSearch()
      window.api.progressRecent(12).then(setRecent)
      window.api.followList().then(setFollows)
    }, 2000)
    return () => clearTimeout(timer)
  }, [sources, refreshSources, runSearch])

  // Reload "Continue reading" and "New chapters" every time we come back to this screen.
  useEffect(() => {
    activeRef.current = active
    if (!active) return
    if (missed.current) {
      missed.current = false
      void refreshSources()
      void runSearch()
    }
    window.api.progressRecent(12).then(setRecent)
    window.api.followList().then(setFollows)
    window.api.updatesStatus().then(setUpd)
  }, [active])
  const [addUrl, setAddUrl] = useState('')
  const [addBusy, setAddBusy] = useState(false)
  const [addErr, setAddErr] = useState('')
  const [addMsg, setAddMsg] = useState('')
  useEffect(() => {
    if (!active) return
    ;(async () => {
      // titles an earlier version kept in the window's own storage move to the app's saved data (once)
      try {
        const old = JSON.parse(localStorage.getItem('addedTitles') ?? '[]')
        if (Array.isArray(old) && old.length > 0) {
          await window.api.titleImport(old)
          localStorage.removeItem('addedTitles')
        }
      } catch {
        /* nothing to move */
      }
      setAdded(await window.api.titleList())
    })()
  }, [active])

  const addTitle = async (andDownload: boolean): Promise<void> => {
    if (!addUrl.trim() || addBusy) return
    setAddBusy(true)
    setAddErr('')
    setAddMsg('')
    try {
      const r = await window.api.titleAdd(addUrl.trim())
      if (!r.ok) {
        setAddErr(r.error)
        return
      }
      const a = r.data
      setAdded(await window.api.titleList())
      setAddUrl('')
      if (andDownload) {
        setAddMsg(t('Reading the chapter list…'))
        const d = await window.api.getSeries(a.sourceId, a.url, 'auto')
        if (!d.ok) {
          setAddErr(d.error)
          setAddMsg('')
          return
        }
        const ref = new URL(a.url).origin + '/'
        window.api.downloadEnqueue(
          d.data.chapters.map((c) => ({
            chapterUrl: c.url,
            alts: c.alts,
            chapterTitle: c.title,
            seriesUrl: a.url,
            seriesTitle: d.data.title || a.title,
            sourceId: a.sourceId,
            referer: ref
          }))
        )
        setAddMsg(
          t('Queued {n} chapters of "{title}". Watch them in Downloads.', {
            n: num(d.data.chapters.length),
            title: a.title
          })
        )
      } else {
        setAddMsg(
          a.already
            ? t('Updated "{title}" ({n} chapters).', { title: a.title, n: num(a.chapters) })
            : t('Added "{title}" ({n} chapters).', { title: a.title, n: num(a.chapters) })
        )
      }
    } finally {
      setAddBusy(false)
    }
  }

  const removeAddedTitle = async (a: AddedTitle): Promise<void> => {
    if (
      !window.confirm(
        t(
          'Remove "{title}" from "Added by me"?\n\nDownloaded chapters are kept (delete them in Downloads).',
          { title: a.title }
        )
      )
    )
      return
    await window.api.titleRemove(a.url)
    setAdded(await window.api.titleList())
  }

  // The background checker tells us when it starts, finds something or finishes.
  useEffect(() => {
    return window.api.onUpdates((s) => {
      setUpd(s)
      window.api.followList().then(setFollows)
      if (IS_WEB) window.api.progressRecent(12).then(setRecent) // (another device's reading arrived)
    })
  }, [])

  const openFollow = (f: FollowInfo): void => {
    const name = sources.find((s) => s.id === f.sourceId)?.name ?? f.sourceId
    onOpen({
      title: f.title,
      cover: f.cover,
      coverReferer: f.coverReferer,
      entries: [{ sourceId: f.sourceId, sourceName: name, url: f.seriesUrl }]
    })
  }
  // with a language chosen, your own shelves show only that language's sites too
  const inLang = (id: string): boolean => !lang || sources.find((x) => x.id === id)?.lang === lang
  const followsL = follows.filter((f) => inLang(f.sourceId))
  // one card per series: the same title read on two sites (or under two names of one site) shows once, the latest
  const seenTitle = new Set<string>()
  const recentL = recent.filter((r) => {
    if (!inLang(r.sourceId)) return false
    const k = r.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    if (seenTitle.has(k)) return false
    seenTitle.add(k)
    return true
  })
  const seenNew = new Set<string>()
  // one chip per series, also when it is followed on two sites
  const withNew = followsL.filter((f) => {
    const k = f.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    if (f.unread <= 0 || seenNew.has(k)) return false
    seenNew.add(k)
    return true
  })

  const openRecent = (r: ProgressRecord): void => {
    const name = sources.find((s) => s.id === r.sourceId)?.name ?? r.sourceId
    onOpen({
      title: r.title,
      cover: r.cover,
      coverReferer: r.coverReferer,
      entries: [{ sourceId: r.sourceId, sourceName: name, url: r.seriesUrl }]
    })
  }

  // Search whenever the query / filters / page change (typing is debounced, clicking a page is immediate).
  useEffect(() => {
    const timer = setTimeout(() => runSearch(), searchDelay.current)
    searchDelay.current = 150
    return () => clearTimeout(timer)
  }, [runSearch])

  // Live crawl progress: update counts and re-run the search (throttled) so the grid fills in.
  const search = useRef(runSearch)
  useEffect(() => {
    search.current = runSearch
  }, [runSearch])
  useEffect(() => {
    return window.api.onProgress((p) => {
      // (the search below may still get the list from before the scan while a new one is made: look again after that)
      if (p.done) window.setTimeout(() => activeRef.current && void search.current(), 8000)
      setProgress((prev) => ({ ...prev, [p.sourceId]: p }))
      const now = Date.now()
      if (!activeRef.current) {
        missed.current = true
        return
      }
      if (p.done || now - lastRefresh.current > 2500) {
        lastRefresh.current = now
        refreshSources()
        runSearch()
      }
    })
  }, [refreshSources, runSearch])

  // Titles that came from a sitemap only have a URL-derived name and no cover. Ask for the real ones for whatever
  // is on screen (a few at a time), then patch the cards in place.
  useEffect(() => {
    const need = hits
      .filter((h) => h.needsInfo)
      .map((h) => h.entries[0].url)
      .filter((u) => !asked.current.has(u))
      .slice(0, 30)
    if (need.length === 0) return
    need.forEach((u) => asked.current.add(u))
    window.api.enrich(need).then((rows) => {
      if (rows.length === 0) return
      const byUrl = new Map(rows.map((r) => [r.url, r]))
      setHits((prev) =>
        prev.map((h) => {
          const r = byUrl.get(h.entries[0].url)
          return r
            ? {
                ...h,
                title: r.title || h.title,
                cover: r.cover || h.cover,
                coverFallback: '',
                needsInfo: false
              }
            : h
        })
      )
    })
  }, [hits])

  /** Adds the pasted address, or `picked` when a site from the Popular sites list was chosen. */
  const addSite = async (picked?: string): Promise<void> => {
    const url = picked ?? siteUrl
    if (!url.trim()) return
    setAdding(true)
    setAddError('')
    setStage(t('Starting…'))
    const off = window.api.onDetect(setStage)
    const res = await window.api.addSite(url)
    off()
    setStage('')
    setAdding(false)
    if (!res.ok) return setAddError(res.error)
    if (!picked) setSiteUrl('')
    choose(null) // show everything, so the new site is visible
    refreshSources()
  }

  const removeSite = async (s: SourceInfo): Promise<void> => {
    setDeleting(null)
    await window.api.removeSite(s.id)
    if (picked?.includes(s.id)) {
      const rest = picked.filter((id) => id !== s.id)
      choose(rest.length > 0 ? rest : null)
    }
    refreshSources()
    runSearch()
  }

  // Continue reading: one row that fits the window; "Show all" opens the rest (not remembered)
  const [recentAll, setRecentAll] = useState(false)
  const [recentRef, recentCols] = useRowFit()
  const sortParts = sort.split('+')
  const sortNames: Record<string, string> = {
    site: sourceIds.length === 1 || sources.length === 1 ? t('Site order') : t('Mixed'),
    chapters: t('Most chapters'),
    sites: t('On most sites'),
    genre: t('By genre'),
    az: t('A – Z'),
    za: t('Z – A')
  }
  // (the website's catalog doesn't know how many chapters titles have, and sorts by one thing)
  const sortOptions = Object.keys(sortNames).filter((x) => !IS_WEB || x !== 'chapters')
  const sortPlaces =
    IS_WEB || ['site', 'az', 'za'].includes(sortParts[sortParts.length - 1])
      ? sortParts
      : [...sortParts, '']
  const ready = notYetAdded(sources) // Popular sites you haven't added yet
  // a few of each language at first, so the list stays small; "Show all" opens the rest (not remembered)
  const [dirAll, setDirAll] = useState(false)
  const DIR_FIRST = 4
  const dirMore = (['ar', 'en'] as const).some(
    (l) => ready.filter((s) => s.lang === l).length > DIR_FIRST
  )

  return (
    <div className="browse" ref={scrollerRef} onWheel={onWheel}>
      {shelf === 'added' ? (
        <div className="pagehead">
          <div>
            <div className="kicker">私の追加</div>
            <h1>{t('Added by me')}</h1>
            <p>{t('Single titles you saved by pasting their page address.')}</p>
          </div>
          <div className="pageact">
            <span>
              <b>{num(added.length)}</b> {added.length === 1 ? t('title') : t('titles')}
            </span>
          </div>
        </div>
      ) : (
        <div className="pagehead">
          <div>
            <div className="eyebrow">{t('Your combined catalog')}</div>
            <h1>{t('Discover')}</h1>
            <p>{t('One quiet place for every series you follow.')}</p>
          </div>
          <div className="pageact">
            <span>
              <b>{num(sources.reduce((n, x) => n + x.count, 0))}</b> {t('titles')} ·{' '}
              {sources.length === 1 ? t('1 site') : t('{n} sites', { n: num(sources.length) })}
            </span>
          </div>
        </div>
      )}
      {shelf === 'all' && <GenreProgress />}
      {shelf === 'all' && (
        <>
          <div className="addsite">
            <p>
              <b>{t('Add a site')}</b> —{' '}
              {t("paste any manga site's address and it joins your catalog.")}
            </p>
            <span className="add">
              <input
                placeholder="https://"
                dir="ltr"
                value={siteUrl}
                onChange={(e) => setSiteUrl(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addSite()}
              />
              <button onClick={() => void addSite()} disabled={adding}>
                {adding ? t('Detecting…') : t('+ Add')}
              </button>
            </span>
          </div>
          {ready.length > 0 && (
            <div className="sitedir">
              <div className="sitedirhead">
                <div>
                  <b>{t('Popular sites')}</b>
                  <span>
                    {t('{n} sites tested with Yomi — click one to add it to your catalog.', {
                      n: num(ready.length)
                    })}
                  </span>
                </div>
                <button className="mini" onClick={toggleDir}>
                  {dirOpen ? t('Hide') : t('Show')}
                </button>
              </div>
              {dirOpen &&
                (['ar', 'en'] as const).map((lang) => {
                  const all = ready.filter((s) => s.lang === lang)
                  const group = dirAll ? all : all.slice(0, DIR_FIRST)
                  if (group.length === 0) return null
                  return (
                    <div key={lang} className="sitedirgroup">
                      <span className="sitedirlang">{lang === 'ar' ? 'العربية' : 'English'}</span>
                      {group.map((s) => (
                        <button
                          key={s.url}
                          className="sitepick"
                          disabled={adding}
                          title={s.url}
                          onClick={() => void addSite(s.url)}
                        >
                          + <bdi>{s.name}</bdi>
                        </button>
                      ))}
                    </div>
                  )
                })}
              {dirOpen && dirMore && (
                <button className="mini sitedirmore" onClick={() => setDirAll(!dirAll)}>
                  {dirAll ? t('Show fewer') : t('Show all {n}', { n: num(ready.length) })}
                </button>
              )}
            </div>
          )}
          <div className="sitesbar">
            <button
              className="mini big"
              onClick={toggleSites}
              title={sitesOpen ? t('Hide the site list') : t('Show the site list')}
            >
              {sitesOpen || sources.length === 0 ? '▾' : isRtl() ? '◂' : '▸'}{' '}
              {sources.length === 1 ? t('1 site') : t('{n} sites', { n: num(sources.length) })}
            </button>
            <span className="sub">
              {t('{n} titles', { n: num(sources.reduce((n, x) => n + x.count, 0)) })}
              {sources.some((x) => x.crawling) && ` · ${t('scanning…')}`}
            </span>
          </div>
          <div
            className="sites"
            style={{ display: sitesOpen || sources.length === 0 ? undefined : 'none' }}
          >
            {sources.map((s) => {
              const p = progress[s.id]
              const busy = s.crawling && !(p && p.done)
              return (
                <span key={s.id} className="chip">
                  <b>{s.name}</b>{' '}
                  {(s.lang === 'ar' || s.lang === 'en') && (
                    <small className={`langtag ${s.lang}`}>{s.lang === 'ar' ? t('Arabic') : t('English')}</small>
                  )}{' '}
                  {num(s.count)}
                  {busy && <em> · {t('scanning page {n}…', { n: num(p?.pages ?? 1) })}</em>}
                  {p?.done && p.error && <em className="bad"> · {p.error}</em>}
                  {busy ? (
                    <button className="mini" onClick={() => window.api.cancelCrawl(s.id)}>
                      {t('stop')}
                    </button>
                  ) : (
                    <>
                      {!s.fixed && (
                        <button
                          className="mini"
                          title={t('Fetch new titles')}
                          onClick={() => window.api.crawl(s.id)}
                        >
                          {t('refresh')}
                        </button>
                      )}
                      <button
                        className="mini"
                        title={t('Delete site')}
                        onClick={() => setDeleting(s)}
                      >
                        ✕
                      </button>
                    </>
                  )}
                </span>
              )
            })}
          </div>
          {deleting && (
            <DeleteSite
              site={deleting}
              onKeep={() => setDeleting(null)}
              onDelete={() => void removeSite(deleting)}
            />
          )}
          {addError && <div className="error small">{addError}</div>}
          {adding && stage && <div className="stage">⏳ {stage}</div>}

          {sources.length > 0 && upd && (
            <div className="updbar">
              <span>
                {t('Following {n} series', { n: num(upd.following) })} ·{' '}
                {upd.checking
                  ? t('checking for new chapters…')
                  : upd.lastChecked
                    ? t('checked {ago}', { ago: ago(upd.lastChecked) })
                    : t('not checked yet')}
              </span>
              <button
                className="mini"
                disabled={upd.checking}
                onClick={() => window.api.updatesCheck()}
              >
                {t('check now')}
              </button>
              <label
                className="auto"
                title={t('Download new chapters of the series you follow as soon as they appear')}
              >
                <input
                  type="checkbox"
                  checked={upd.autoDownload}
                  onChange={(e) => window.api.updatesSetAutoDownload(e.target.checked)}
                />{' '}
                {t('auto-download new chapters')}
              </label>
            </div>
          )}
        </>
      )}

      {sources.length === 0 ? (
        <div className="hint">
          {t(
            "Paste a manga site URL above (for example the site's home page) and I'll list every series on it."
          )}
        </div>
      ) : (
        <>
          {shelf === 'added' ? (
            <>
              <div className="invite">
                <div className="kicker" style={{ color: 'var(--primary-text)' }}>
                  <Icon name="link" />
                </div>
                <h3>{t('Save a single title')}</h3>
                <p>
                  {t(
                    "Paste the address of a title's page from any site. It is saved here and opens like any other series."
                  )}
                </p>
                <span className="add">
                  <input
                    placeholder={t('https://… the address of one title')}
                    value={addUrl}
                    onChange={(e) => setAddUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void addTitle(false)}
                  />
                  <button onClick={() => void addTitle(false)} disabled={addBusy || !addUrl.trim()}>
                    {addBusy ? t('Reading…') : t('Add title')}
                  </button>
                  <button
                    onClick={() => void addTitle(true)}
                    disabled={addBusy || !addUrl.trim()}
                    title={t('Add it and queue every chapter for download')}
                  >
                    {t('Add + download all')}
                  </button>
                </span>
              </div>
              {addErr && <div className="error small">{addErr}</div>}
              {addMsg && <div className="stage">{addMsg}</div>}
              {added.length === 0 && (
                <div className="hint">
                  {t(
                    'Nothing here yet. Paste the address of one title above and it is saved here.'
                  )}
                </div>
              )}
              <div className="grid">
                {added
                  .filter(
                    (a) => !q.trim() || a.title.toLowerCase().includes(q.trim().toLowerCase())
                  )
                  .map((a) => (
                    <div key={a.url} className="cwrap">
                      <button
                        className="card"
                        onClick={() =>
                          onOpen({
                            title: a.title,
                            cover: a.cover,
                            coverReferer: new URL(a.url).origin + '/',
                            entries: [
                              { sourceId: a.sourceId, sourceName: a.sourceName, url: a.url }
                            ]
                          })
                        }
                      >
                        <div className="cover">
                          {a.cover ? (
                            <img
                              loading="lazy"
                              src={coverSrc(a.cover, new URL(a.url).origin + '/')}
                            />
                          ) : (
                            <div className="ph">{a.title.trim().slice(0, 1).toUpperCase()}</div>
                          )}
                        </div>
                        <div className="name" title={a.title}>
                          {a.title}
                        </div>
                        <div className="from">{a.sourceName}</div>
                      </button>
                      <button
                        className="cremove"
                        title={t('Remove from Added by me')}
                        onClick={() => void removeAddedTitle(a)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
              </div>
            </>
          ) : (
            <>
              {!topQ.trim() && (
                <Featured
                  recent={recentL}
                  follows={followsL}
                  sources={sources}
                  onOpen={onOpen}
                  onRead={onRead}
                />
              )}
              {recentL.length > 0 && !topQ.trim() && (
                <section className="continue">
                  <div className="meta fithead">
                    <span>{t('Continue reading')}</span>
                    {(recentAll || recentL.length > recentCols) && (
                      <button className="mini fitmore" onClick={() => setRecentAll(!recentAll)}>
                        {recentAll
                          ? t('Show fewer')
                          : t('Show all {n}', { n: num(recentL.length) })}
                      </button>
                    )}
                  </div>
                  <div ref={recentRef} className={recentAll ? 'fitgrid' : 'fitrow'}>
                    {recentL.map((r) => (
                      <div key={r.seriesUrl} className="cwrap">
                        <button className="card small" onClick={() => openRecent(r)}>
                          <div className="cover">
                            {r.cover && (
                              <img
                                loading="lazy"
                                decoding="async"
                                src={coverSrc(r.cover, r.coverReferer)}
                              />
                            )}
                            {r.pos > 0.02 && !r.read.includes(r.chapterUrl) && (
                              <div className="cprog">
                                <span style={{ width: `${Math.round(r.pos * 100)}%` }} />
                              </div>
                            )}
                          </div>
                          <div className="name" title={r.title}>
                            {r.title}
                          </div>
                          <div className="from">
                            {r.chapterTitle}
                            {r.pos > 0.02 && !r.read.includes(r.chapterUrl)
                              ? ` · ${Math.round(r.pos * 100)}%`
                              : ''}
                          </div>
                        </button>
                        <button
                          className="cremove"
                          title={t('Remove from Continue reading')}
                          onClick={() => {
                            setRecent((list) => list.filter((x) => x.seriesUrl !== r.seriesUrl))
                            window.api.progressHide(r.seriesUrl)
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {withNew.length > 0 && !topQ.trim() && (
                <section className="newslim">
                  <div className="newslimhead">
                    {t('New chapters')} <small>{num(withNew.length)}</small>
                  </div>
                  <div className="newchips">
                    {withNew.map((f) => (
                      <div key={f.seriesUrl} className="newchip">
                        <button
                          className="nchip"
                          onClick={() => openFollow(f)}
                          title={`${f.title}${f.unreadChapters[0] ? ' · ' + f.unreadChapters[0].title : ''}`}
                        >
                          <span className="nthumb">
                            {f.cover && (
                              <img loading="lazy" src={coverSrc(f.cover, f.coverReferer)} />
                            )}
                          </span>
                          <span className="nname">{f.title}</span>
                          <span className="nplus">+{f.unread}</span>
                        </button>
                        <button
                          className="x"
                          title={t('Dismiss')}
                          onClick={() =>
                            window.api
                              .followDismiss(f.seriesUrl)
                              .then(() => window.api.followList().then(setFollows))
                          }
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {!topQ.trim() && !q.trim() && <BecauseYouRead onOpen={onOpen} />}
              {!topQ.trim() && !q.trim() && <MalTopRow onOpen={onOpen} />}
              <div className="sechead gridtop" ref={gridTop}>
                <div>
                  <div className="eyebrow">
                    {pages > 1
                      ? t('{n} titles · page {p} of {pages}', {
                          n: num(total),
                          p: num(page + 1),
                          pages: num(pages)
                        })
                      : t('{n} titles', { n: num(total) })}
                  </div>
                  <h2>{q.trim() ? t('Results for “{q}”', { q: q.trim() }) : t('All titles')}</h2>
                  <div className="gridfind">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="11" cy="11" r="7" />
                      <path d="m20 20-3.5-3.5" />
                    </svg>
                    <input
                      value={topQ.trim() ? topQ : findText}
                      disabled={!!topQ.trim()}
                      onChange={(e) => setFindText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setFindText('')
                      }}
                      placeholder={`${lang === 'ar' ? t('Search Arabic sites') : lang === 'en' ? t('Search English sites') : t('Search these titles')}${kind ? ' · ' + t(kind) : ''}${genre ? ' · ' + t(genre) : ''}…`}
                      aria-label={t('Search in these titles')}
                      spellCheck={false}
                    />
                    {findText && !topQ.trim() && (
                      <button
                        className="mini"
                        onClick={() => setFindText('')}
                        aria-label={t('Clear the search')}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
                <div className="secact">
                  {/* which sites' language to browse (only when you have both English and Arabic sites) */}
                  {sources.some((x) => x.lang === 'ar') && sources.some((x) => x.lang !== 'ar') && (
                    <div
                      className="langtabs"
                      role="tablist"
                      aria-label={t('Language of the sites')}
                    >
                      {(
                        [
                          ['', 'All sites', sources.length],
                          ['en', 'English', sources.filter((x) => x.lang === 'en').length],
                          ['ar', 'العربية', sources.filter((x) => x.lang === 'ar').length]
                        ] as const
                      ).map(([v, label, n]) => (
                        <button
                          key={v || 'all'}
                          role="tab"
                          aria-selected={lang === v}
                          className={lang === v ? 'on' : ''}
                          onClick={() => setLang(v)}
                        >
                          <span lang={v === 'ar' ? 'ar' : undefined}>{t(label)}</span>
                          <span className="n">{num(n)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="kindtabs">
                    {(['', 'manga', 'manhwa', 'manhua'] as const).map((k) => (
                      <button
                        key={k || 'all'}
                        className={kind === k ? 'on' : ''}
                        onClick={() => setKind(k)}
                        title={
                          k
                            ? t(
                                'Titles whose page says they are {kind} (more appear as series are opened)',
                                { kind: t(k) }
                              )
                            : t('Every title')
                        }
                      >
                        {t(k ? k.charAt(0).toUpperCase() + k.slice(1) : 'All')}
                        {k && counts ? <span>{num(counts[k])}</span> : null}
                      </button>
                    ))}
                  </div>
                  <div className="picker">
                    <button
                      className="pickbtn"
                      onClick={() => setPickerOpen((o) => !o)}
                      title={t('Choose which sites to search')}
                    >
                      {pickedIds.length === 0 || pickedIds.length === sources.length
                        ? t('All sites ({n})', { n: num(sources.length) })
                        : t('{n} of {total} sites', {
                            n: num(pickedIds.length),
                            total: num(sources.length)
                          })}{' '}
                      ▾
                    </button>
                    {pickerOpen && (
                      <>
                        <div className="pickshade" onClick={() => setPickerOpen(false)} />
                        <div className="pickmenu">
                          <div className="pickhead">
                            <button className="mini" onClick={() => choose(null)}>
                              {t('all')}
                            </button>
                            <span>{t('tick the sites to search')}</span>
                          </div>
                          {sources.map((s) => {
                            const on = pickedIds.length === 0 || pickedIds.includes(s.id)
                            return (
                              <div key={s.id} className="pickrow">
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    onChange={() => {
                                      // from "all" the first click unticks that one site; always keep at least one ticked
                                      const current =
                                        pickedIds.length === 0
                                          ? sources.map((x) => x.id)
                                          : pickedIds
                                      const next = on
                                        ? current.filter((id) => id !== s.id)
                                        : [...current, s.id]
                                      if (next.length === 0) return
                                      choose(next.length === sources.length ? null : next)
                                    }}
                                  />{' '}
                                  {s.name} <em>{num(s.count)}</em>
                                  {(s.lang === 'ar' || s.lang === 'en') && (
                                    <em className={`langtag ${s.lang}`}>{s.lang === 'ar' ? 'عربي' : 'English'}</em>
                                  )}
                                </label>
                                <button
                                  className="mini"
                                  title={t('Search only this site')}
                                  onClick={() => {
                                    choose([s.id])
                                    setPickerOpen(false)
                                  }}
                                >
                                  {t('only')}
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      </>
                    )}
                  </div>
                  <select
                    className="genresel"
                    value={genre}
                    onChange={(e) => setGenre(e.target.value)}
                    title={t('Genres come from the series pages the app has read so far')}
                  >
                    <option value="">{t('All genres')}</option>
                    <option value="__none__">
                      {t('No genres yet ({n}): open them to load', { n: num(noGenre) })}
                    </option>
                    {genre &&
                      genre !== '__none__' &&
                      !genreList.some((x) => x.name.toLowerCase() === genre.toLowerCase()) && (
                        <option value={genre}>{t(genre)}</option>
                      )}
                    {genreList.map((x) => (
                      <option key={x.name} value={x.name}>
                        {t(x.name)} ({num(x.count)})
                      </option>
                    ))}
                  </select>
                  {/* "Most chapters" then "On most sites"…: each choice offers another for the titles that are equal */}
                  {sortPlaces.map((v, i) => (
                    <select
                      key={i}
                      value={v}
                      aria-label={i === 0 ? t('Sort by') : t('Then by')}
                      onChange={(e) => setSort(chooseSort(sort, i, e.target.value))}
                    >
                      {i > 0 && <option value="">{v ? t('Nothing else') : t('then by…')}</option>}
                      {sortOptions
                        .filter(
                          (x) => i === 0 || (x !== 'site' && !sortParts.slice(0, i).includes(x))
                        )
                        .map((x) => (
                          <option key={x} value={x}>
                            {sortNames[x]}
                          </option>
                        ))}
                    </select>
                  ))}
                </div>
              </div>
              {sortParts.includes('chapters') && (
                <div className="nogenre-note">
                  {t(
                    'Numbers with ≈ are the newest chapter on the sites’ lists. Titles whose number isn’t known yet come last; opening one counts its chapters.'
                  )}
                </div>
              )}
              {genre === '__none__' && (
                <div className="nogenre-note">
                  {t(
                    "These titles' genres aren't known yet. Open one and its genres load straight away; the background scan fills in the rest site by site."
                  )}
                </div>
              )}
              {unreachable && (
                <div className="hint">
                  {t(
                    "Can't load the titles. Check your internet. Chapters you saved are in Downloads."
                  )}{' '}
                  <button className="mini" onClick={() => void runSearch()}>
                    {t('Try again')}
                  </button>
                </div>
              )}
              {pager()}
              <div className="grid">
                {hits.map((h) => (
                  <button
                    key={h.key}
                    className="card"
                    onClick={() => onOpen(h)}
                    onMouseEnter={() => hoverPrefetch(h)}
                    onMouseLeave={() => window.clearTimeout(hoverTimer.current)}
                  >
                    <div className="cover" data-letter={h.title.trim().slice(0, 1).toUpperCase()}>
                      {h.cover ? (
                        <img
                          loading="lazy"
                          decoding="async"
                          src={coverSrc(h.cover, h.coverReferer)}
                          onError={(e) => fallbackCover(e, h.coverFallback, h.coverReferer)}
                        />
                      ) : (
                        <div className="ph">{h.title.trim().slice(0, 1).toUpperCase()}</div>
                      )}
                    </div>
                    <div className="name" title={h.title}>
                      {h.title}
                    </div>
                    <div className="from" title={h.entries.map((e) => e.sourceName).join(' · ')}>
                      {h.chapters ? (
                        <>
                          <b>
                            {t(h.chapters < 0 ? '≈ {n} ch.' : '{n} ch.', {
                              n: num(Math.abs(h.chapters))
                            })}
                          </b>
                          {' · '}
                        </>
                      ) : null}
                      <bdi>{shortSites(h.entries.map((e) => e.sourceName))}</bdi>
                    </div>
                  </button>
                ))}
              </div>
              {pager()}
              {page < pages - 1 && (
                <div className="nextbar">
                  <button className="nextpage" onClick={() => goPage(page + 1)}>
                    {t('Next page ›')}
                  </button>
                  {autoNext && (
                    <div className="hint2">
                      {t('or keep scrolling down')}
                      <span className="pullbar">
                        <span style={{ width: `${pull * 100}%` }} />
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
