-- Fills the web version's catalog (web_sites, web_title_groups) from titles already saved in this project by the older
-- web work (sites, catalog_entries, series_meta, genre_tags). Those tables are only READ here, never changed.
-- Run after migrations/20261128000100_web_catalog.sql. Running it again refreshes the two web_ tables.

begin;
-- steps with real row counts between them: in one big query the planner guesses wrong and takes minutes
set local enable_nestloop = off;

-- The same key the website searches with: normalizeTitle() in src/core/repair.ts (tools/web-db-test.ts compares the two).
create or replace function public.web_title_key(t text) returns text
language sql immutable parallel safe set search_path = ''
as $$
  select btrim(regexp_replace(regexp_replace(regexp_replace(
    translate(
      regexp_replace(
        normalize(lower(t collate "pg_c_utf8"), NFKD),
        '[\u0300-\u036f\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e8\u06ea-\u06ed]', '', 'g'),
      U&'\0622\0623\0625\0671\0649\0629\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9',
      U&'\0627\0627\0627\0627\064A\0647' || '01234567890123456789'),
    '[^[:alnum:]]+', ' ', 'g'),
    '[\u00aa\u00ba\u00c0-\u024f\u0250-\u02af\u1d00-\u1d25\u1e00-\u1eff\u2c60-\u2c7f\ua722-\ua787\uab30-\uab5a]', ' ', 'g'),
    '\s+', ' ', 'g'))
$$;
revoke all on function public.web_title_key(text) from public, anon, authenticated;

delete from public.web_title_groups;
delete from public.web_sites;

-- only the sites that passed every check (tools/webCatalog.ts WEB_SITES, same order)
insert into public.web_sites (id, name, base_url, lang, chapter_re, image_proxy, sort_order)
select s.id, left(s.name, 80), substring(s.base_url from '^https://[^/]+') || '/', coalesce(s.lang, 'en'),
       left(coalesce(s.def ->> 'chapterRe', ''), 500), w.image_proxy, w.ord
from (values ('mangafreak', 0, false), ('mangapill-com', 1, true), ('mangaread-org', 2, false),
             ('kuramanga-com', 3, false), ('mangadar-com', 4, false)) as w (id, ord, image_proxy)
join public.sites s on s.id = w.id;

create temp table web_entry on commit drop as
  select e.site_id, e.url, w.name, w.base_url, w.sort_order, e.pos,
         left(btrim(regexp_replace(e.title, '\s+', ' ', 'g')), 300) as title,
         case when e.cover like 'https://%' then left(e.cover, 1000) else '' end as cover,
         coalesce(m.type, g.type) as kind,
         coalesce(m.genres, '{}') as page_genres,
         coalesce(g.genres, '{}') as scan_genres
  from public.catalog_entries e
  join public.web_sites w on w.id = e.site_id
  left join public.series_meta m on m.url = e.url
  left join public.genre_tags g on g.site_id = e.site_id and g.url_key = e.url_key
  where e.url like 'https://%' and length(e.url) <= 600;

create temp table web_keyed on commit drop as
  select x.*, row_number() over (partition by x.key, x.site_id order by x.pos, x.url) as nth
  from (select e.*, left(public.web_title_key(e.title), 300) as key from web_entry e where e.title <> '') x
  where x.key <> '';
analyze web_keyed;

create temp table web_tagged on commit drop as
  -- what a series' own page said wins over the genre scan, like in the app
  select k.key,
         coalesce(
           (array_agg(distinct x.g) filter (where x.own))[1:30],
           (array_agg(distinct x.g))[1:30]) as genres
  from web_keyed k
  cross join lateral (
    select unnest(k.page_genres) as g, true as own
    union all
    select unnest(k.scan_genres), false
  ) x
  group by k.key;
analyze web_tagged;

insert into public.web_title_groups
  (title_key, title, cover, cover_fallback, cover_referer, entries, site_ids, n_sites, kind, genres, mix, pos, run)
select k.key,
       (array_agg(k.title order by k.sort_order, k.pos, k.url))[1],
       coalesce((array_agg(k.cover order by k.sort_order, k.pos, k.url) filter (where k.cover <> ''))[1], ''),
       coalesce((array_agg(k.cover order by k.sort_order, k.pos, k.url) filter (where k.cover <> ''))[1], ''),
       coalesce((array_agg(k.base_url order by k.sort_order, k.pos, k.url) filter (where k.cover <> ''))[1], ''),
       jsonb_agg(jsonb_build_object('sourceId', k.site_id, 'sourceName', k.name, 'url', k.url)
                 order by k.sort_order) filter (where k.nth = 1),
       array_agg(k.site_id order by k.sort_order) filter (where k.nth = 1),
       count(*) filter (where k.nth = 1),
       (array_agg(k.kind order by k.sort_order, k.pos, k.url) filter (where k.kind is not null))[1],
       coalesce(t.genres, '{}'),
       hashtext(k.key),
       (array_agg(k.pos order by k.sort_order, k.pos, k.url))[1],
       'saved-catalog'
from web_keyed k
left join web_tagged t on t.key = k.key
group by k.key, t.genres;

update public.web_sites w
set title_count = (select count(*) from public.catalog_entries e where e.site_id = w.id);

commit;

analyze public.web_sites;
analyze public.web_title_groups;
