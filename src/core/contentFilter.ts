/*
 * What Yomi leaves out of its lists, in the Windows app and on the website: adult content, and the Boys' Love and
 * Girls' Love genres. Decided from what the sites say about a title (its genres, under any spelling) and, for the many
 * titles they say nothing about, from how MangaDex labels a title of exactly that name (see tools/filter-build.ts).
 *
 * A title is judged by all its sites together. Things you already follow or read are never removed.
 */

/** Words compared as "shounen ai", "sm bdsm", "18": lower case, no marks, anything else than letters/digits is a space. */
function plain(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ًͯ-ٰٕـ]/g, '')
    .toLowerCase()
    .replace(/[آأإ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim()
}

const STRONG = [
  // adult
  /\badults?\b|\b(?:18|19|21)\s?\+|\+\s?(?:18|19|21)\b|\br\s?(?:18|19)g?\b|\bnsfw\b/,
  /\bhentai\b|\bsmuts?\b|\bsmutty\b|\berotic|\berotica\b|\bero\b|\bporn|\bsexual|\bsex\b|\bexplicit\b|\blewd\b|\bnudity\b/,
  /\buncensored\b|\bhard ?core\b|\bborderline h\b|\bahegao\b|\bfetish/,
  /\bmilfs?\b|\bntr\b|\bntl\b|\bnetor(?:are|i|ase)\b|\bincest|\bthreesomes?\b|\borgy\b|\bgang ?bang\b|\bswapping\b|\bbdsm\b|\bsm\b/,
  /\blolicon\b|\bshotacon\b|\btoddlercon\b/,
  // Boys' Love and Girls' Love
  /\bboys? ?love\b|\bbl\b|\byaoi\b|\bsh?ou?nen ?ai\b|\bomegaverse\b|\bguideverse\b|\bbara\b/,
  /\bgirls? ?love\b|\bgl\b|\byuri\b|\bsh?ou?jou? ?ai\b|\blgbt|\bgay\b|\blesbian/
]
// (Arabic letters are not "word" letters for \b, so these are whole words checked one by one)
const STRONG_AR = new Set(
  [
    'بالغ',
    'بالغين',
    'للبالغين',
    'البالغين',
    'راشد',
    'للراشدين',
    'إباحي',
    'اباحية',
    'إيروتيكا',
    'ايروتيك',
    'إيروتيك',
    'جنسي',
    'جنس',
    'هنتاي',
    'سمات',
    'ياوي',
    'يوري',
    'شونين آي',
    'شونين أي',
    'شوجو آي',
    'شوجو أي',
    'حب الأولاد',
    'حب الفتيات',
    'حب فتيان',
    'حب فتيات',
    'مثلي',
    'مثلية',
    'أوميغافيرس'
  ].map(plain)
)

const ECCHI = /\becchi\b/
const ECCHI_AR = new Set(['إيتشي', 'ايتشي'].map(plain))
const MATURE = /\bmature\b/
const MATURE_AR = new Set(['ناضج', 'للكبار', 'للكبار فقط'].map(plain))

export type Verdict = 'strong' | 'ecchi' | 'mature' | null

const tagMemo = new Map<string, Verdict>()
/** What a genre says about a title. Mature is mostly used for violence, so it counts the least. */
export function tagVerdict(tag: string): Verdict {
  let v = tagMemo.get(tag)
  if (v === undefined) {
    const k = plain(tag)
    if (STRONG.some((re) => re.test(k)) || STRONG_AR.has(k)) v = 'strong'
    else if (ECCHI.test(k) || ECCHI_AR.has(k)) v = 'ecchi'
    else if (MATURE.test(k) || MATURE_AR.has(k)) v = 'mature'
    else v = null
    if (tagMemo.size > 20000) tagMemo.clear()
    tagMemo.set(tag, v)
  }
  return v
}

/** Genre names that are not offered or shown either (a title kept despite one site's slip may still carry one). */
export const isHiddenGenre = (genre: string): boolean => {
  const v = tagVerdict(genre)
  return v === 'strong' || v === 'ecchi' || NOT_OFFERED.has(plain(genre))
}
/** Labels some sites use that say nothing about a title, or say it wrong. */
const NOT_OFFERED = new Set(['manhwa hot', 'suggestive', 'coming soon', 'read first', 'read last'])

/** A name that says it itself: "… [Yaoi]", "… (Uncensored)", "Hentai …". Plain words only people's names share are not used. */
const IN_NAME =
  /\bhentai\b|\buncensored\b|[[(]\s*(?:bl|gl|yaoi|yuri|18\s?\+|r-?18|adults?(?: only)?|smut|nsfw)\s*[\])]|\b18\s?\+/i

/** How MangaDex labels the title of exactly this name (normalizeTitle), if it knows one. */
export interface NameList {
  /** adult, Boys' Love or Girls' Love */
  blocked(key: string): boolean
  /** none of those, and rated safe */
  safe(key: string): boolean
  /** none of those, and rated suggestive */
  suggestive(key: string): boolean
}

/**
 * Sites whose labels are often simply wrong (compared with MangaDex): they call fighting stories Boys' Love or Adult.
 * What they say alone is only believed when nothing else is known.
 */
const CARELESS = new Set(['mangaread.org', 'meshmanga.com'])
export function isCareless(siteUrl: string): boolean {
  try {
    return CARELESS.has(new URL(siteUrl).hostname.replace(/^www\d*\./, ''))
  } catch {
    return false
  }
}

/** What a title's sites say, counted by site. */
export interface Votes {
  /** say anything at all about its genres */
  tagged: number
  /** two or more strong things, like Smut and Adult */
  sure: number
  /** one strong thing */
  strong: number
  ecchi: number
  mature: number
  /** careless sites that say something strong, or Ecchi */
  doubtful: number
}
export const noVotes = (): Votes => ({
  tagged: 0,
  sure: 0,
  strong: 0,
  ecchi: 0,
  mature: 0,
  doubtful: 0
})

/** Adds what one site says. */
export function addVote(votes: Votes, genres: Iterable<string>, careless = false): void {
  let any = false
  let strong = 0
  let ecchi = false
  let mature = false
  for (const g of genres) {
    any = true
    const v = tagVerdict(g)
    if (v === 'strong') strong++
    else if (v === 'ecchi') ecchi = true
    else if (v === 'mature') mature = true
  }
  if (!any) return
  votes.tagged++
  if (careless) {
    if (strong || ecchi) votes.doubtful++
  } else if (strong > 1) votes.sure++
  else if (strong) votes.strong++
  else if (ecchi) votes.ecchi++
  else if (mature) votes.mature++
}

/**
 * Is this title left out?
 *   - MangaDex calls it adult, Boys' Love or Girls' Love, or its own name says so: yes.
 *   - A site says two such things about it, or two sites say one: yes. One site saying one thing is believed too,
 *     unless five or more sites label the title and MangaDex knows it as an ordinary one.
 *   - Ecchi: yes, unless MangaDex rates it safe, or it is one site's word among three or more.
 *   - Only Mature (mostly violence): only when MangaDex doesn't know the title, and again not one among three.
 * Compared with MangaDex, Boys' Love, Girls' Love, Smut and Adult are right 80-95% of the time, Mature about half.
 */
export function isBlocked(
  key: string,
  title: string,
  votes: Votes,
  names?: NameList | null
): boolean {
  if (IN_NAME.test(title) || names?.blocked(key)) return true
  const { tagged, sure, strong, ecchi, mature, doubtful } = votes
  const safe = names?.safe(key) ?? false
  const known = safe || (names?.suggestive(key) ?? false)
  if (sure > 0 || strong > 1 || (strong > 0 && doubtful > 0)) return true
  if (strong > 0) return !(tagged >= 5 && known)
  if (ecchi > 0) return !safe && !(ecchi === 1 && tagged >= 3)
  if (doubtful > 0 && tagged === doubtful) return !known
  if (mature > 0) return !known && !(mature === 1 && tagged >= 3)
  return false
}

// ---- the name list, as a small file: how many hidden names, then 5 bytes for each, then the same for the safe and the suggestive ones ----

/** 40 bits of a name (two 32-bit FNV-1a hashes): a wrong match is about one in ten million per title. */
export function nameHash(key: string): number {
  let a = 0x811c9dc5
  let b = 0x2f0b4c47
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13)
  }
  return (a >>> 0) * 256 + ((b ^ (b >>> 16)) & 0xff)
}

