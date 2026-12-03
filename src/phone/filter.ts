/*
 * The content filter on the iPhone (src/core/contentFilter.ts, as in the Windows app and on the website): adult
 * content, Boys' Love and Girls' Love never show. The online catalog's titles are already filtered; the phone's own
 * title lists are filtered here, by name (how MangaDex labels a title of that name) and, once a series' page has been
 * read, by what its site says about it.
 */
import namesUrl from '../../resources/content-filter.bin?url'
import {
  addVote,
  isBlocked,
  isCareless,
  noVotes,
  unpackNames,
  type NameList
} from '../core/contentFilter'
import { normalizeTitle } from '../core/repair'
import skipList from './skip.json'

let names: NameList | null = null
let namesP: Promise<NameList | null> | null = null

/** The name list, read once (about 2 MB, carried by the app). */
export function loadNames(): Promise<NameList | null> {
  namesP ??= fetch(namesUrl)
    .then(async (r) => {
      if (!r.ok) throw new Error(String(r.status))
      names = unpackNames(new Uint8Array(await r.arrayBuffer()))
      return names
    })
    .catch(() => {
      namesP = null // (tried again next time; names in the title still count meanwhile)
      return null
    })
  return namesP
}

/** Left out because of its name alone (call loadNames first for the full list). */
export function nameIsOut(title: string): boolean {
  return isBlocked(normalizeTitle(title), title, noVotes(), names)
}

/** Left out because of its name or what its page says about it (its genres). */
export function seriesIsOut(title: string, genres: string[] | undefined, siteUrl: string): boolean {
  const votes = noVotes()
  addVote(votes, genres ?? [], isCareless(siteUrl))
  return isBlocked(normalizeTitle(title), title, votes, names)
}

/**
 * Sites left out of the iPhone app altogether, because most of what they have is adult content (by their own
 * genres and MangaDex's list; see tools/phone-sites.ts). Matched by address.
 */
export const ADULT_SITES = new Set([
  'kuramanga.com',
  ...Object.entries(skipList as Record<string, string>)
    .filter(([, why]) => why === 'adult')
    .map(([host]) => host)
])

/** Left out of the "Popular sites" list: adult sites, and ones with a "verify you are human" check. */
export const DIRECTORY_SKIP = new Set([...ADULT_SITES, ...Object.keys(skipList)])
