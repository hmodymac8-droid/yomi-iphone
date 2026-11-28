/*
 * Builds the web version's catalog from what tools/web-crawl.ts collected, as files the database can fetch, and the
 * one SQL script that loads them.
 *
 *   npm run web:build-catalog -- <data folder>
 *
 * Writes dist-web/catalog/<n>-<fingerprint>.json (published with the website only while loading) and
 * <data folder>/load.sql. The script checks every file's fingerprint before using it, and replaces the two web_ tables
 * in one go: if anything is wrong, the catalog that was there stays.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectedCatalog } from './webData.ts'

const dir = process.argv[2]
const ORIGIN = 'https://read.yomi-reader.workers.dev'
const PER_FILE = 4000
if (!dir) {
  console.error('npm run web:build-catalog -- <data folder>')
  process.exit(1)
}

const { sites, groups } = collectedCatalog(dir, console.log)

const out = join('dist-web', 'catalog')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const files: { url: string; hash: string }[] = []
let bytes = 0
const write = (n: string, rows: object[]): void => {
  const text = JSON.stringify(rows)
  const hash = createHash('sha256').update(text, 'utf8').digest('hex')
  const name = `${n}-${hash.slice(0, 12)}.json`
  writeFileSync(join(out, name), text)
  bytes += Buffer.byteLength(text)
  files.push({ url: `${ORIGIN}/catalog/${name}`, hash })
}
write('sites', sites)
const run = new Date().toISOString().slice(0, 16)
for (let i = 0; i < groups.length; i += PER_FILE)
  write(
    'titles' + i / PER_FILE,
    groups.slice(i, i + PER_FILE).map((g) => ({ ...g, run }))
  )

const siteCols = 'id, name, base_url, lang, chapter_re, image_proxy, sort_order, title_count'
const cols =
  'title_key, title, cover, cover_fallback, cover_referer, entries, site_ids, n_sites, kind, genres, mix, pos, run'
writeFileSync(
  join(dir, 'load.sql'),
  `begin;
create extension http with schema extensions;
do $load$
declare
  f text[];
  r extensions.http_response;
  n integer;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '60');
  truncate public.web_sites, public.web_title_groups;
  foreach f slice 1 in array array[
${files.map((f) => `    ['${f.url}', '${f.hash}']`).join(',\n')}
  ] loop
    r := extensions.http_get(f[1]);
    if r.status <> 200 or encode(sha256(convert_to(r.content, 'UTF8')), 'hex') <> f[2] then
      raise exception 'wrong file % (%)', f[1], r.status;
    end if;
    if f[1] like '%/sites-%' then
      insert into public.web_sites (${siteCols})
      select ${siteCols} from jsonb_populate_recordset(null::public.web_sites, r.content::jsonb);
    else
      insert into public.web_title_groups (${cols})
      select ${cols} from jsonb_populate_recordset(null::public.web_title_groups, r.content::jsonb);
    end if;
  end loop;
  select count(*) into n from public.web_title_groups;
  if n <> ${groups.length} then raise exception 'wrong number of titles: %', n; end if;
  select count(*) into n from public.web_sites;
  if n <> ${sites.length} then raise exception 'wrong number of sites: %', n; end if;
end
$load$;
drop extension http;
commit;
analyze public.web_title_groups;
select (select count(*) from public.web_title_groups) as titles,
       (select count(*) from public.web_sites) as sites,
       pg_size_pretty(pg_total_relation_size('public.web_title_groups')) as size,
       pg_size_pretty(pg_database_size(current_database())) as whole_database,
       (select count(*) from pg_extension where extname = 'http') as http_left;
`
)
console.log(
  `${sites.length} sites, ${groups.length} titles, ${groups.filter((g) => !g.cover).length} without a cover · ` +
    `${files.length} files, ${(bytes / 1048576).toFixed(1)} MB`
)