export function packNames(
  blocked: Iterable<string>,
  safe: Iterable<string>,
  suggestive: Iterable<string>
): Uint8Array {
  const lists = [blocked, safe, suggestive].map((l) =>
    [...new Set([...l].map(nameHash))].sort((x, y) => x - y)
  )
  const out = new Uint8Array(lists.reduce((n, l) => n + 4 + l.length * 5, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const list of lists) {
    view.setUint32(at, list.length)
    at += 4
    for (const h of list) {
      view.setUint32(at, Math.floor(h / 256))
      view.setUint8(at + 4, h % 256)
      at += 5
    }
  }
  return out
}

export function unpackNames(bytes: Uint8Array): NameList {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const readList = (): Set<number> => {
    const n = view.getUint32(at)
    at += 4
    if (at + n * 5 > bytes.byteLength) throw new Error('The name list is damaged')
    const set = new Set<number>()
    for (let i = 0; i < n; i++, at += 5) set.add(view.getUint32(at) * 256 + view.getUint8(at + 4))
    return set
  }
  const blocked = readList()
  const safe = readList()
  const suggestive = readList()
  return {
    blocked: (k) => blocked.has(nameHash(k)),
    safe: (k) => safe.has(nameHash(k)),
    suggestive: (k) => suggestive.has(nameHash(k))
  }
}
