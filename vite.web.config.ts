/*
 * The web version: the app's screens built as a website (dist-web/, for Cloudflare Pages).
 *
 *   npm run dev:web     local website on http://localhost:5174 . It answers the two helpers itself, with the real code:
 *                       /api/*      the Worker (web/worker/src/index.ts)
 *                       /rest/v1/*  accounts (forgotten when it stops), and the catalog, in a local Postgres loaded from what web:crawl collected (web-data/)
 *   npm run build:web   the website, with the real addresses (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_WORKER_URL)
 *
 * The built site carries strict security headers (_headers, for Cloudflare Pages): only its own scripts run, it can't be
 * framed, and it only talks to the catalog and the Worker.
 */
import { resolve } from 'path'
import { createHash } from 'crypto'
import { readFileSync, readdirSync, writeFileSync } from 'fs'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const DEV_PORT = 5174

/** The Worker and the catalog, answered by the dev server itself. */
function devHelpers(): Plugin {
  return {
    name: 'yomi-dev-helpers',
    apply: 'serve',
    async configureServer(server) {
      const worker = (await server.ssrLoadModule(resolve(__dirname, 'web/worker/src/index.ts')))
        .default as {
        fetch(r: Request, env: { ALLOWED_ORIGINS: string }): Promise<Response>
      }
      const origin = `http://localhost:${DEV_PORT}`
      type LocalDb = Promise<{
        query: (sql: string, params?: unknown[]) => Promise<{ rows: { r: unknown }[] }>
      }>
      let db: LocalDb | null = null
      let accounts: LocalDb | null = null
      const catalog = (): LocalDb => {
        db ??= (async () => {
          const { PGlite } = await import('@electric-sql/pglite')
          const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm')
          const { collectedCatalog } = (await server.ssrLoadModule(
            resolve(__dirname, 'tools/webData.ts')
          )) as unknown as {
            collectedCatalog: (dir: string) => { sites: object[]; groups: object[] }
          }
          const c = collectedCatalog(process.env.YOMI_DATA ?? resolve(__dirname, 'web-data'))
          const pg = new PGlite({ extensions: { pg_trgm } })
          await pg.exec(
            'create role anon nologin; create role authenticated nologin; create role service_role nologin;'
          )
          await pg.exec(readFileSync('supabase/migrations/20261128000100_web_catalog.sql', 'utf8'))
          const load = async (table: string, rows: object[], cols: string): Promise<void> => {
            for (let i = 0; i < rows.length; i += 2000)
              await pg.query(
                `insert into public.${table} (${cols}) select ${cols} from json_populate_recordset(null::public.${table}, $1::json)`,
                [JSON.stringify(rows.slice(i, i + 2000))]
              )
          }
          await load(
            'web_sites',
            c.sites,
            'id,name,base_url,lang,chapter_re,image_proxy,sort_order,title_count'
          )
          await load(
            'web_title_groups',
            c.groups,
            'title_key,title,cover,cover_fallback,cover_referer,entries,site_ids,n_sites,kind,genres,mix,pos'
          )
          await pg.exec('analyze; set role anon')
          console.log(`[dev] catalog: ${c.sites.length} sites, ${c.groups.length} titles`)
          return pg as never
        })()
        return db
      }
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? ''
        try {
          if (url === '/sw.js') {
            // saving and showing chapters works here; opening Yomi without the internet only in the built website
            res.setHeader('Content-Type', 'text/javascript')
            res.setHeader('Cache-Control', 'no-cache')
            res.end(serviceWorker('dev', [], ''))
            return
          }
          if (url.startsWith('/api/')) {
            // the browser sends no Origin to its own server; the Worker wants to see Yomi's website, as in production
            const r = await worker.fetch(
              new Request('http://worker' + url.slice(4), { headers: { Origin: origin } }),
              { ALLOWED_ORIGINS: origin }
            )
            res.statusCode = r.status
            r.headers.forEach((v, k) => res.setHeader(k, v))
            res.end(Buffer.from(await r.arrayBuffer()))
            return
          }
          if (url.startsWith('/rest/v1/rpc/web_search_titles') && req.method === 'POST') {
            const body = await new Promise<string>((ok) => {
              let s = ''
              req.on('data', (d) => (s += d))
              req.on('end', () => ok(s))
            })
            const a = JSON.parse(body || '{}')
            const pg = await catalog()
            const r = await pg.query(
              'select public.web_search_titles(q => $1, only_sites => $2, sort => $3, off => $4, lim => $5, want_kind => $6, want_genre => $7) as r',
              [
                a.q ?? '',
                a.only_sites ?? [],
                a.sort ?? 'mix',
                a.off ?? 0,
                a.lim ?? 60,
                a.want_kind ?? null,
                a.want_genre ?? null
              ]
            )
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(r.rows[0].r))
            return
          }
          const fn = /^\/rest\/v1\/rpc\/(web_account_[a-z_]{2,30})$/.exec(url)?.[1]
          if (fn && req.method === 'POST') {
            // accounts, in a local database of their own that is gone when the server stops
            accounts ??= (async () => {
              const { PGlite } = await import('@electric-sql/pglite')
              const { pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto')
              const pg = new PGlite({ extensions: { pgcrypto } })
              await pg.exec(
            'create role anon nologin; create role authenticated nologin; create role service_role nologin;'
          )
              await pg.exec(
                readFileSync('supabase/migrations/20261129000100_web_accounts.sql', 'utf8')
              )
              await pg.exec(
                `select set_config('request.headers', '{"cf-connecting-ip":"127.0.0.1"}', false); set role anon`
              )
              return pg as never
            })()
            const pg = await accounts
            const body = await new Promise<string>((ok) => {
              let s = ''
              req.on('data', (d) => (s += d))
              req.on('end', () => ok(s))
            })
            const args = Object.entries(JSON.parse(body || '{}') as Record<string, unknown>)
            if (args.some(([k]) => !/^p_[a-z]{1,20}$/.test(k))) throw new Error('bad argument')
            const r = await pg.query(
              `select public.${fn}(${args.map(([k], i) => `${k} => $${i + 1}`).join(', ')}) as r`,
              args.map(([k, v]) => (k === 'p_changes' ? JSON.stringify(v) : v))
            )
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(r.rows[0].r))
            return
          }
          if (url.startsWith('/rest/v1/web_sites')) {
            const pg = await catalog()
            const r = await pg.query(
              `select coalesce(json_agg(x order by x.sort_order), '[]') as r from (select id, name, base_url, lang, chapter_re, image_proxy, title_count, sort_order from public.web_sites) x`
            )
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(r.rows[0].r))
            return
          }
        } catch (e) {
          res.statusCode = 500
          res.end(String(e))
          return
        }
        next()
      })
    }
  }
}

