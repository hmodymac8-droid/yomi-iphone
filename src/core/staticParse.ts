/* eslint-disable @typescript-eslint/no-explicit-any */
import * as cheerio from 'cheerio'
import { createDecipheriv, createHash } from 'crypto'
import { chapterLabel } from './chapterCounts'

// Parsers that work on raw HTML (no browser). They mirror what the in-page scripts do in catalog.ts / grabber.ts.

/**
 * Madara's "chapter images protection" plugin (Gourmet Scans): the page list is in chapter_data, encrypted with
 * CryptoJS AES using the page's wpmangaprotectornonce as the passphrase, and the page's script decrypts it. Same here
 * (OpenSSL key derivation: MD5 over passphrase + salt). Returns [] when the page has no such list.
 */
export function protectedChapterImages(html: string): string[] {
  try {
    const pass = /wpmangaprotectornonce\s*=\s*['"]([^'"]+)['"]/.exec(html)?.[1]
    const raw = /chapter_data\s*=\s*'([^']+)'/.exec(html)?.[1]
    if (!pass || !raw) return []
    const d = JSON.parse(raw.split('\\/').join('/')) as { ct: string; s: string }
    const salt = Buffer.from(d.s, 'hex')
    let prev = Buffer.alloc(0)
    let kd = Buffer.alloc(0)
    while (kd.length < 48) {
      prev = createHash('md5').update(Buffer.concat([prev, Buffer.from(pass), salt])).digest()
      kd = Buffer.concat([kd, prev])
    }
    const dec = createDecipheriv('aes-256-cbc', kd.subarray(0, 32), kd.subarray(32, 48))
    let list: unknown = JSON.parse(
      Buffer.concat([dec.update(Buffer.from(d.ct, 'base64')), dec.final()]).toString('utf8')
    )
    if (typeof list === 'string') list = JSON.parse(list) // (it is a JSON string holding the JSON list)
    return Array.isArray(list) ? list.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u)) : []
  } catch {
    return []
  }
}

/** Base64 to text, in the app (Node) and in a browser alike; '' when it isn't base64. */
function base64Text(b64: string): string {
  try {
    if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf8')
    return new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s+/g, '')), (c) => c.charCodeAt(0)))
  } catch {
    return ''
  }
}

const IMG_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-cfsrc', 'src']

function abs(href: string | undefined, base: string): string {
  if (!href) return ''
  try {
    return new URL(href.trim(), base).href
  } catch {
    return ''
  }
}

function imgUrl($img: cheerio.Cheerio<any>, base: string): string {
  for (const a of IMG_ATTRS) {
    const v = $img.attr(a)
    if (v && !v.startsWith('data:') && v.trim()) {
      const u = abs(v, base)
      if (u) return u
    }
  }
  return ''
}

