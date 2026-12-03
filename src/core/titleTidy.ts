/*
 * Telling a site's real series from the other links that look like them, and tidying the names lists give (the same
 * rules as the Windows app's catalog, src/main/catalog.ts, for the iPhone app's own title lists).
 */

/** Pages of a site's own menu (Browse, Top rated, list mode…) that look like series addresses on some sites. */
const NAV_SLUGS = new Set([
  'browse',
  'top-rated',
  'most-popular',
  'most-favorited',
  'most-viewed',
  'trending',
  'latest',
  'latest-updates',
  'popular',
  'new',
  'new-releases',
  'recent',
  'hot',
  'random',
  'genres',
  'genre',
  'search',
  'az-list',
  'a-z',
  'all',
  'list',
  'list-mode',
  'completed',
  'ongoing',
  'bookmarks',
  'bookmark',
  'history',
  'login',
  'register',
  'contact',
  'about',
  'faq',
  'terms',
  'privacy',
  'dmca',
  'profile',
  'rss',
  'sitemap',
  'advanced-search',
  'manga-list',
  'series',
  'comics',
  'directory',
  'ar',
  'en'
])

export function isNavUrl(url: string): boolean {
  try {
    const segs = new URL(url).pathname.split('/').filter(Boolean)
    return segs.length > 0 && NAV_SLUGS.has(segs[segs.length - 1].toLowerCase())
  } catch {
    return false
  }
}

/** "Kingdom Kingdom" is "Kingdom"; "Magic Emperor cover" is "Magic Emperor" (unless the address ends with -cover). */
export function tidyTitle(t: string, url = ''): string {
  const m = t.trim().match(/^(.{2,}?)\s+\1$/)
  let out = m ? m[1] : t.trim()
  if (/\s+cover$/i.test(out) && !/[-_]cover\/?$/i.test(url.split(/[?#]/)[0]))
    out = out.replace(/\s+cover$/i, '')
  return out.replace(/\s+/g, ' ')
}
