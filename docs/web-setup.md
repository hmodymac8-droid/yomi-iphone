# Yomi on the web

Live at **https://read.yomi-reader.workers.dev**: the app's own screens in a browser, on free plans only.

| Part | Where | Free plan |
|---|---|---|
| Website (`src/web`, built to `dist-web/`) | Cloudflare Worker `read` (`web/site`), files only | unlimited |
| Site reader (`web/worker`) | Cloudflare Worker `yomi-web-api` | 100,000 requests a day |
| Catalog (`supabase/`) | Supabase, only the `web_` tables | 500 MB for the whole project |
| Pictures | straight from the manga sites (Mangapill's through the site reader) | |

Progress, follows and settings stay in each visitor's browser.

## Sites

Only sites that pass every check (`WEB_SITES` in `tools/webCatalog.ts`). Arabic: Mangadar, MangaSwat, Olympustaff.
English: MangaFreak, Mangapill, Mangaread, Kuramanga, WeebCentral, MangaGeko, KingOfShojo, MangaDemon, Tarot Scans,
Flame Comics, Lagoon Scans, GD Scans, Scythe Scans, Rackus.

To add one:

```
npm run web:find -- found.json [https://site/ or "https://site/|ar"]     # can it be read, and which series to try
CANDIDATES=found.json npm run test:sites                                 # the strict test, from this computer
```

The strict test reads each series' name, cover, newest and oldest chapter, and loads the first, middle and last picture.
Every chapter must pass. Read its output too, for repeated pictures and one- or two-page chapters (a cover, an advert or
a preview shown as the chapter), and load every picture of a few chapters: Fastest Manga passes most spot checks, but
some of its pictures never load. A site that passes goes in `WEB_SITES` and in the Worker's `SITES`
(`npm test` checks the two agree). Deploy the Worker and run the strict test again through it:

```
WORKER_URL=https://yomi-web-api.yomi-reader.workers.dev ORIGIN=https://read.yomi-reader.workers.dev CANDIDATES=found.json npm run test:sites
```

Tested on 2026-11-29 and left out:

| Why | Sites |
|---|---|
| "Verify you are human" or other blocking of programs (never got around) | Stellar Saber, Batcave, ManhwaTop, Asura Scans, MangaTek, Mangasid, MangaStash |
| Some chapters are sold | Diva, Drake, Elf Toon, Eris, Eva, Madara Scans, ThunderScans, Valir, Violet |
| Pictures missing or not the chapter's own | 3asq, Fastest Manga, Mangasushi, ManhuaPlus, Manhua Buddy, MangaReader.site, Project Suki, RocksManga, Top Manhua, Vortex, Azorafly, Webtoonclub, Yaksha, Gourmet, Qi Scans |
| Lists or pages need a real browser | LuaScans, BaeToon, Manhwaarab, Dilar, GodaComic, Manganato, ManhuaTop, MangaKio, Mgread |
| Not fully checked | Asura Toons, GenzToon, Rokari, Timeless Toons, S2Manga, ZinManga, and sites that didn't answer |

## The catalog

```
npm run web:crawl -- web-data <site id> ...      # collects titles into web-data/<site id>.json (not in git)
npm run build:web
npm run web:build-catalog -- web-data            # dist-web/catalog/*.json and web-data/load.sql
npm run test:db -- web-data                      # tries load.sql and every attack on a local database
cd web/site && npx wrangler deploy               # publishes the files so the database can fetch them
```

Then run `web-data/load.sql` in the Supabase SQL Editor, and publish the website again without `dist-web/catalog`.
The script turns the `http` extension on only while it runs, checks every file's fingerprint, and replaces the two
`web_` tables in one go: if anything is wrong, the catalog that was there stays. (With the secret key in `.env.local`,
ignored by git and never shared, `npm run web:upload -- web-data` does the same.)

`web:crawl` reads each series' own page: its real name and cover (its first page when the site has no cover), type and
genres, and whether its chapter list can be read. A title that can't be opened is left out. It keeps to each site's
robots.txt, including the pause it asks for: WeebCentral asks for 10 seconds, so its titles come from its own list, 32 at
a time, and their chapter lists are not checked one by one. It can be stopped and run again.

## The database

The Supabase project also holds the tables of the older web work (`web-supabase`), with real reading data. The website
uses none of them: everything of its own starts with `web_`, created once by
`supabase/migrations/20261128000100_web_catalog.sql`. (The first catalog was filled from the older tables, which is
where Kuramanga's run-together names and missing covers came from. Nothing reads them any more.)

## Publishing

```
cd web/worker && npx wrangler deploy          # the site reader
npm run build:web                             # the website, with the public values in .env.production
cd web/site && npx wrangler deploy
```

If the website's address changes, update `ALLOWED_ORIGINS` in `web/worker/wrangler.toml` and deploy the site reader again.
Check that an address is really ours before allowing it.

## Safety

- Visitors can only read the `web_` tables and use `web_search_titles()`, whose page size, offset, words and site list
  are capped. They can't write anything or read any other table. `npm run test:db -- web-data` tries it all.
- The site reader only fetches the supported sites over https, checks every redirect, passes nothing of the visitor on,
  gives pages only to the website, caps sizes and times, and limits each visitor to 240 pages and 600 pictures a minute
  (`tests/webWorker.test.ts`). A program can fake the website's name, so the site list and limits are the real protection.
- The website only runs its own scripts, can't be framed, and only talks to Supabase and the site reader (`_headers`).
- The key in `.env.production` is public by design. The secret key is never in the website or the repo.

## Local development

`npm run dev:web` (after collecting titles into `web-data`) serves the website on http://localhost:5174 with the real site reader code
and a local copy of the database (no accounts needed). `.env.development` or `.env.local` values would override that.
