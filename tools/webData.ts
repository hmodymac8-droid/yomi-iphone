/* What tools/web-crawl.ts collected (one file per site), as the website's catalog. Only titles that can be opened. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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
    for (const s of list) meta[s.url] = { type: s.kind, genres: s.genres }
    const waiting = data.series.filter((s) => !s.done && !s.gone).length
    say(
      `${w.name.padEnd(16)} ${String(list.length).padStart(6)} titles · ${data.series.length - list.length - waiting} can't be opened (left out)` +
        (waiting ? ` · ${waiting} NOT READ YET` : '')
    )
  }
  return buildWebCatalog({ sources, series }, meta)
}
