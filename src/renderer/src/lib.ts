import { currentLang, ago, num, t } from './i18n'

/** Set by the web version (src/web/main.ts); the Windows app leaves it unset. */
const webImage = (globalThis as { yomiWebImage?: (img: string, referer: string) => string }).yomiWebImage

/** True in the web version (the browser): Windows-only features are hidden (see also [data-desktop] in main.css). */
export const IS_WEB = (globalThis as { api?: { isWeb?: boolean } }).api?.isWeb === true
/** True in the iPhone app (the web version's screens, which also add sites and read them itself). */
export const IS_PHONE = (globalThis as { api?: { isPhone?: boolean } }).api?.isPhone === true

/** Chapters saved in the browser (src/web/downloads.ts); the Windows app leaves it unset. */
const webSaved = (
  globalThis as {
    yomiSaved?: {
      any(): boolean
      cover(seriesUrl: string): Promise<string>
      /** Where a saved page is shown from (the iPhone app keeps them as files). */
      page?(dir: string, file: string): string
    }
  }
).yomiSaved
/** On the web: opened without the internet, with chapters to read. */
export const STARTS_OFFLINE = IS_WEB && navigator.onLine === false && webSaved?.any() === true
/** On the web: where a saved series' own copy of its cover is. */
export const savedCover = async (seriesUrl: string): Promise<string | null> =>
  webSaved ? webSaved.cover(seriesUrl) : null

/** Wraps a remote image URL so the main process fetches it with the right Referer. */
export function proxied(img: string, referer: string): string {
  // on the web there is no mr-img: pictures load straight from the site (see src/web/api.ts webImage)
  if (webImage) return webImage(img, referer)
  return `mr-img://img/?u=${encodeURIComponent(img)}&r=${encodeURIComponent(referer)}`
}

/**
 * A cover picture: the app keeps a small copy (big covers are shrunk once, when first saved), which is all a card needs
 * and takes far less memory than the original.
 */
export function coverSrc(img: string, referer: string): string {
  if (webImage) return webImage(img, referer)
  return proxied(img, referer) + '&c=1'
}

/** "5 min ago" in the window's language ("never" for no time at all). */
export function timeAgo(ms: number): string {
  return ms ? ago(ms) : t('never')
}

/** Same identity the main process uses to tell chapters apart (title, since links can change provider). */
export const chapterKey = (title: string): string => title.toLowerCase().replace(/\s+/g, ' ').trim()

/** URL of a saved page (served from disk by the main process; on the web by the service worker). */
export function localPage(item: { dir: string }, file: string): string {
  if (webSaved?.page) return webSaved.page(item.dir, file)
  if (IS_WEB) return `/saved/${item.dir}/${file}`
  return `mr-img://local/?f=${encodeURIComponent(item.dir + '/' + file)}`
}

/** Local pages are used as-is; remote ones go through the Referer-adding proxy. */
export function pageSrc(page: string, referer: string): string {
  return page.startsWith('mr-img://local/') ||
    page.startsWith('/saved/') ||
    page.startsWith('yomi-img://saved/') ||
    page.startsWith('/dev-saved/')
    ? page
    : proxied(page, referer)
}

/** If the full-size cover fails to load, swap in the small thumbnail we scanned (once). */
export function fallbackCover(
  e: { currentTarget: HTMLImageElement },
  fallback: string | undefined,
  referer: string
): void {
  const img = e.currentTarget
  if (!fallback || img.dataset.fb) {
    // nothing more to try: hide the broken picture, the cover box shows the title's first letter (see .nocover)
    img.style.visibility = 'hidden'
    img.parentElement?.classList.add('nocover')
    return
  }
  img.dataset.fb = '1'
  img.src = coverSrc(fallback, referer)
}

export interface OpenSeries {
  title: string
  cover: string
  coverFallback?: string
  coverReferer: string
  /** What the series page says it is, when it says it (manga / manhwa / manhua). */
  type?: 'manga' | 'manhwa' | 'manhua'
  entries: { sourceId: string; sourceName: string; url: string }[]
}

export interface OpenChapter {
  url: string
  title: string
  /** `fill`: a chapter read from another of your sites (it fills a hole in this site's list). */
  chapters: { title: string; url: string; alts?: string[]; fill?: string; fillName?: string }[]
  referer: string
  /** The series page this chapter belongs to (the key progress is saved under). */
  seriesUrl: string
  sourceId: string
}

/** The chapter number in a chapter's name ("Chapter 12.5", "Ch. 7", "Episode 3", "الفصل 40"), or null if it has none. */
export function chapterNumber(title: string): number | null {
  const s = title.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
  const m =
    s.match(/(?:chapter|chap|ch|episode|ep|الفصل|فصل|الحلقة)\s*\.?\s*#?\s*(\d+(?:\.\d+)?)/i) ??
    s.match(/(\d+(?:\.\d+)?)(?!.*\d)/)
  return m ? Number(m[1]) : null
}

type ChapterRef = { title: string; url: string; alts?: string[] }

/**
 * Where to carry on reading a series (chapters are listed newest first): the chapter you were in, or the next one if you
 * finished it, or the first chapter if you never read it.
 */
export function continueChapter(
  chapters: ChapterRef[],
  rec: { chapterUrl: string; read: string[] } | null
): ChapterRef | undefined {
  if (chapters.length === 0) return undefined
  if (!rec) return chapters[chapters.length - 1]
  const i = chapters.findIndex((c) => c.url === rec.chapterUrl || c.alts?.includes(rec.chapterUrl))
  if (i < 0) return chapters[chapters.length - 1]
  const done = rec.read.includes(chapters[i].url) || rec.read.includes(rec.chapterUrl)
  return done && i > 0 ? chapters[i - 1] : chapters[i]
}

/**
 * Opens a series straight in the reader, at the chapter `pick` chooses from its chapter list (the saved list is used
 * when there is one, so this is quick). Null when the list can't be read or `pick` finds nothing.
 */
export async function readerFor(
  sourceId: string,
  seriesUrl: string,
  pick: (chapters: ChapterRef[]) => ChapterRef | undefined
): Promise<OpenChapter | null> {
  const res = await window.api.getSeries(sourceId, seriesUrl)
  if (!res.ok) return null
  const c = pick(res.data.chapters)
  if (!c) return null
  return {
    url: c.url,
    title: c.title,
    chapters: res.data.chapters,
    referer: new URL(seriesUrl).origin + '/',
    seriesUrl,
    sourceId
  }
}

/** A title's sites in a card: the first few, then "+ N more" (the whole list is in the tooltip). */
export function shortSites(names: string[], max = 4): string {
  if (names.length <= max + 1) return names.join(' · ')
  return t('{sites} + {n} more', { sites: names.slice(0, max).join(' · '), n: num(names.length - max) })
}

/** The language to read in: the one chosen on Discover, else the app's own. */
export const readingLang = (): string => {
  try {
    const v = localStorage.getItem('browse.lang')
    if (v === 'ar' || v === 'en') return v
  } catch {
    /* not saved */
  }
  return currentLang()
}
