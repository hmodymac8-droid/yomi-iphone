/*
 * Downloads how MangaDex labels every title (names, rating and tags; no pictures or pages), for the content filter
 * (src/core/contentFilter.ts): sites often give a title no genres at all, and MangaDex knows it under all its names.
 *
 *   npm run filter:names -- <folder>      (about 10 minutes; can be stopped and run again)
 *
 * MangaDex allows 5 requests a second; this asks for 4. Its lists stop at 10,000, so it goes by date added.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
if (!dir) {
  console.error('npm run filter:names -- <folder>')
  process.exit(1)
}
mkdirSync(dir, { recursive: true })
const file = join(dir, 'mangadex.jsonl')

interface Manga {
  id: string
  attributes: {
    title: Record<string, string>
    altTitles: Record<string, string>[]
    contentRating: string
    tags: { attributes: { name: { en?: string } } }[]
    createdAt: string
  }
}
interface Row {
  id: string
  at: string
}

const seen = new Set<string>()
let since = '2010-01-01T00:00:00'
if (existsSync(file))
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue
    const r = JSON.parse(line) as Row
    seen.add(r.id)
    since = r.at
  }

for (;;) {
  const before = seen.size
  let last = since
  for (let offset = 0; offset < 10000; offset += 100) {
    const q = new URLSearchParams({
      limit: '100',
      offset: String(offset),
      createdAtSince: since.slice(0, 19),
      'order[createdAt]': 'asc'
    })
    for (const r of ['safe', 'suggestive', 'erotica', 'pornographic'])
      q.append('contentRating[]', r)
    let body: { data: Manga[] } | null = null
    for (let i = 0; i < 6 && !body; i++) {
      const res = await fetch('https://api.mangadex.org/manga?' + q, {
        headers: { 'User-Agent': 'YomiCatalogTool/1.0' }
      }).catch(() => null)
      if (res?.ok) body = (await res.json()) as { data: Manga[] }
      else await new Promise((r) => setTimeout(r, 5000 * (i + 1)))
    }
    if (!body) throw new Error('MangaDex stopped answering; run this again to go on')
    const lines: string[] = []
    for (const m of body.data) {
      const a = m.attributes
      last = a.createdAt
      if (seen.has(m.id)) continue
      seen.add(m.id)
      const names = [a.title, ...a.altTitles].flatMap((t) => Object.values(t))
      lines.push(
        JSON.stringify({
          id: m.id,
          at: a.createdAt,
          rating: a.contentRating,
          tags: a.tags.map((t) => t.attributes.name.en ?? ''),
          names: [...new Set(names)]
        })
      )
    }
    if (lines.length) appendFileSync(file, lines.join('\n') + '\n')
    if (body.data.length < 100) {
      console.log(`finished: ${seen.size} titles`)
      process.exit(0)
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  console.log(`${seen.size} titles, up to ${last.slice(0, 10)}`)
  if (seen.size === before || last === since) throw new Error('no progress at ' + since)
  since = last
}