/** Visible text of a node with a space between elements (so "C. 1" and "1d ago" don't glue together). */
function textOf(node: any): string {
  const parts: string[] = []
  const walk = (n: any): void => {
    if (!n || n.type === 'script' || n.type === 'style') return
    if (n.type === 'text') parts.push(n.data)
    else if (n.children) n.children.forEach(walk)
    if (n.type === 'tag') parts.push(' ')
  }
  walk(node)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/**
 * The chapter number a link's text names, when it differs from the one in its address: GodaComic's
 * …/manga/<series>/19055_99 reads "Chapter 99" (19055 is the series' id). Null when they agree or the text has none.
 */
export function textNumber(text: string, fromUrl: string): string | null {
  const m = /(?:chapter|chap|ch|episode|ep|ال?فصل|الحلقة|حلقة)\.?\s*(\d+(?:\.\d+)?)/i.exec(text)
  if (!m) return null
  const n = m[1].replace(/^0+(?=\d)/, '')
  const u = fromUrl.replace(/[_-]/g, '.').replace(/^0+(?=\d)/, '')
  // (…/59 with "Chapter 5916 months ago": the age glued onto the number, not chapter 5916)
  return n === u || n.startsWith(u) ? null : n
}

/**
 * A chapter link that labels its parts (Stellar Saber: number, title, team and date, each in its own
 * "chapter-item__…" element) is named by its title part, not by all of its text run together. When that part has no
 * number in it, the number part goes in front. Null when the link has no such part.
 */
const NAME_CLASS = /(?:^|\s)[\w-]*(?:title|name)(?:\s|$)/i
const NOT_CHAPTER_NAME = /series|manga|comic|post|entry|team|group|author|scanlat/i
const NUMBER_CLASS = /(?:^|\s)[\w-]*num(?:ber)?(?:\s|$)/i
function namedTitle($: cheerio.CheerioAPI, a: any): string | null {
  const parts = $(a).find('[class]').toArray()
  const cls = (e: any): string => $(e).attr('class') ?? ''
  const nameEl = parts.find((e) => NAME_CLASS.test(cls(e)) && !NOT_CHAPTER_NAME.test(cls(e)))
  if (!nameEl) return null
  let name = textOf(nameEl)
  if (!name) return null
  if (!/\d/.test(name)) {
    const num = parts.find((e) => NUMBER_CLASS.test(cls(e)))
    const n = num ? textOf(num) : ''
    if (!/\d/.test(n)) return null
    name = n + ' - ' + name
  }
  return name.slice(0, 80)
}

/**
 * Cover URLs on list pages are usually tiny thumbnails. Where the site's naming scheme is known, point at the
 * full-size original instead (the caller keeps the thumbnail as a fallback in case the guess is wrong).
 */
export function upgradeCover(url: string): string {
  if (!url) return url
  // MangaFreak: /mini_images/<name>/<w>x<h>  ->  /manga_images/<name>.jpg
  const mf = url.match(/^(https?:\/\/[^/]*mangafreak[^/]*)\/mini_images\/([^/]+)\/\d+x\d+\/?$/i)
  if (mf) return `${mf[1]}/manga_images/${mf[2]}.jpg`
  // WordPress thumbnails: name-175x238.jpg  ->  name.jpg
  const wp = url.match(/^(.*?)-\d{2,4}x\d{2,4}(\.(?:jpe?g|png|webp))(\?.*)?$/i)
  if (wp && /\/wp-content\/uploads\//i.test(url)) return wp[1] + wp[2]
  return url
}

export function parseSeriesList(
  html: string,
  pageUrl: string,
  seriesRe: string
): { url: string; title: string; cover: string; chapters?: number }[] {
  const $ = cheerio.load(html)
  const re = new RegExp(seriesRe)
  const hrefOf = (a: any): string => abs($(a).attr('href'), pageUrl).split('#')[0]
  const map = new Map<string, { url: string; title: string; cover: string; p: number }>()
  $('a[href]').each((_, a) => {
    const href = hrefOf(a)
    if (!href || !re.test(href)) return
    let img = $(a).find('img').first()
    if (img.length === 0) {
      // the cover may sit next to the title link: use the surrounding card if it holds just this series
      const card = $(a).closest('li, article, div')
      if (card.length) {
        const urls = new Set<string>()
        card.find('a[href]').each((_, x) => {
          const h = hrefOf(x)
          if (re.test(h)) urls.add(h)
        })
        if (urls.size === 1) img = card.find('img').first()
      }
    }
    const cur = map.get(href) ?? { url: href, title: '', cover: '', p: 9 }
    const cands: [number, string | undefined][] = [
      [1, $(a).attr('title')],
      [2, img.attr('alt')],
      [3, textOf(a)]
    ]
    for (const [p, t] of cands) {
      const text = (t ?? '').trim().replace(/\s+/g, ' ')
      if (text && text.length < 150 && p < cur.p) {
        cur.title = text
        cur.p = p
      }
    }
    if (!cur.cover && img.length) cur.cover = imgUrl(img, pageUrl)
    map.set(href, cur)
  })
  const counts = chapterNumbers($, pageUrl, re)
  return [...map.values()].map(({ url, title, cover }) => {
    const chapters = counts.get(url)
    return { url, title, cover, ...(chapters ? { chapters } : {}) }
  })
}

/** The newest chapter's number next to each title of a list page (see chapterNumbers). */
export function listChapterNumbers(
  html: string,
  pageUrl: string,
  seriesRe: string
): Map<string, number> {
  return html ? chapterNumbers(cheerio.load(html), pageUrl, new RegExp(seriesRe)) : new Map()
}

/**
 * Many list pages show a title's newest chapters in its card ("Chapter 120"). A card is the largest box that links to
 * only one title, so a sidebar's chapters, or the next title's, never count. Only short texts that start like a
 * chapter's name are read, one piece of text at a time: "Chapter 12" followed by "8 hours ago" is not chapter 128.
 */
function chapterNumbers(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  re: RegExp
): Map<string, number> {
  const out = new Map<string, number>()
  // which title each box on the page belongs to (null = more than one)
  const owner = new Map<any, string | null>()
  const titles = new Set<string>()
  $('a[href]').each((_, a) => {
    const href = abs($(a).attr('href'), pageUrl).split('#')[0]
    if (!href || !re.test(href)) return
    titles.add(href)
    for (let el: any = a; el; el = el.parent) {
      const was = owner.get(el)
      if (was === href || was === null) {
        if (was === null) break
        continue
      }
      owner.set(el, was === undefined ? href : null)
    }
  })
  if (titles.size < 3) return out // not a list: one title's own page
  const read = (el: any): void => {
    let text = ''
    const check = (): void => {
      const n = chapterLabel(text)
      text = ''
      if (n === null) return
      let up: any = el
      while (up && !owner.has(up)) up = up.parent
      const url = up ? owner.get(up) : null
      if (url) out.set(url, Math.max(out.get(url) ?? 0, n))
    }
    for (const node of el.children ?? []) {
      // (React splits one text with empty comments: "Chapter <!-- -->12")
      if (node.type === 'text') text += node.data ?? ''
      else if (node.type === 'tag') {
        check()
        read(node)
      }
    }
    check()
  }
  read($.root()[0])
  return out
}

/** Just the title and cover of a series page (used to fill in series that a sitemap listed by URL only). */
export function parseSeriesMeta(html: string, pageUrl: string): { title: string; cover: string } {
  const $ = cheerio.load(html)
  const meta = (p: string): string => $(`meta[property="${p}"]`).attr('content') ?? ''
  // The page's own heading is the cleanest title; og:title / <title> usually carry a "- Read ... | Site" tail.
  const clean = (t: string): string =>
    t.replace(/\s+[-–|]\s+(read|watch|online|free|manga|manhwa|manhua|webtoon).*$/i, '').replace(/\s*\|\s*[^|]+$/, '').trim()
  const h1 = $('h1').first().text().trim().replace(/\s+/g, ' ')
  const title = h1 && h1.length < 150 ? h1 : clean(meta('og:title') || $('title').first().text())
  let cover = abs(meta('og:image'), pageUrl)
  if (!cover) {
    // no preview picture: the cover on the page itself (the usual theme boxes, or the picture named like the series)
    const same = (a: string): boolean => a.trim().toLowerCase() === title.toLowerCase()
    const img = $('.summary_image img, .thumbook .thumb img, .seriestuheader img, img[itemprop="image"]')
      .add($('img').filter((_, el) => title !== '' && same($(el).attr('alt') ?? '')))
      .first()
    if (img.length) cover = imgUrl(img, pageUrl)
  }
  return { title, cover }
}

export function parseSeries(
  html: string,
  pageUrl: string,
  chapterRe: string
): {
  title: string
  cover: string
  description: string
  chapters: { title: string; url: string }[]
  /** True when the chapter list is split over pager pages / "show more" buttons (needs the browser). */
  paged: boolean
} {
  const $ = cheerio.load(html)
  const re = new RegExp(chapterRe, 'i')
  const seen = new Set<string>()
  const chapters: { title: string; url: string }[] = []
  // A chapter is a link whose address looks like one OR whose visible text does ("Chapter 12"): some sites use
  // opaque addresses (/chapters/01J76X…). "Start Reading" / "Latest" buttons are not chapters themselves.
  const byText = (t: string): boolean => /^(vol(ume)?\.?\s*\d+\s*[,:.-]?\s*)?(chapter|chap\.?|ch\.?|episode|ep\.?|ال?فصل|حلقة|الحلقة)\s*\d/i.test(t)
  // A link below this series' own address with "chapter 12" / "vol-2" in its path is one of its chapters.
  let basePath = ''
  let baseOrigin = ''
  try {
    const pu = new URL(pageUrl)
    basePath = pu.pathname.replace(/\/$/, '')
    baseOrigin = pu.origin
  } catch {
    /* no base */
  }
  const underBase = (h: string): boolean => {
    try {
      const u = new URL(h)
      return !!basePath && u.origin === baseOrigin && u.pathname.startsWith(basePath + '/') && /(chapter|chap|episode|ep|ch)[-_ ]?\d|vol[-_ ]?\d/i.test(u.pathname.slice(basePath.length))
    } catch {
      return false
    }
  }
  const junk = (t: string): boolean => /^(start|read|continue|first|last|latest|new)\b|^(اقرأ|إقرأ|قراءة|ابدأ|إبدأ|تابع|متابعة|الأول|الأخير|الأحدث|أحدث|آخر)(\s|$)/i.test(t) && !/\d/.test(t)
  // Sites that number chapters by address only: …/reader/<series-slug>/138 (no "chapter" word anywhere).
  const lastSeg = decodeURIComponent(basePath.split('/').pop() || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const slugNumRe = lastSeg ? new RegExp('/' + lastSeg + '/(\\d+(?:[._-]\\d+)?)/?$', 'i') : null
  const slugNum = (h: string): string | null => {
    if (!slugNumRe) return null
    try {
      const m = slugNumRe.exec(decodeURIComponent(new URL(h).pathname))
      // …/series/1/9257901643665640 (Flame Comics) is the chapter's id, not its number: the link's text names it
      return m && /^\d{1,5}(?:\D|$)/.test(m[1]) ? m[1] : null
    } catch {
      return null
    }
  }
  $('a[href]').each((_, a) => {
    const href = abs($(a).attr('href'), pageUrl).split('#')[0]
    if (!href || seen.has(href)) return
    let t = textOf(a).slice(0, 80)
    const sn = slugNum(href)
    // a link back to the series page itself (a "latest: Chapter 204" banner) is not a chapter
    try {
      if (new URL(href).pathname.replace(/\/$/, '') === basePath) return
    } catch {
      /* keep going */
    }
    // An entry of the site's own chapter list (Madara's li.wp-manga-chapter, MangaStream's #chapterlist / .eplister)
    // is a chapter whatever its address says: Manga Eclipse has …/12-slap/ next to …/chapter-14/.
    const listed = $(a).closest('li.wp-manga-chapter, #chapterlist li, .eplister li').length > 0
    if ((!listed && !re.test(href) && !byText(t) && !underBase(href) && sn === null) || junk(t)) return
    t = namedTitle($, a) ?? t
    if (sn !== null) t = 'Chapter ' + (textNumber(t, sn) ?? sn.replace(/[_-]/g, '.'))
    seen.add(href)
    chapters.push({ title: t, url: href })
  })
  // Some sites ship the chapter list as data inside the page (a JSON script tag, a hydration blob) and draw the links
  // later with JavaScript. Pick chapter addresses (…/<series-slug>/<number>) out of the raw text as well.
  if (slugNumRe) {
    const raw = html.replace(/\\\//g, '/').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    const found = raw.match(new RegExp('https?://[^"\'\\s<>\\\\,)]*/' + lastSeg + '/\\d+(?:[._-]\\d+)?/?(?=["\'\\s<>\\\\,)]|$)', 'gi')) ?? []
    for (const f of found) {
      const href = f.split('#')[0]
      const sn = slugNum(href)
      if (sn === null || seen.has(href)) continue
      seen.add(href)
      chapters.push({ title: 'Chapter ' + sn.replace(/[_-]/g, '.'), url: href })
    }
  }
  // Same for data that carries root-relative addresses ("url":"/series/chapter-68"): any address below this series'
  // own path that looks like a chapter counts, even when the page draws only some of them as links.
  if (basePath) {
    const raw = html.replace(/\\\//g, '/').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    const esc = basePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const found = raw.match(new RegExp('["\'(](?:https?://[^"\'\\s<>\\\\]*)?' + esc + '/[^"\'\\s<>\\\\?#,)]+(?=["\')])', 'gi')) ?? []
    for (const f of found) {
      const href = abs(f.slice(1), pageUrl).split('#')[0]
      if (!href || seen.has(href)) continue
      if (!re.test(href) && !underBase(href)) continue
      const sn = slugNum(href)
      const num = /(?:chapter|chap|ch|episode|ep)[-_ ]?(\d+(?:[._-]\d+)?)/i.exec(href)?.[1]
      seen.add(href)
      chapters.push({ title: sn ?? num ? 'Chapter ' + (sn ?? num)!.replace(/[_-]/g, '.') : decodeURIComponent(href.split('/').pop() ?? ''), url: href })
    }
  }
  const meta = (p: string): string => $(`meta[property="${p}"]`).attr('content') ?? ''
  const body = textOf($('body').get(0))
  const pagerNext = $('button, [role=button], a')
    .toArray()
    .some((el) => {
      const t = textOf(el)
      return t.length < 12 && /^(next\b|›$)/i.test(t)
    })
  const paged =
    /Showing\s+\d+\s*[–-]\s*\d+\s+of\s+\d+/i.test(body) ||
    /(show|view|load|see|expand)\s+(all|more)(\s+\d+)?\s+(chapters?|episodes?)/i.test(body) || // "Show all 35 chapters"
    pagerNext
  return {
    title: $('h1').first().text().trim().replace(/\s+/g, ' ') || meta('og:title') || $('title').text().trim(),
    cover: meta('og:image'),
    description: meta('og:description'),
    chapters,
    paged
  }
}

// Site furniture, not manga pages: logos, favicons, "apple-touch-icon", avatars, sprites... (the name may START with
// something else: apple-touch-icon-152x152.png, site-logo.png)
// Also: anything a WordPress plugin ships (Violet / ThunderScans show a coins popup: treasure-chest.png, coin.png), and
// WordPress's small resized copies such as …-32x32.png / -192x192.png, which are the site icon (Eva Scans).
// (an svg is a drawing for the site's buttons and icons, never a scanned page: KeyoApp sites draw theirs from iconify)
// (a chapter's own thumbnail sits in its page folder (Mangayi), and googleusercontent's /a/ pictures are the avatars of
// people commenting, signed in with Google (StoneScape))
const NOT_PAGE = /\.svg(?:[?#]|$)|^https?:\/\/api\.iconify\.design\/|\/thumb(?:nail)?\.(?:png|jpe?g|webp|gif|avif)(?:\?|$)|^https?:\/\/lh\d\.googleusercontent\.com\/a\/|\/[^/]*(?:^|[-_.])?(logo|favicon|icon|avatar|sprite|emoji|apple-touch|button)[^/]*\.(png|jpe?g|webp|gif|avif|ico|svg)(?:\?|$)|\/(banner|loading|placeholder)[^/]*\.(png|jpe?g|webp|gif|avif)|\/wp-content\/plugins\/|-(?:[1-9]\d|[12]\d\d|300)x(?:[1-9]\d|[12]\d\d|300)\.(png|jpe?g|webp|gif|avif)(?:\?|$)/i

/**
 * A chapter the site sells (its "lock chapters" plugin: "This chapter is locked. Please purchase it to read the full
 * content. Free in 2027-05-24"). Returns what to tell the reader, or '' when the chapter is open.
 */
export function lockedChapterNote($: cheerio.CheerioAPI): string {
  // KeyoApp sites: "This is an early access chapter. In order to read it, you first have to sign in and then purchase
  // the chapter using cards balance."
  if (
    $('img.myImage').length === 0 &&
    /This is an early access chapter\.[^<]{0,80}purchase/i.test($('body').text().replace(/\s+/g, ' '))
  )
    return 'This chapter is locked on the site: it is early access and has to be bought there.'
  const box = $('.lock-container, .lock-title, .lock-status').first()
  const text = (box.closest('.lock-container').text() || box.text()).replace(/\s+/g, ' ')
  if (!box.length || !/locked|purchase|unlock/i.test(text)) return ''
  const free = /free (?:in|on|from)\s*(\d{4}-\d{2}-\d{2})/i.exec(text)?.[1]
  return (
    'This chapter is locked on the site: it has to be bought there.' +
    (free ? ` The site says it becomes free on ${free}.` : '')
  )
}

/** Manga pages sit in one folder of one CDN host: take the biggest such group (covers/ads are scattered). */
export function pickPageGroup(urls: string[]): string[] {
  const seen = new Set<string>()
  const groups = new Map<string, string[]>()
  for (const u of urls) {
    if (seen.has(u) || NOT_PAGE.test(u)) continue
    seen.add(u)
    let key: string
    try {
      const p = new URL(u)
      key = p.hostname + p.pathname.replace(/[^/]*$/, '')
    } catch {
      continue
    }
    groups.set(key, [...(groups.get(key) ?? []), u])
  }
  let best: string[] = []
  for (const g of groups.values()) if (g.length > best.length) best = g
  return best
}

export function parseChapterImages(
  html: string,
  pageUrl: string
): {
  title: string
  pages: string[]
  locked?: string
  /** the site's own page list, read from the page's data: trust it over what a browser shows */
  exact?: boolean
} {
  const $ = cheerio.load(html)
  const locked = lockedChapterNote($)
  if (locked) return { title: $('title').first().text().trim(), pages: [], locked }
  // DataLife Engine readers (Batcave) list every page in the page's data and draw them one at a time.
  const data = objectAfter(html, /__DATA__\s*=\s*\{/)
  if (data && /"images"\s*:/.test(data)) {
    try {
      const d = JSON.parse(data) as { images?: unknown; pages?: unknown }
      let list = Array.isArray(d.images)
        ? d.images.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u))
        : []
      // the reader itself cuts the list to the chapter's page count (the rest is not a page)
      if (typeof d.pages === 'number' && d.pages > 0 && d.pages < list.length) list = list.slice(0, d.pages)
      if (list.length >= 2) return { title: $('title').first().text().trim(), pages: list }
    } catch {
      /* not JSON after all: read the page as usual */
    }
  }
  // MangaStream-theme readers (ts_reader.run({sources: [{images: […]}]})) fill the reader area from that list with
  // JavaScript, so the plain page shows only the list: read it. (KingOfShojo's one-picture chapter otherwise lost to
  // two "Related Series" covers.)
  const ts = objectAfter(html, /ts_reader\.run\(\s*\{/)
  if (ts) {
    try {
      const sources = (JSON.parse(ts) as { sources?: { images?: unknown }[] }).sources
      const images = Array.isArray(sources) ? sources.find((s) => Array.isArray(s?.images))?.images : null
      const list = Array.isArray(images)
        ? images.filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u))
        : []
      if (list.length >= 1) return { title: $('title').first().text().trim(), pages: list }
    } catch {
      /* not JSON after all: read the page as usual */
    }
  }
  // Some readers (Mangadar) put each page's address in data-mds, base64-encoded, and only show it as you scroll:
  // read them straight from there, in order.
  const encoded: string[] = []
  $('img[data-mds]').each((_, el) => {
    const u = base64Text(String($(el).attr('data-mds') ?? ''))
    if (/^https?:\/\//.test(u)) encoded.push(u)
  })
  if (encoded.length > 0) return { title: $('title').first().text().trim(), pages: encoded }
  // NovelDex-theme readers (Drake, Diva, Kayn, Valir, Elf Toon) are Next.js pages: the chapter's list is in the page's
  // data as "pages":[{"imageUrl":"/uploads/…?sig=…&exp=…"}], escaped once or twice over. The signature is part of
  // the address, so it must come through whole.
  const next = html.replace(/\\\\u0026|\\u0026/g, '&').replace(/\\"/g, '"')
  const nextPages = /"imageUrl"\s*:/.test(next) ? objectAfter(next, /"pages"\s*:\s*\[(?=\s*\{)/) : null
  if (nextPages) {
    try {
      const raw = JSON.parse(nextPages) as {
        imageUrl?: unknown
        kind?: unknown
        isEncrypted?: unknown
        tiles?: unknown
        fragments?: unknown
        isRedacted?: unknown
      }[]
      // every page held back (no address): a chapter the site sells (Diva Scans' newest)
      if (raw.length > 0 && raw.every((p) => p?.isRedacted === true))
        return {
          title: $('title').first().text().trim(),
          pages: [],
          locked: 'This chapter is locked on the site: it has to be bought there.'
        }
      // Pages the site sends scrambled (encrypted, cut into tiles or fragments) are put together by its own script:
      // leave those to the browser.
      const scrambled = raw.some(
        (p) =>
          p?.isEncrypted === true ||
          (Array.isArray(p?.tiles) && p.tiles.length > 0) ||
          (Array.isArray(p?.fragments) && p.fragments.length > 0)
      )
      const list = raw
        .filter((p) => typeof p?.imageUrl === 'string' && (p.kind === undefined || p.kind === 'CONTENT'))
        .map((p) => new URL(p.imageUrl as string, pageUrl).href)
        .filter((u) => !NOT_PAGE.test(u))
      if (!scrambled && list.length >= 1)
        return { title: $('title').first().text().trim(), pages: list, exact: true }
    } catch {
      /* not JSON after all: read the page as usual */
    }
  }
  // KeyoApp readers (Eris, GenzToon, Timeless Toons): every page is a placeholder whose file name is in `uid`, and the
  // page's script puts the CDN in front (realUrl = `https://cdn.meowing.org/uploads/${uid}`).
  const uids = $('img.myImage[uid]')
    .toArray()
    .map((el) => String($(el).attr('uid') ?? '').trim())
    .filter(Boolean)
  if (uids.length > 0) {
    const base =
      /realUrl\s*=\s*`([^`$]+)\$\{uid\}`/.exec(html)?.[1] ?? 'https://cdn.meowing.org/uploads/'
    return {
      title: $('title').first().text().trim(),
      pages: uids.map((u) => new URL(u, base).href),
      exact: true
    }
  }
  const decrypted = protectedChapterImages(html)
  if (decrypted.length > 0) return { title: $('title').first().text().trim(), pages: decrypted }
  const dom: string[] = []
  const rejected = new Set<string>() // small pictures: not pages here, and not in the script search below either
  $('img').each((_, el) => {
    const u = imgUrl($(el), pageUrl)
    if (!u) return
    const w = Number($(el).attr('width'))
    const h = Number($(el).attr('height'))
    // Comment stickers and emoji are drawn small by their style (Gourmet: 181 "wpdem-editor-sticker"s at 40px)
    const styled = /(?:^|;)\s*(?:max-)?width:\s*(\d+)px/i.exec($(el).attr('style') ?? '')
    if (
      (w && w < 200) ||
      (h && h < 200) ||
      (styled && Number(styled[1]) < 200) ||
      /\b(sticker|emoji|emoticon|avatar)\b/i.test($(el).attr('class') ?? '')
    ) {
      rejected.add(u)
      return
    }
    dom.push(u)
  })
  // The reader area of Madara / MangaStream sites holds exactly the chapter's pages, in order. Read it first: guessing by
  // folder fails on sites that keep every page in its own folder (Top Manhua: …/media/421256/…, …/media/421258/…),
  // where the sidebar's cover thumbnails then look like the biggest group.
  const reader: string[] = []
  $('.reading-content img, #readerarea img, img.wp-manga-chapter-img').each((_, el) => {
    const u = imgUrl($(el), pageUrl)
    if (u && !rejected.has(u) && !NOT_PAGE.test(u) && !reader.includes(u)) reader.push(u)
  })
  // (one picture in the reader area is a one-picture chapter: the "Related Series" covers below it are no pages)
  let pages = reader.length >= 1 ? reader : pickPageGroup(dom)
  if (pages.length < 3) {
    // Some sites ship the page list as JSON inside a script tag and only render the first <img>s.
    // (Only consulted when the <img> tags gave almost nothing: scripts also mention covers and thumbnails.)
    const text = html.replace(/\\\//g, '/')
    const found = text.match(/https?:\/\/[^"'\s<>)\\]+?\.(?:jpe?g|png|webp|avif|gif)(?:\?[^"'\s<>)\\]*)?/gi) ?? []
    const fromScripts = pickPageGroup(found.filter((u) => !rejected.has(u)))
    if (fromScripts.length > pages.length) pages = fromScripts
  }
  // Madara readers that fill their page boxes with JavaScript (Gourmet: 19 empty "chapter-img-N" boxes): more boxes
  // than pictures means the pictures aren't in this HTML. Give nothing, so the hidden browser reads the chapter.
  const boxes = $('.reading-content .page-break, [id^="chapter-img-"]').length
  if (boxes >= 3 && boxes > pages.length + 1) pages = []
  // Readers that fill in each page's picture only as you scroll to it (Mangatek, Mangasid) still number every page
  // in the HTML ("Page 20" / "صفحة 20"). More numbered pages than pictures means this list is only the start of the
  // chapter: give nothing, so a way that scrolls through the page (the hidden browser) is used instead.
  const numbered = $('img').filter((_, el) => /(?:page|صفحة)\s*\d+/i.test($(el).attr('alt') ?? '')).length
  if (numbered >= pages.length + 2) pages = []
  return { title: $('title').first().text().trim(), pages }
}

export type SeriesType = 'manga' | 'manhwa' | 'manhua'
export type SeriesStatus = 'ongoing' | 'completed' | 'hiatus' | 'cancelled'
export interface SeriesMeta {
  type?: SeriesType
  genres?: string[]
  status?: SeriesStatus
}

const TYPE_WORD: Record<string, SeriesType> = { manga: 'manga', manhwa: 'manhwa', manhua: 'manhua', webtoon: 'manhwa' }
const STATUS_WORD: Record<string, SeriesStatus> = {
  ongoing: 'ongoing', 'on going': 'ongoing', releasing: 'ongoing', publishing: 'ongoing',
  completed: 'completed', complete: 'completed', finished: 'completed', ended: 'completed',
  hiatus: 'hiatus', 'on hold': 'hiatus', cancelled: 'cancelled', canceled: 'cancelled', dropped: 'cancelled'
}

/**
 * What a series page says about itself: its type (manga / manhwa / manhua), genres and status. Only what the page
 * states is kept, never a guess. Genre menus in the site header list every genre, so header/nav/footer/sidebars
 * are ignored, and a "genre list" longer than 15 is treated as such a menu and dropped.
 */
export function parseMeta(html: string, pageUrl: string): SeriesMeta {
  if (!html) return {}
  const $ = cheerio.load(html)
  const clean = (t: string): string => t.replace(/\s+/g, ' ').replace(/[,;]+$/, '').trim()
  const ok = (t: string): boolean => t.length >= 2 && t.length <= 30 && !/^\d+$/.test(t) && !/^(genres?|tags?|all|more|\+\d+)$/i.test(t)
  let genres: string[] = []

  // 1. structured data
  $('script[type="application/ld+json"]').each((_, el) => {
    if (genres.length) return
    try {
      const walk = (v: any): void => {
        if (!v || typeof v !== 'object' || genres.length) return
        if (Array.isArray(v)) return v.forEach(walk)
        const g = v.genre
        if (g) genres = (Array.isArray(g) ? g : String(g).split(',')).map((x: unknown) => clean(String(x))).filter(ok)
        for (const k of Object.keys(v)) if (typeof v[k] === 'object') walk(v[k])
      }
      walk(JSON.parse($(el).contents().text()))
    } catch {
      /* not JSON */
    }
  })

  // the themes' own genre boxes, read before anything is cut away (some pages sit inside a box whose name says
  // "menu" or "sidebar"), plus MangaDemon's plain list and MangaGeko's categories
  if (!genres.length)
    genres = $('.genres-content a, .genres-list li, .categories a[href*="genre_included="]')
      .toArray()
      .map((el) => clean($(el).text()))
      .filter(ok)

  // 2. the page's own genre block, away from menus
  $('header, nav, footer, aside, [class*="menu"], [class*="dropdown"], [id*="menu"], [class*="sidebar"], [class*="footer"]').remove()
  if (!genres.length) {
    const known = $('.genres-content a, .mgen a, .wp-manga-tags-list a, .seriestugenre a, .genres a, .genre a, .tags a, [class*="genre"] a, a[rel="tag"]')
    genres = known.toArray().map((el) => clean($(el).text())).filter(ok)
  }
  // 3. any link to a genre page left in the content
  if (!genres.length) {
    genres = $('a[href]')
      .toArray()
      .filter((el) => /\/(genres?|tags?|categor(y|ies))\/|[?&]genres?=/i.test($(el).attr('href') ?? ''))
      .map((el) => clean($(el).text()))
      .filter(ok)
  }
  genres = [...new Map(genres.map((g) => [g.toLowerCase(), g])).values()]
  if (genres.length > 15) genres = [] // that was a menu of every genre, not this series' genres

  const text = clean($('body').text()).slice(0, 200000)
  let type: SeriesType | undefined
  const tm = /\b(?:type|format|comic type)\s*:?\s*(manga|manhwa|manhua|webtoon)\b/i.exec(text)
  if (tm) type = TYPE_WORD[tm[1].toLowerCase()]
  // many sites list the type among the genres
  const typed = genres.filter((g) => TYPE_WORD[g.toLowerCase()])
  if (!type && typed.length === 1) type = TYPE_WORD[typed[0].toLowerCase()]
  genres = genres.filter((g) => !TYPE_WORD[g.toLowerCase()])
  genres = canonGenres(genres)
  // a site whose own name says what it hosts (manhwatop, manhuatop)
  if (!type) {
    try {
      const host = new URL(pageUrl).hostname
      if (/manhwa/i.test(host)) type = 'manhwa'
      else if (/manhua/i.test(host)) type = 'manhua'
    } catch {
      /* no host */
    }
  }
  let status: SeriesStatus | undefined
  const sm = /\bstatus\s*:?\s*(on going|ongoing|releasing|publishing|completed|complete|finished|ended|hiatus|on hold|cancell?ed|dropped)\b/i.exec(text)
  if (sm) status = STATUS_WORD[sm[1].toLowerCase()]
  return {
    ...(type ? { type } : {}),
    ...(genres.length ? { genres: genres.slice(0, 12) } : {}),
    ...(status ? { status } : {})
  }
}

// ---- genre names: one standard name per genre, whatever the site calls it (and in whatever language) ----

/** Lower-case, no punctuation, Arabic letter variants folded (أ إ آ → ا, ة → ه, ى → ي), leading "ال" dropped. */
function genreKey(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[ً-ٰٟ]/g, '') // Arabic marks (hamza, harakat) split off by NFKD
    .replace(/[’'`´]/g, '')
    .replace(/[-_/.&+]/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
    .join(' ')
}

const CANON: Record<string, string[]> = {
  Action: ['action', 'اكشن', 'حركه'],
  Adventure: ['adventure', 'adventures', 'مغامرات', 'مغامره'],
  Comedy: ['comedy', 'comedic', 'humor', 'humour', 'كوميدي', 'كوميديا'],
  Drama: ['drama', 'دراما'],
  Fantasy: ['fantasy', 'خيال', 'فانتازيا', 'فنتازيا', 'فانتازي'],
  Horror: ['horror', 'رعب'],
  Mystery: ['mystery', 'mysteries', 'غموض'],
  Romance: ['romance', 'romantic', 'رومانسي', 'رومانسيه'],
  'Sci-Fi': ['sci fi', 'scifi', 'science fiction', 'خيال علمي'],
  'Slice of Life': ['slice of life', 'sol', 'شريحه من الحياه', 'شريحة حياة', 'الحياة اليومية'],
  Sports: ['sports', 'sport', 'رياضه', 'رياضي'],
  Supernatural: ['supernatural', 'خارق للطبيعه', 'خوارق', 'فوق الطبيعة'],
  Thriller: ['thriller', 'suspense', 'اثاره', 'تشويق'],
  Psychological: ['psychological', 'نفسي'],
  Tragedy: ['tragedy', 'ماساه', 'ماساوي', 'تراجيدي'],
  Historical: ['historical', 'history', 'تاريخي'],
  'Martial Arts': ['martial arts', 'martial art', 'فنون قتال', 'فنون قتاليه'],
  'School Life': ['school life', 'school', 'مدرسي', 'حياه مدرسيه', 'مدرسه'],
  Shounen: ['shounen', 'shonen', 'شونين'],
  Shoujo: ['shoujo', 'shojo', 'شوجو'],
  Seinen: ['seinen', 'سينين'],
  Josei: ['josei', 'جوسي', 'جوسيه'],
  Isekai: ['isekai', 'ايسيكاي', 'ايسكاي', 'عالم اخر'],
  Harem: ['harem', 'حريم'],
  Ecchi: ['ecchi', 'ايتشي'],
  Mature: ['mature', 'ناضج', 'للكبار', 'راشد'],
  Adult: ['adult', '18+', 'r18', 'بالغ'],
  Smut: ['smut'],
  'Gender Bender': ['gender bender', 'genderswap', 'gender swap', 'تحول جنسي', 'جيندر بندر'],
  Mecha: ['mecha', 'mech', 'ميكا', 'روبوتات'],
  Military: ['military', 'war', 'عسكري', 'حرب', 'حربي'],
  Music: ['music', 'موسيقي'],
  Cooking: ['cooking', 'food', 'طبخ'],
  Medical: ['medical', 'طبي'],
  Magic: ['magic', 'magical', 'سحر'],
  Reincarnation: ['reincarnation', 'reincarnated', 'rebirth', 'تناسخ', 'اعاده تجسد', 'تجسد'],
  Regression: ['regression', 'regressor', 'عوده بالزمن', 'تراجع', 'تراجعي'],
  'Time Travel': ['time travel', 'سفر عبر الزمن'],
  Cultivation: ['cultivation', 'xianxia', 'xuanhuan', 'wuxia', 'صقل', 'زراعه'],
  Murim: ['murim', 'موريم'],
  Game: ['game', 'games', 'gaming', 'video games', 'العاب', 'لعبه', 'العاب فيديو'],
  System: ['system', 'نظام'],
  Dungeons: ['dungeons', 'dungeon', 'زنزانات', 'زنزانه'],
  Demons: ['demons', 'demon', 'شياطين'],
  Monsters: ['monsters', 'monster', 'وحوش'],
  Vampire: ['vampire', 'vampires', 'مصاصي دماء', 'مصاص دماء'],
  Zombies: ['zombies', 'zombie', 'زومبي'],
  'Post-Apocalyptic': ['post apocalyptic', 'apocalypse', 'apocalyptic', 'نهايه عالم'],
  Survival: ['survival', 'نجاه'],
  Revenge: ['revenge', 'انتقام'],
  Villainess: ['villainess', 'شريره'],
  Crime: ['crime', 'جريمه'],
  Detective: ['detective', 'تحقيق', 'محقق'],
  Police: ['police', 'شرطه'],
  'Super Power': ['super power', 'superpower', 'superpowers', 'super powers', 'قوه خارقه', 'قوي خارقه'],
  Overpowered: ['overpowered', 'op mc', 'بطل غير اعتيادي', 'بطل قوي'],
  Gore: ['gore', 'دموي'],
  "Boys' Love": ['boys love', 'bl', 'yaoi', 'shounen ai', 'shonen ai'],
  "Girls' Love": ['girls love', 'gl', 'yuri', 'shoujo ai', 'shojo ai'],
  'Office Workers': ['office workers', 'office', 'workplace'],
  'One Shot': ['one shot', 'oneshot'],
  Doujinshi: ['doujinshi'],
  'Full Color': ['full color', 'colored', 'full colour', 'ملون'],
  Hentai: ['hentai'],
  'Award Winning': ['award winning', 'حائز على جوائز', 'حائز علي جوائز'],
  Adaptation: ['adaptation', 'adapted', 'مقتبس']
}
const CANON_BY_KEY = new Map<string, string>()
for (const [name, words] of Object.entries(CANON)) for (const w of [name, ...words]) CANON_BY_KEY.set(genreKey(w), name)

/** Words sites put among genres that are not genres. */
const NOT_GENRE = new Set(
  ['manga', 'manhwa', 'manhua', 'webtoon', 'webtoons', 'comic', 'comics', 'novel', 'raw', 'english', 'hot', 'new', 'latest',
    'popular', 'trending', 'updated', 'completed', 'ongoing', 'other', 'others', 'misc', 'unknown', 'genre', 'genres', 'add', 'all', 'long strip', 'web comic', 'webcomic', 'official colored', 'oneshot collection',
    'مانجا', 'مانهوا', 'مانها', 'ويبتون', 'ويب تون', 'مكتمل', 'مستمر', 'جديد', 'رائج'].map(genreKey)
)

/** One standard name for a genre ("shonen", "Shōnen", "شونين" → "Shounen"); null for words that aren't genres. */
export function canonGenre(raw: string): string | null {
  const k = genreKey(raw)
  if (!k || NOT_GENRE.has(k)) return null
  const hit = CANON_BY_KEY.get(k) ?? CANON_BY_KEY.get(k.replace(/s$/, ''))
  if (hit) return hit
  // keep the site's own word, tidied: "slow  burn" → "Slow Burn" (Arabic and other scripts kept as written)
  const t = raw.replace(/\s+/g, ' ').trim()
  return /^[\x20-\x7e]+$/.test(t) ? t.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : t
}

/** The standard name only when the word is a known genre (no tidied-up fallback). */
export function knownGenre(raw: string): string | null {
  const k = genreKey(raw)
  return CANON_BY_KEY.get(k) ?? CANON_BY_KEY.get(k.replace(/s$/, '')) ?? null
}

export function canonGenres(list: string[]): string[] {
  const out: string[] = []
  for (const g of list) {
    const c = canonGenre(g)
    if (c && !out.includes(c)) out.push(c)
  }
  return out
}

/**
 * Chapters that are in the page's data but not drawn as links (some sites draw the first and the newest chapters and
 * keep the rest in a script: `slug:"chapter-7",number:7`). Only used when the page's own chapter links are
 * <series address>/<slug>, so the missing addresses can be written the same way.
 */
/** The JSON object that starts where `start` (ending in '{') matches, read up to its matching '}'. */
function objectAfter(html: string, start: RegExp): string | null {
  const m = start.exec(html)
  if (!m) return null
  const from = m.index + m[0].length - 1
  // (the start may end on a '[' as well: then the whole list is taken)
  const open = html[from] === '[' ? '[' : '{'
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let inStr = false
  for (let i = from; i < html.length; i++) {
    const c = html[i]
    if (inStr) {
      if (c === '\\') i++
      else if (c === '"') inStr = false
    } else if (c === '"') inStr = true
    else if (c === open) depth++
    else if (c === close && --depth === 0) return html.slice(from, i + 1)
  }
  return null
}

/**
 * Comic sites on DataLife Engine (Batcave): the chapter list is only in the page's data (`__DATA__ = {"news_id": …,
 * "chapters": [{"id", "title"}…]}`), and a chapter is read at /reader/<news_id>/<chapter id>. Empty when the page is
 * not like that.
 */
export function newsDataChapters(html: string, seriesUrl: string): { title: string; url: string }[] {
  const json = objectAfter(html, /__DATA__\s*=\s*\{/)
  if (!json) return []
  try {
    const d = JSON.parse(json) as { news_id?: number; chapters?: { id?: number; title?: string; posi?: number }[] }
    if (!d.news_id || !Array.isArray(d.chapters)) return []
    const origin = new URL(seriesUrl).origin
    return d.chapters
      .filter((c) => c && c.id)
      .map((c) => ({
        title: String(c.title || 'Chapter ' + (c.posi ?? c.id)).trim(),
        url: `${origin}/reader/${d.news_id}/${c.id}`
      }))
  } catch {
    return []
  }
}

export function dataChapters(html: string, seriesUrl: string, have: { url: string }[]): { title: string; url: string }[] {
  if (!html) return []
  const base = seriesUrl.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const trim = (u: string): string => u.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const haveUrls = new Set(have.map((c) => trim(c.url)))
  const sameShape = have.some((c) => {
    const u = trim(c.url)
    return u.startsWith(base + '/') && !u.slice(base.length + 1).includes('/')
  })
  if (!sameShape) return []
  const raw = html.replace(/\\"/g, '"').replace(/&quot;/g, '"')
  const found = new Map<string, string>() // slug -> number
  const add = (slug: string, num: string): void => {
    if (!/\d/.test(slug) || slug.length > 80 || /[\s/]/.test(slug)) return
    if (!found.has(slug)) found.set(slug, num)
  }
  const q = '["\']?'
  const slugFirst = new RegExp(q + 'slug' + q + '\\s*:\\s*["\']([^"\']+)["\']\\s*,\\s*' + q + '(?:number|chapter_number|chapterNumber|chapter|num)' + q + '\\s*:\\s*["\']?(\\d+(?:\\.\\d+)?)', 'g')
  const numFirst = new RegExp(q + '(?:number|chapter_number|chapterNumber|num)' + q + '\\s*:\\s*["\']?(\\d+(?:\\.\\d+)?)["\']?\\s*,\\s*' + q + 'slug' + q + '\\s*:\\s*["\']([^"\']+)["\']', 'g')
  for (const m of raw.matchAll(slugFirst)) add(m[1], m[2])
  for (const m of raw.matchAll(numFirst)) add(m[2], m[1])
  // the slugs must look like this series' chapter slugs (at least one of them is already a link)
  if (![...found.keys()].some((s) => haveUrls.has(base + '/' + s))) return []
  const out: { title: string; url: string }[] = []
  for (const [slug, num] of found) {
    const url = base + '/' + slug
    if (!haveUrls.has(url)) out.push({ title: 'Chapter ' + num, url })
  }
  return out
}
