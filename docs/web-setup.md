# Yomi on the web

Live at **https://read.yomi-reader.workers.dev**: the app's own screens in a browser, on free plans only.

| Part | Where | Free plan |
|---|---|---|
| Website (`src/web`, built to `dist-web/`) | Cloudflare Worker `read` (`web/site`), files only | unlimited |
| Site reader (`web/worker`) | Cloudflare Worker `yomi-web-api` | 100,000 requests a day |
| Catalog (`supabase/`) | Supabase, only the `web_` tables | 500 MB for the whole project |
| Pictures | straight from the manga sites (Mangapill's through the site reader) | |

Progress, follows and settings stay in each visitor's browser, and in their account if they make one.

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
a time, and their chapter lists are not checked one by one. (Its chapters have all kinds of names, so its list is read as it is: `weebCentralChapters`.) It can be stopped and run again.

## The content filter

Adult content, Boys' Love and Girls' Love are left out of every list, in the Windows app and on the website
(`src/core/contentFilter.ts`; the rules and why are in its comments). It uses what the sites say about a title, which
is often wrong, and how MangaDex labels a title of exactly that name. Things someone already follows or reads are never
removed. The Windows app decides when it lists titles (`blockedKeysWork` in `catalog.ts`); the website's catalog is
built without them, and `npm run test:db` checks that none is left.

```
npm run filter:names -- web-data/filter     # MangaDex's names, ratings and tags (no pictures); goes on where it stopped
npm run filter:build -- web-data/filter     # resources/content-filter.bin, used by both
```

## Accounts

Optional: a name and a password, any of either, no email. They keep follows, reading progress and reading settings the
same on every device. Five codes sign in without the password and two set a new password; each works once and is
replaced. New codes need the password. Without the password and every code, nobody can open the account again.

- **Server:** `supabase/migrations/20261129000100_web_accounts.sql` (applied on 2026-11-29). Its tables are in the closed
  schema `web_private`, and the `web_account_*` functions are the only way in. It doesn't use Supabase's own sign-in, so
  an account gives no access to the project's other tables and no project setting had to change.
- **Browser:** `src/web/account.ts` (signing in, saving), `src/core/syncLogic.ts` (putting two devices' changes
  together), `src/renderer/src/components/Account.tsx` (the screens).
- **Never change** what `src/core/accountKeys.ts` works out from a name and password: nobody could sign in any more. Any
  other app that signs in must give the same results (`tests/account.test.ts` has examples, checked against a separate
  Python version).
- **Limits:** 10 wrong passwords in 15 minutes for one account from one place, and 60 an hour from everywhere. An
  attacker can use up the second limit; a code still gets the owner in. Also 20 code tries in 15 minutes and 10 new
  accounts an hour from one place, and 300 new accounts an hour in all. An account can hold 4 MB or 4,000 things. New
  data is refused when the database reaches 460 MB.
- **Tests:** `tests/accountsDb.test.ts` runs the real SQL and attacks it: other accounts' data, made-up tokens, used
  codes, the closed tables and helpers, guessing, sizes.

## New chapters

Checked in the visitor's browser while Yomi is open and on screen (`src/web/updates.ts`, rules in
`src/core/newChapters.ts`, the same as the Windows app's). There are no notifications while it is closed: that would
need a server checking for everyone. What has been seen is kept per device, so a new device starts by taking the current
list as seen.

The site reader's 100,000 requests a day are shared by everyone, so it is careful: usually one request a series
(`newestChapters`), a series at most every 3 hours (5 minutes with "Check now"), 20 at a time, in one tab, stopping
after 3 failures in a row. If the site grows, raise `EVERY` first.

## Installing on a phone

`src/web/public/manifest.webmanifest` and the icons beside it let a phone or computer keep Yomi like an app;
`src/web/install.ts` offers it in Settings. It needs the internet to open,
until a chapter is saved (below).

## Reading without the internet

People can save chapters on their device (`src/web/downloads.ts`, the screen is `Saved.tsx`). Saving the first one
starts a service worker (`src/web/sw.js`, the build adds the list of files): it keeps the pictures, and a copy of the
website that is only used when the internet doesn't answer, so nobody is stuck on an old version. Visitors who save
nothing never get it. If it ever has to go, deploy a `sw.js` that only unregisters itself.

- **Pictures come straight from their sites**, not through the site reader (its 100,000 requests a day are for reading),
  except Mangapill's, which only load that way. `npm run web:cors` shows which servers let us read their pictures.
  Most don't: the browser keeps those without letting us look inside, so each is checked by showing it, and it counts
  about 7 MB for each, whatever its real size. Thirty such pages take about 200 MB of what the browser allows Yomi.
- **Careful with the sites**: one chapter at a time, three pictures at a time, with pauses, ten chapters per press, only
  while Yomi is open. WeebCentral's pages are asked for 10 seconds apart (its robots.txt). There is no "save everything".
- **Safety**: only `sw.js` may connect to other servers (its own rule in `_headers`; check both after changing them
  with `curl -sI https://read.yomi-reader.workers.dev/sw.js`). Saved files are only ever given out as pictures, so
  nothing from a site can open as a page of Yomi.
- Browsers may clear what a site keeps when space runs low. Yomi asks them not to, but they decide. Signing out leaves
  saved chapters: they belong to the device, not to the account.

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
- Accounts: see above. There is nothing to compare people by, so changing your own data can't affect anyone else. If
  that ever changes, nothing a browser sends may decide a score or a place.
- The website only runs its own scripts, can't be framed, and only talks to Supabase and the site reader (`_headers`).
- The key in `.env.production` is public by design. The secret key is never in the website or the repo.

## Local development

`npm run dev:web` (after collecting titles into `web-data`) serves the website on http://localhost:5174 with the real site reader code
and a local copy of the database. Accounts made there work, and are forgotten when it stops. `.env.development` or `.env.local` values would override that.