/** The service worker (src/web/sw.js), told which files the website is made of. */
function serviceWorker(version: string, files: string[], entry: string): string {
  return readFileSync(resolve(__dirname, 'src/web/sw.js'), 'utf8')
    .replace("'__VERSION__'", () => JSON.stringify(version))
    .replace("['__FILES__']", () => JSON.stringify(files))
    .replace("'__ENTRY__'", () => JSON.stringify(entry))
}

/** Puts the service worker beside the built website. */
function offline(): Plugin {
  return {
    name: 'yomi-offline',
    apply: 'build',
    closeBundle() {
      const out = resolve(__dirname, 'dist-web')
      const html = readFileSync(resolve(out, 'index.html'), 'utf8')
      const entry = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
      if (!entry) throw new Error('no script in index.html')
      const files = readdirSync(resolve(out, 'assets'))
        // (letters Yomi's own texts don't use: the device's font shows them without the internet)
        .filter((f) => !/-(?:vietnamese|math|symbols|latin-ext)-/.test(f))
        .sort()
        .map((f) => '/assets/' + f)
      const hash = createHash('sha256').update(html).update(files.join())
      hash.update(readFileSync(resolve(__dirname, 'src/web/sw.js')))
      writeFileSync(
        resolve(out, 'sw.js'),
        serviceWorker(hash.digest('hex').slice(0, 12), ['/', ...files], entry)
      )
    }
  }
}

/**
 * The iPhone app (`--mode phone`, into dist-phone/): the same page, started from src/phone/main.ts. No service worker
 * and no website headers: the app carries its files itself and reads the sites natively.
 */
function phoneStart(): Plugin {
  return {
    name: 'yomi-phone-start',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => {
        if (!html.includes('src="./main.ts"')) throw new Error('index.html no longer starts from ./main.ts')
        return html
          .replace(
            'src="./main.ts"',
            // (the dev server serves the page from src/web/, so it is given the file itself)
            ctx.server
              ? `src="/@fs/${resolve(__dirname, 'src/phone/main.ts').replace(/\\/g, '/')}"`
              : 'src="../phone/main.ts"'
          )
          .replace(/\s*<link rel="manifest"[^>]*>/, '')
      }
    }
  }
}

/**
 * `npm run dev:phone`: the iPhone app's screens on this computer, with this server reading the sites the way the phone
 * does (src/phone/devCapacitor.ts stands in for the phone). Only for trying things out; pictures and pages are fetched
 * from here, nothing is kept.
 */
