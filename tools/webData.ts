/* What tools/web-crawl.ts collected (one file per site), as the website's catalog. Only titles that can be opened. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { addVote, isBlocked, isCareless, isHiddenGenre, noVotes, unpackNames } from '../src/core/contentFilter.ts'
import {
  buildWebCatalog,
  WEB_SITES,
  type GroupRow,
  type SiteFile,
  type SiteRow
} from './webCatalog.ts'

export function collectedCatalog(
  dir: string,
  say: (line: string) => void = () => undefined
): { sites: SiteRow[]; groups: GroupRow[] } {
  const sources: Parameters<typeof buildWebCatalog>[0]['sources'] = []
  const series: Parameters<typeof buildWebCatalog>[0]['series'] = {}
  const meta: NonNullable<Parameters<typeof buildWebCatalog>[1]> = {}
  const merged = new Set<string>()
  for (const w of WEB_SITES) {
    const file = join(dir, w.id + '.json')
    if (!existsSync(file)) {
      // PARTIAL=1: publish what is ready while a long collection goes on
      if (!process.env.PARTIAL) throw new Error('no titles collected for ' + w.id)
      say(w.name + ' is not collected yet: left out')
      continue
    }
    const data = JSON.parse(readFileSync(file, 'utf8')) as SiteFile
    const list = data.series.filter((s) => s.done && !s.gone && s.chapters !== 0 && s.title)
    if (list.length === 0) throw new Error('nothing readable collected for ' + w.id)
    sources.push({ id: w.id, name: w.name, baseUrl: w.base, chapterRe: w.chapterRe, lang: w.lang })
    series[w.id] = list
    for (const s of list) {
      meta[s.url] = { type: s.kind, genres: s.genres }
      if (s.merged) merged.add(s.url)
    }
    const waiting = data.series.filter((s) => !s.done && !s.gone).length
    say(
      `${w.name.padEnd(16)} ${String(list.length).padStart(6)} titles · ${data.series.length - list.length - waiting} can't be opened (left out)` +
        (waiting ? ` · ${waiting} NOT READ YET` : '')
    )
  }
  const built = buildWebCatalog({ sources, series }, meta)

  // adult content, Boys' Love and Girls' Love are left out, judged by all the sites together
  const names = unpackNames(readFileSync('resources/content-filter.bin'))
  const careful = new Set(WEB_SITES.filter((w) => w.untaggedOut).map((w) => w.id))
  const total = new Map<string, number>()
  const hidden = new Map<string, number>()
  const why = { name: 0, votes: 0, untagged: 0 }
  const groups = built.groups.filter((g) => {
    const votes = noVotes()
    // (titles kept from the first catalog carry the genres all their sites gave together: one vote, not one each,
    // and as careless as the most careless of those sites)
    const together = g.entries.filter((e) => merged.has(e.url))
    const said = new Set(together.flatMap((e) => meta[e.url]?.genres ?? []))
    addVote(votes, said, together.some((e) => isCareless(e.url)))
    for (const e of g.entries)
      if (!merged.has(e.url)) addVote(votes, meta[e.url]?.genres ?? [], isCareless(e.url))
    let out = true
    if (isBlocked(g.title_key, g.title, noVotes(), names)) why.name++
    else if (isBlocked(g.title_key, g.title, votes, names)) why.votes++
    else if (votes.tagged === 0 && g.site_ids.every((id) => careful.has(id))) why.untagged++
    else out = false
    for (const id of g.site_ids) {
      total.set(id, (total.get(id) ?? 0) + 1)
      if (out) hidden.set(id, (hidden.get(id) ?? 0) + 1)
    }
    g.genres = g.genres.filter((x) => !isHiddenGenre(x))
    return !out
  })
  say(
    `left out by the content filter: ${built.groups.length - groups.length} of ${built.groups.length} ` +
      `(${why.name} by name, ${why.votes} by their sites' genres, ${why.untagged} without genres on a mostly adult site)`
  )
  for (const s of built.sites) {
    const n = total.get(s.id) ?? 0
    const h = hidden.get(s.id) ?? 0
    s.title_count = n - h
    say(`  ${s.name.padEnd(16)} ${h} of ${n} (${n ? Math.round((h / n) * 100) : 0}%)`)
  }
  return { sites: built.sites, groups }
}
