/*
 * Checks the web catalog's database (supabase/migrations) in a local Postgres (PGlite), loaded with the catalog
 * tools/web-crawl.ts collected (run web:build-catalog first):
 *   - visitors can search, filter and page, and every limit holds;
 *   - visitors can't add, change or delete anything, can't read the raw titles table, can't widen a search;
 *   - how big it is (Supabase's free plan has 500 MB).
 *
 *   node --experimental-strip-types tools/web-db-test.ts <data folder>
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { collectedCatalog } from './webData.ts'
import { isBlocked, isHiddenGenre, noVotes, unpackNames } from '../src/core/contentFilter.ts'
import { normalizeTitle } from '../src/core/repair.ts'

const dir = process.argv[2]
const { sites, groups } = collectedCatalog(dir, console.log)
// nothing the content filter leaves out is in it
const names = unpackNames(readFileSync('resources/content-filter.bin'))
for (const g of groups) {
  assert.ok(!isBlocked(g.title_key, g.title, noVotes(), names), 'a hidden title: ' + g.title)
  assert.deepEqual(g.genres.filter(isHiddenGenre), [], g.title)
}
console.log(`built: ${sites.length} sites, ${groups.length} titles`)

const db = new PGlite({ extensions: { pg_trgm } })
// the roles Supabase has
await db.exec(
  `create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;`
)
await db.exec(readFileSync('supabase/migrations/20261128000100_web_catalog.sql', 'utf8'))

// load as the owner (the upload tool uses the service key, which bypasses the rules the same way)
async function load<T extends object>(table: string, rows: T[], cols: (keyof T)[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 2000) {
    const part = rows.slice(i, i + 2000)
    await db.query(
      `insert into public.${table} (${cols.join(',')}) select * from json_populate_recordset(null::public.${table}, $1::json) x`.replace(
        'select *',
        `select ${cols.map((c) => 'x.' + String(c)).join(',')}`
      ),
      [JSON.stringify(part)]
    )
  }
}
const t0 = Date.now()
await load('web_sites', sites, [
  'id',
  'name',
  'base_url',
  'lang',
  'chapter_re',
  'image_proxy',
  'sort_order',
  'title_count'
])
await load('web_title_groups', groups, [
  'title_key',
  'title',
  'cover',
  'cover_fallback',
  'cover_referer',
  'entries',
  'site_ids',
  'n_sites',
  'kind',
  'genres',
  'mix',
  'pos'
])
await db.exec('analyze')
console.log(`loaded in ${Math.round((Date.now() - t0) / 1000)} s`)

const size = await db.query<{ t: string; mb: number }>(
  `select relname as t, round(pg_total_relation_size(oid) / 1048576.0, 1)::float as mb from pg_class
   where relname in ('web_sites','web_title_groups') order by 1`
)
const total = size.rows.reduce((n, r) => n + r.mb, 0)
console.log(
  'size MB:',
  size.rows.map((r) => `${r.t} ${r.mb}`).join(', '),
  `· total ${total.toFixed(1)} (free plan: 500)`
)

// everything below runs as a visitor
await db.exec('set role anon')
const search = async (
  args: Record<string, unknown>
): Promise<{
  total: number
  hits: { key: string; title: string; entries: unknown[] }[]
  counts: Record<string, number>
  genres: { name: string; count: number }[]
}> => {
  const r = await db.query<{ r: never }>(
    `select public.web_search_titles(q => $1, only_sites => $2, sort => $3, off => $4, lim => $5, want_kind => $6, want_genre => $7) as r`,
    [
      args.q ?? '',
      args.sites ?? [],
      args.sort ?? 'mix',
      args.off ?? 0,
      args.lim ?? 60,
      args.kind ?? null,
      args.genre ?? null
    ]
  )
  return r.rows[0].r
}
const refused = async (sql: string, what: string): Promise<void> => {
  await assert.rejects(db.query(sql), undefined, what + ' should be refused')
}

let t = Date.now()
const all = await search({})
console.log(`all: ${all.total} titles, ${all.hits.length} on the page, ${Date.now() - t} ms`)
assert.equal(all.total, groups.length)
assert.equal(all.hits.length, 60)

t = Date.now()
const solo = await search({ q: normalizeTitle('solo leveling') })
console.log(
  `"solo leveling": ${solo.total} found, first: ${solo.hits[0]?.title} (${solo.hits[0]?.entries.length} sites), ${Date.now() - t} ms`
)
assert.ok(solo.total >= 1)
assert.ok(solo.hits.every((h) => h.key.includes('solo') && h.key.includes('leveling')))

const manhwa = await search({ kind: 'manhwa' })
assert.equal(manhwa.total, all.counts.manhwa)
console.log(
  `manhwa: ${manhwa.total} · manga ${all.counts.manga} · manhua ${all.counts.manhua} · genres listed ${all.genres.length}`
)
if (all.genres[0]) {
  const g = await search({ genre: all.genres[0].name })
  assert.equal(g.total, all.genres[0].count)
}
const az = await search({ sort: 'az', lim: 5 })
assert.deepEqual(
  az.hits.map((h) => h.title),
  [...az.hits.map((h) => h.title)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
)
const one = await search({ sites: ['mangafreak'] })
assert.ok(one.total > 0 && one.total < all.total)

// limits hold, whatever is asked
assert.equal((await search({ lim: 100000 })).hits.length, 60, 'page size is capped')
assert.equal((await search({ lim: -5 })).hits.length, 1, 'a page has at least one title')
assert.equal((await search({ off: 1e9 })).hits.length, 0, 'far offsets give nothing')
assert.equal((await search({ q: '%' })).total, all.total, 'a wildcard is just a character')
assert.equal((await search({ q: 'x'.repeat(5000) })).total, 0)
await assert.rejects(
  search({ sites: Array.from({ length: 41 }, (_, i) => 's' + i) }),
  undefined,
  'too many sites'
)

// visitors can't change anything, or read what isn't theirs to read
await refused(
  `insert into public.web_title_groups (title_key, title, entries, site_ids, n_sites) values ('hacked', 'Hacked', '[{"a":1}]', '{x}', 1)`,
  'adding a title'
)
await refused(`update public.web_title_groups set title = 'Hacked'`, 'changing titles')
await refused(`delete from public.web_title_groups`, 'deleting titles')
await refused(`update public.web_sites set name = 'Hacked'`, 'changing a site')
await refused(
  `insert into public.web_sites (id, name, base_url) values ('evil', 'Evil', 'https://evil.example/')`,
  'adding a site'
)
await refused(`delete from public.web_sites`, 'deleting sites')
await refused(`truncate public.web_title_groups`, 'emptying the catalog')
await refused(`create table public.mine (x int)`, 'making tables')
await refused(
  `alter table public.web_title_groups disable row level security`,
  'turning off the rules'
)
await db.exec('reset role; set role authenticated')
await refused(
  `update public.web_title_groups set title = 'Hacked'`,
  'a signed-in user changing titles'
)
await db.exec('reset role')
const still = await db.query<{ n: number }>(
  `select count(*)::int as n from public.web_title_groups where title = 'Hacked'`
)
assert.equal(still.rows[0].n, 0)

/*
 * The script that loads the live database (<data folder>/load.sql, made by tools/web-build.ts), run twice with its
 * files answered from dist-web/catalog: it must load exactly the catalog above, touch nothing else, and change nothing
 * at all when a file is not what it should be.
 */
