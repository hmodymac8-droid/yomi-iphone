/*
 * Makes resources/content-filter.bin, the name list of the content filter (src/core/contentFilter.ts), from what
 * tools/filter-names.ts downloaded. Only fingerprints of names go in.
 *
 *   npm run filter:build -- <folder>
 *
 * Hidden: MangaDex rates it erotica or pornographic, or tags it Boys' Love or Girls' Love. A name an ordinary title
 * also has is never hidden because of its namesake. The names rated safe or suggestive settle what sites disagree on.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packNames } from '../src/core/contentFilter.ts'
import { normalizeTitle } from '../src/core/repair.ts'

const dir = process.argv[2]
if (!dir) {
  console.error('npm run filter:build -- <folder>')
  process.exit(1)
}
interface Row {
  rating: string
  tags: string[]
  names: string[]
}
const HIDE = new Set(["Boys' Love", "Girls' Love"])
const bad = new Set<string>()
const good = new Set<string>()
const safe = new Set<string>()
const suggestive = new Set<string>()
const count = { titles: 0, hidden: 0 }
for (const line of readFileSync(join(dir, 'mangadex.jsonl'), 'utf8').split('\n')) {
  if (!line) continue
  const r = JSON.parse(line) as Row
  count.titles++
  const hide =
    r.rating === 'erotica' || r.rating === 'pornographic' || r.tags.some((t) => HIDE.has(t))
  if (hide) count.hidden++
  for (const name of r.names) {
    const key = normalizeTitle(name)
    if (key.length < 3) continue
    ;(hide ? bad : good).add(key)
    if (!hide) (r.rating === 'safe' ? safe : suggestive).add(key)
  }
}
const blocked = [...bad].filter((k) => !good.has(k))
// (a name two titles share is as good as the less innocent of them)
const spared = [...safe].filter((k) => !bad.has(k) && !suggestive.has(k))
const between = [...suggestive].filter((k) => !bad.has(k))
const bytes = packNames(blocked, spared, between)
writeFileSync('resources/content-filter.bin', bytes)
console.log(
  `${count.titles} titles, ${count.hidden} hidden · names: ${blocked.length} hidden ` +
    `(${bad.size - blocked.length} shared with ordinary titles, left alone), ${spared.length} safe, ${between.length} suggestive · ` +
    `${(bytes.length / 1048576).toFixed(2)} MB`
)