function phoneDev(): Plugin {
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
  const saved = new Map<string, { type: string; body: Buffer }>()
  return {
    name: 'yomi-phone-dev',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const u = new URL(req.url ?? '/', 'http://x')
        const target = u.searchParams.get('u') ?? ''
        try {
          if (u.pathname === '/dev-http' && /^https?:\/\//.test(target)) {
            const r = await fetch(target, {
              method: u.searchParams.get('m') === 'POST' ? 'POST' : 'GET',
              headers: { 'User-Agent': UA, Accept: '*/*' }
            })
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ status: r.status, data: await r.text(), url: r.url }))
            return
          }
          if ((u.pathname === '/dev-img' || u.pathname === '/dev-save') && /^https?:\/\//.test(target)) {
            const ref = u.searchParams.get('r') ?? ''
            const r = await fetch(target, {
              headers: { 'User-Agent': UA, Accept: 'image/*', ...(ref ? { Referer: ref } : {}) }
            })
            const body = Buffer.from(await r.arrayBuffer())
            const type = r.headers.get('content-type') ?? 'application/octet-stream'
            if (u.pathname === '/dev-save') {
              if (!r.ok || !/^image\//.test(type)) throw new Error('not a picture')
              saved.set(u.searchParams.get('p') ?? '', { type, body })
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ size: body.length }))
              return
            }
            res.statusCode = r.status
            res.setHeader('Content-Type', type)
            res.end(body)
            return
          }
          if (u.pathname.startsWith('/dev-saved/')) {
            const f = saved.get(decodeURIComponent(u.pathname.slice('/dev-saved/'.length)))
            if (!f) {
              res.statusCode = 404
              res.end()
              return
            }
            res.setHeader('Content-Type', f.type)
            res.end(f.body)
            return
          }
        } catch (e) {
          res.statusCode = 502
          res.end(String(e))
          return
        }
        next()
      })
    }
  }
}

/** Security headers for Cloudflare Pages, with the real addresses the site talks to. */
function securityHeaders(env: Record<string, string>): Plugin {
  return {
    name: 'yomi-security-headers',
    apply: 'build',
    closeBundle() {
      const talk = [env.VITE_SUPABASE_URL, env.VITE_WORKER_URL]
        .filter(Boolean)
        .map((u) => new URL(u).origin)
        .join(' ')
      const csp = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self' data:",
        // manga pictures come from the sites themselves
        "img-src 'self' https: data: blob:",
        `connect-src 'self' ${talk}`.trim(),
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        'upgrade-insecure-requests'
      ].join('; ')
      writeFileSync(
        resolve(__dirname, 'dist-web/_headers'),
        [
          '/*',
          `  Content-Security-Policy: ${csp}`,
          '  X-Content-Type-Options: nosniff',
          '  X-Frame-Options: DENY',
          '  Referrer-Policy: no-referrer',
          '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
          '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()',
          '  Cross-Origin-Opener-Policy: same-origin',
          '',
          // the service worker saves pictures from the manga sites: only it may connect to them
          '/sw.js',
          '  ! Content-Security-Policy',
          "  Content-Security-Policy: default-src 'none'; connect-src 'self' https:",
          ''
        ].join('\n')
      )
    }
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode === 'phone' ? 'production' : mode, process.cwd(), 'VITE_')
  const phone = mode === 'phone'
  return {
    root: resolve(__dirname, 'src/web'),
    publicDir: resolve(__dirname, 'src/web/public'),
    envDir: __dirname,
    resolve: {
      alias: {
        // (trying the iPhone app on this computer: see phoneDev)
        ...(phone && command === 'serve' ? { '@capacitor/core': resolve(__dirname, 'src/phone/devCapacitor.ts') } : {}),
        '@renderer': resolve(__dirname, 'src/renderer/src'),
        // Node's crypto doesn't exist in a browser (see src/web/cryptoShim.ts)
        crypto: resolve(__dirname, 'src/web/cryptoShim.ts')
      }
    },
    plugins: phone ? [react(), phoneStart(), phoneDev()] : [react(), devHelpers(), offline(), securityHeaders(env)],
    // (the phone build reads the same VITE_ settings as the website's)
    ...(phone ? { envDir: __dirname, define: Object.fromEntries(Object.entries(env).map(([k, v]) => [`import.meta.env.${k}`, JSON.stringify(v)])) } : {}),
    server: { port: DEV_PORT, strictPort: true, fs: { allow: [__dirname] } },
    build: {
      outDir: resolve(__dirname, phone ? 'dist-phone' : 'dist-web'),
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 1500
    }
  }
})