const load2 = new PGlite({ extensions: { pg_trgm } })
await load2.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create table public.follows (id int); insert into public.follows values (1), (2), (3);`)
await load2.exec(readFileSync('supabase/migrations/20261128000100_web_catalog.sql', 'utf8'))
await load2.exec(`create table extensions.files (name text primary key, content text);
  create type extensions.http_response as (status integer, content_type text, content text);
  create function extensions.http_set_curlopt(a text, b text) returns boolean language sql as 'select true';
  create function extensions.http_get(u text) returns extensions.http_response language sql as
    $$ select (case when c is null then 404 else 200 end, 'application/json', c)::extensions.http_response
       from (select (select content from extensions.files where u = 'https://read.yomi-reader.workers.dev/catalog/' || name) as c) x $$;`)
for (const f of readdirSync('dist-web/catalog'))
  await load2.query('insert into extensions.files values ($1, $2)', [
    f,
    readFileSync(join('dist-web/catalog', f), 'utf8')
  ])
const script = readFileSync(join(dir, 'load.sql'), 'utf8').replace(
  /^(create|drop) extension.*$/gm,
  ''
)
for (let i = 0; i < 2; i++) {
  const start = Date.now()
  await load2.exec(script)
  console.log(`load.sql: ${Date.now() - start} ms`)
  assert.ok(Date.now() - start < 60000, 'the SQL editor gives up after about two minutes')
}
const loaded = await load2.query<{ k: string; e: unknown; c: string; g: string[] }>(
  'select title_key as k, entries as e, cover as c, genres as g from public.web_title_groups'
)
const want = new Map(groups.map((g) => [g.title_key, g]))
assert.equal(loaded.rows.length, want.size)
for (const r of loaded.rows) {
  const g = want.get(r.k)
  assert.ok(g, 'an unknown title: ' + r.k)
  assert.deepEqual([r.e, r.c, r.g], [g.entries, g.cover, g.genres])
}
const ids = await load2.query<{ id: string }>('select id from public.web_sites order by sort_order')
assert.deepEqual(
  ids.rows.map((r) => r.id),
  sites.map((s) => s.id)
)
// a file that was changed on the way: refused, and the catalog that was there stays
await load2.exec(
  `update extensions.files set content = replace(content, 'https://', 'https://evil.example/') where name like 'titles0-%'`
)
await assert.rejects(load2.exec(script), /wrong file/)
await load2.exec('rollback')
const kept = await load2.query<{ n: number; f: number }>(
  'select (select count(*)::int from public.web_title_groups) as n, (select count(*)::int from public.follows) as f'
)
assert.deepEqual(kept.rows[0], { n: want.size, f: 3 })
for (const role of ['anon', 'authenticated']) {
  await load2.exec('set role ' + role)
  await assert.rejects(load2.query('delete from public.web_title_groups'), undefined, role)
  await assert.rejects(load2.query("update public.web_sites set name = 'x'"), undefined, role)
  await load2.exec('reset role')
}
console.log('all checks passed')
