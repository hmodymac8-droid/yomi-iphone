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

Only sites that pass every check of the strict test: MangaFreak, Mangapill, MangaRead, Kuramanga and Mangadar (Arabic).
The test reads up to 8 series per site, the newest and oldest chapter of each, and loads the first, middle and last
picture. Run it before adding a site, from this computer and through the real Worker:

```
npm run test:sites -- <site id>
WORKER_URL=https://yomi-web-api.yomi-reader.workers.dev ORIGIN=https://read.yomi-reader.workers.dev npm run test:sites -- <site id>
```

Also read its output for repeated pictures and one-page chapters (a cover or an advert shown as the chapter). To add a
site that passes, put it in `WEB_SITES` (`tools/webCatalog.ts`), `SITES` (`web/worker/src/index.ts`) and the list in
`supabase/seed/web_from_saved_catalog.sql`.

Tested on 2026-11-29 and left out: Projectsuki, Webtoonclub, Olympustaff, RocksManga and Flame Comics (chapter lists
missing), ManhuaPlus (other titles' covers instead of pages), Azorafly and Vortex Scans (some chapters show the cover).

## The database

The Supabase project also holds the tables of the older web work (`web-supabase`), with real reading data. The website
uses none of them: everything of its own starts with `web_`.

1. `supabase/migrations/20261128000100_web_catalog.sql` creates the `web_` tables, rules and search (once).
2. `supabase/seed/web_from_saved_catalog.sql` fills them from the titles already saved in the project. It only reads the
   older tables. Running it again empties and refills the two `web_` tables. In the SQL Editor, run it without RLS when
   asked: the notice is about its temporary tables, and the `web_` tables already have it on.

In a project without those older tables, use `npm run web:upload -- "%APPDATA%\manga-reader"` instead of step 2. It needs
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` (ignored by git; never share or commit that key).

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
  are capped. They can't write anything or read any other table. `npm run test:db -- <app data folder>` tries it all, and
  checks that the seed leaves the older tables untouched and groups titles exactly as the app does.
- The site reader only fetches the supported sites over https, checks every redirect, passes nothing of the visitor on,
  gives pages only to the website, caps sizes and times, and limits each visitor to 240 requests a minute
  (`tests/webWorker.test.ts`). A program can fake the website's name, so the site list and limits are the real protection.
- The website only runs its own scripts, can't be framed, and only talks to Supabase and the site reader (`_headers`).
- The key in `.env.production` is public by design. The secret key is never in the website or the repo.

## Local development

`YOMI_DATA=<app data folder> npm run dev:web` serves the website on http://localhost:5174 with the real site reader code
and a local copy of the database (no accounts needed). `.env.development` or `.env.local` values would override that.
