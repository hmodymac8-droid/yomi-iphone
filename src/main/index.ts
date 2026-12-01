import { app, dialog, shell, BrowserWindow, ipcMain, net, Notification, session } from 'electron'
import { mt } from './lang'
import { getSettings, setSettings, type AppSettings } from './settings'
import { presenceSettingsChanged, screenNow, setPresence, startPresence, stopPresence } from './discord'
import type { PresenceInput } from './discordLogic'
import { pageBytes } from './pagebytes'
import { unseal } from './sealed'
import { join } from 'path'
import { dataLog } from './safefile'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { fetchHtml } from './http'
import { coverBytes } from './imageProxy'
import { startAutoUpdates } from './updater'
import {
  registerTranslation,
  stopTranslation,
  translationSettingsChanged
} from './translation/index'
import { withoutTranslation } from './translation/validate'
import { fillGaps } from './gapfill'
import { importMihonBackup } from './mihon'
import { numberOf as numberOfTitle } from './gapfillLogic'
import { gzipSync } from 'zlib'
import { flushStats, readingStats, statChapter, statTime } from './stats'
import { becauseYouRead, similarTo } from './recs'
import { malInfo, malTop } from './mal'
import { runWatch, startSiteWatch, watchStatus } from './siteWatch'
import type { SeriesDetail } from '../preload/index.d'
import {
  cancelGenreScan,
  runGenreJob,
  discoverGenres,
  genreJobs,
  genreProgress,
  genreScanStatus,
  scanGenresNow,
  scanSiteGenres,
  startGenreScheduler,
  urlKey
} from './genres'
import { optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import {
  closeWarm,
  ensureSession,
  hiddenWindow,
  loadPage,
  probeLinks,
  refererHints,
  waitForHuman,
  warmUp
} from './grabber'
import { installImageProxy, registerImageScheme } from './imageProxy'
import {
  addSource,
  cancelCrawl,
  crawlSource,
  debugSaveCost,
  debugTrimSeries,
  enrichEntries,
  flushSeriesCache,
  addTitleByUrl,
  listAdded,
  removeAdded,
  importAdded,
  type AddedRec,
  getSeries,
  getSource,
  catalogUrls,
  getSeriesCached,
  sourceForHost,
  listSources,
  catalogTrouble,
  catalogDiagnose,
  fillSiteLanguages,
  openSeries,
  prefetchSeries,
  setSeriesPartialEmitter,
  primeNetwork,
  removeSource,
  flushCatalog,
  scanDue,
  search,
  searchAsync,
  debugSeriesOrder,
  sourcesWithChapterTitles,
  sourcesWithSeriesAsList
} from './catalog'
import { allHealth, dropHealth, flushHealth, healthOf, recordCheck, recordOpen, recordOpenSpeed } from './health'
import { classifyFailure, isBlockedSource } from '../core/repair'
import {
  commitFailure,
  onSourceSignal,
  recordCheckOutcome,
  reportFailure,
  sourceState,
  betterSite,
  listFallbackSites,
  seriesStart
} from './fallback'
import { pinSite, pinnedSite, unpinSite } from './pins'
import { storyFor } from './story'
import { loadMiniPlace, saveMiniPlace } from './miniPlace'
import { startSourceProber } from './prober'
import type { HealthStep } from '../preload/index.d'
import { flushCounts } from './chapterCounts'
import { keepBecause, keepGrid, keepTop, savedBecause, savedGrid, savedTop } from './home'
import { grabChapterFast, prefetchChapter, prefetchLight, setSourceSignal, settleVerifications } from './fastgrab'
import { flushModes } from './hostmode'
import { detectSource } from './sources'
import { flushProgress, getProgress, hideProgress, recentProgress, saveProgress } from './progress'
import {
  anilistStatus,
  connectAniList,
  disconnectAniList,
  flushAniList,
  getAniListLink,
  importProgressFromAniList,
  linkAniList,
  onChapterFinished,
  searchAniList,
  startAniListWorker,
  unlinkAniList
} from './anilist'
import type {
  CrawlProgress,
  DownloadRequest,
  FollowCategory,
  FollowMeta,
  ProgressPatch
} from '../preload/index.d'
import {
  autoFollow,
  preloadLists,
  checkAll,
  debugForget,
  dismissNew,
  flushUpdates,
  getFollow,
  listFollows,
  setAutoDownload,
  setCategory,
  setFollow,
  startUpdateScheduler,
  updateStatus,
  setSeriesAutoDownload
} from './updates'
import {
  cancelDownload,
  enqueueDownloads,
  flushDownloads,
  getConcurrency,
  getDownload,
  listDownloads,
  removeDownload,
  removeDownloads,
  isPaused,
  setPaused,
  isOffline,
  setOffline,
  offlineSeries,
  exportCbz,
  resumeDownloads,
  setConcurrency,
  setDownloadEmitter
} from './downloads'

// A background task that fails must never take the app down or pop up an error box: log it and carry on.
process.on('uncaughtException', (e) => console.error('[uncaught]', e))
process.on('unhandledRejection', (e) => console.error('[unhandled rejection]', e))

// Dev/test runs (any MR_* variable) get their own throw-away data folder, so they never touch your catalog,
// reading progress or caches, and never fight a running copy of the app over the same files.
if (Object.keys(process.env).some((k) => k.startsWith('MR_'))) {
  // (MR_DATADIR lets several test runs go side by side, each with its own folder)
  app.setPath(
    'userData',
    join(app.getPath('temp'), 'manga-reader-devtest' + (process.env['MR_DATADIR'] ?? ''))
  )
} else {
  // Your library lives in the same folder whatever the program is called ("Yomi" when installed, "manga-reader"
  // while developing), so installing never starts you over with an empty catalog.
  app.setPath('userData', join(app.getPath('appData'), 'manga-reader'))
  // Only one Yomi at a time: two copies saving the same files could undo each other's changes. Opening it again
  // just brings the open window to the front.
  // (If the other Yomi is just finishing closing, wait a few seconds for it instead of giving up: opening the app
  // again right after closing it must open it, and must not read files the old one is still saving.)
  log('launching: ' + process.execPath + ' ' + process.argv.slice(1).join(' '))
  let gotLock = app.requestSingleInstanceLock()
  for (let i = 0; !gotLock && i < 10; i++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    gotLock = app.requestSingleInstanceLock()
  }
  if (!gotLock) {
    log('another Yomi is already running: this launch hands over to it and exits')
    app.quit()
    process.exit(0)
  }
  log('started ' + app.getVersion())
  app.on('second-instance', () => {
    // bring the main window forward; if there is none (only background windows are left), open one
    log(
      'second launch while running; main window: ' +
        (mainWin && !mainWin.isDestroyed() ? 'yes' : 'none')
    )
    if (mainWin && !mainWin.isDestroyed()) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    } else if (app.isReady()) {
      createWindow()
    }
  })
}

registerImageScheme()

/** The one Yomi window (the others are hidden helper windows for reading pages). */
let mainWin: BrowserWindow | null = null
// why the screen last crashed ('oom' = the PC ran out of memory); the restarted screen asks once and explains it
let screenCrash: string | null = null
/** Pid-tagged line in data-log.txt: how Yomi started, was closed, and why, so an odd start can be traced. */
function log(m: string): void {
  dataLog(join(app.getPath('userData'), 'catalog.json'), '[' + process.pid + '] ' + m)
}
let leaving = false
/** Closing the window means Yomi is done: save everything, then really exit (helper windows must not keep it half alive). */
function leave(why: string): void {
  if (leaving) return
  leaving = true
  log('leaving: ' + why)
  stopTranslation() // (app.exit below skips 'before-quit')
  try {
    saveEverything()
  } catch (e) {
    log('save on leaving failed: ' + String((e as Error)?.message ?? e))
  }
  log('saved, exiting')
  app.exit(0)
}

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    title: 'Yomi',
    backgroundColor: '#020202',
    minWidth: 760,
    minHeight: 520,
    icon,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })
  // If the screen itself ever fails to start or crashes, it is written down and started again (your data is on disk, not in the screen).
  const logFile = join(app.getPath('userData'), 'catalog.json')
  mainWindow.webContents.on('render-process-gone', (_e, d) => {
    dataLog(logFile, 'screen process gone: ' + d.reason + ' (code ' + d.exitCode + ')')
    if (d.reason !== 'clean-exit') screenCrash = d.reason
    if (d.reason !== 'clean-exit' && !mainWindow.isDestroyed()) mainWindow.webContents.reload()
  })
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    dataLog(logFile, 'screen failed to load: ' + code + ' ' + desc + ' ' + url)
    if (!mainWindow.isDestroyed())
      setTimeout(() => !mainWindow.isDestroyed() && mainWindow.webContents.reload(), 1500)
  })
  mainWindow.on('unresponsive', () => dataLog(logFile, 'screen not responding'))
  // The spare hidden window must not keep the app alive after you close the main window.
  mainWin = mainWindow
  mainWindow.on('closed', () => {
    closeWarm()
    if (mainWin === mainWindow) mainWin = null
    // (dev smoke modes, MR_* other than the data folder switch, run with hidden windows only and end themselves)
    if (
      !Object.keys(process.env).some(
        (k) => k.startsWith('MR_') && k !== 'MR_DATADIR' && k !== 'MR_NOHUMAN'
      ) &&
      process.platform !== 'darwin'
    )
      leave('main window closed')
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** The small always-on-top reader. Closing it does not quit Yomi. */
interface MiniSession {
  series: { title: string }
  chapter: { url: string; seriesUrl: string }
}
let miniWin: BrowserWindow | null = null
let miniSession: MiniSession | null = null
let miniPinned = true
/** Saves the mini window's place now (set while it is open). */
let miniSave: (() => void) | null = null

function isMiniSession(v: unknown): v is MiniSession {
  if (!v || typeof v !== 'object') return false
  const s = v as MiniSession
  return (
    typeof s.series?.title === 'string' &&
    typeof s.chapter?.url === 'string' &&
    typeof s.chapter?.seriesUrl === 'string'
  )
}

function tellMain(channel: string, data?: unknown): void {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, data)
}

function loadMini(win: BrowserWindow): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    const u = new URL(process.env['ELECTRON_RENDERER_URL'])
    u.searchParams.set('mini', '1')
    void win.loadURL(u.toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { mini: '1' } })
  }
}

function openMini(session: MiniSession): void {
  miniSession = session
  if (miniWin && !miniWin.isDestroyed()) {
    miniWin.webContents.send('mini-session', session)
    if (miniWin.isMinimized()) miniWin.restore()
    miniWin.show()
    miniWin.focus()
    tellMain('mini-opened')
    return
  }
  const place = loadMiniPlace()
  miniPinned = place.onTop
  const win = new BrowserWindow({
    width: place.width,
    height: place.height,
    ...(place.x !== undefined && place.y !== undefined ? { x: place.x, y: place.y } : {}),
    minWidth: 280,
    minHeight: 420,
    show: false,
    frame: false,
    alwaysOnTop: true,
    title: 'Yomi Mini',
    backgroundColor: '#020202',
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      additionalArguments: ['--yomi-mini']
    }
  })
  miniWin = win
  win.setAlwaysOnTop(miniPinned, 'floating')
  // Windows gives a frameless window a few pixels more than asked for; that extra is taken off again when saving,
  // or the window would grow a little every time it opens
  const [gotW, gotH] = win.getSize()
  const extraW = Math.max(0, Math.min(40, gotW - place.width))
  const extraH = Math.max(0, Math.min(40, gotH - place.height))
  const placeNow = (): { x: number; y: number; width: number; height: number } => {
    const b = win.getBounds()
    return { ...b, width: b.width - extraW, height: b.height - extraH }
  }
  win.on('ready-to-show', () => {
    if (!win.isDestroyed()) win.show()
  })
  // its size, place and pin are remembered (mini-window.json)
  let placeTimer: NodeJS.Timeout | undefined
  const placeSoon = (): void => {
    if (placeTimer) clearTimeout(placeTimer)
    placeTimer = setTimeout(() => !win.isDestroyed() && saveMiniPlace(placeNow(), miniPinned), 600)
  }
  win.on('resize', placeSoon)
  win.on('move', placeSoon)
  miniSave = () => !win.isDestroyed() && saveMiniPlace(placeNow(), miniPinned)
  win.on('close', () => saveMiniPlace(placeNow(), miniPinned))
  win.on('closed', () => {
    if (placeTimer) clearTimeout(placeTimer)
    if (miniWin === win) miniWin = null
    if (miniWin === null) miniSave = null
    tellMain('mini-closed')
  })
  loadMini(win)
  tellMain('mini-opened')
}

const checking = new Map<string, Promise<void>>()

/**
 * Tests one site end to end like you would use it: its title list, a chapter list, a chapter's pages, one image.
 * Result is saved (site-health.json) and shown on the Sites screen.
 */
async function runSiteCheck(id: string): Promise<void> {
  const src = getSource(id)
  if (!src) return
  const steps: HealthStep[] = []
  const step = async (
    name: string,
    fn: () => Promise<{ status: HealthStep['status']; detail: string }>
  ): Promise<boolean> => {
    const t = Date.now()
    try {
      const r = await Promise.race([
        fn(),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('took longer than 60 s')), 60000)
        )
      ])
      steps.push({ name, status: r.status, detail: r.detail, ms: Date.now() - t })
      return r.status !== 'fail'
    } catch (e) {
      steps.push({
        name,
        status: 'fail',
        detail: (e instanceof Error ? e.message : String(e)).slice(0, 140),
        ms: Date.now() - t
      })
      return false
    }
  }
  let hits: ReturnType<typeof search>['hits'] = []
  let chapters: { title: string; url: string }[] = []
  let seriesUrl = ''
  let pages: string[] = []
  let fewPages = 0 // the newest chapters had only this many pages (judged with the image size below)
  let go = await step('Title list', async () => {
    hits = (await searchAsync('', [id], 'site', 0, 30)).hits
    if (hits.length === 0)
      return { status: 'fail', detail: 'No titles saved for this site. Try "Re-scan titles".' }
    const total = listSources().find((x) => x.id === id)?.count ?? hits.length
    return { status: 'ok', detail: total.toLocaleString() + ' titles saved' }
  })
  if (go)
    go = await step('Chapter list', async () => {
      let bestIncomplete = false
      // up to 3 series: some are short or new, so judge by the best one
      for (const h of hits.slice(0, 3)) {
        try {
          const d = await getSeries(id, h.entries[0].url)
          if (d.chapters.length > chapters.length) {
            chapters = d.chapters
            seriesUrl = h.entries[0].url
            bestIncomplete = !!d.incomplete
          }
          if (chapters.length >= 8 && !bestIncomplete) break
        } catch {
          /* try the next one */
        }
      }
      if (chapters.length === 0)
        return { status: 'fail', detail: 'No chapters found on the 3 series tried' }
      if (bestIncomplete)
        return {
          status: 'warn',
          detail: chapters.length + ' chapters, but the list looks cut short or has gaps'
        }
      return { status: 'ok', detail: chapters.length + ' chapters on the best of up to 3 series' }
    })
  if (go)
    go = await step('Chapter pages', async () => {
      const g = await grabChapterFast(chapters[0].url)
      pages = g.pages
      if (pages.length === 0) return { status: 'fail', detail: 'The newest chapter gave no pages' }
      if (pages.length < 4 && chapters[1]) {
        // a newest chapter can be short (an announcement, a teaser): the one before it tells more
        const g2 = await grabChapterFast(chapters[1].url).catch(() => null)
        if (g2 && g2.pages.length >= 4)
          return {
            status: 'ok',
            detail: g2.pages.length + ' pages in the chapter before the newest'
          }
      }
      // Few pages can still be a whole chapter: many sites cut a chapter into 2 or 3 very tall strips. The Image step
      // decides (a big first picture means long strips, so it's fine).
      if (pages.length < 4) fewPages = pages.length
      return { status: 'ok', detail: pages.length + ' pages in the newest chapter' }
    })
  if (go)
    await step('Image', async () => {
      const ses = session.fromPartition('persist:sources')
      ensureSession()
      refererHints.set(pages[0], new URL(seriesUrl).origin + '/')
      try {
        const r = await ses.fetch(pages[0])
        // (an encrypted picture is decrypted first, see sealed.ts; one that won't decrypt counts as not an image)
        let buf: Buffer = Buffer.from(await r.arrayBuffer())
        let type = (r.headers.get('content-type') ?? '').split(';')[0]
        try {
          ;({ buf, type } = unseal(pages[0], buf, type))
        } catch {
          type = 'undecryptable'
        }
        if (!r.ok || !type.startsWith('image/') || buf.byteLength < 5000)
          return {
            status: 'fail',
            detail:
              'First page did not download (HTTP ' + r.status + ', ' + (type || 'no type') + ')'
          }
        const kb = Math.round(buf.byteLength / 1024)
        // only a few small pages: the chapter may really be cut short
        if (fewPages && kb < 250)
          return {
            status: 'warn',
            detail: `Only ${fewPages} small pages in the newest chapters (first page ${kb} KB)`
          }
        return {
          status: 'ok',
          detail:
            'First page downloaded (' +
            kb +
            ' KB)' +
            (fewPages ? `: ${fewPages} long strips make up a chapter on this site` : '')
        }
      } finally {
        refererHints.delete(pages[0])
      }
    })
  const overall = steps.some((x) => x.status === 'fail')
    ? 'fail'
    : steps.some((x) => x.status === 'warn')
      ? 'warn'
      : 'ok'
  recordCheck(id, { at: Date.now(), overall, steps })
  recordCheckOutcome(id, overall, steps)
}

/**
 * A site added from its sitemap alone starts working right away. This finishes the job in the background: it works
 * out the site's list pages (for covers and titles), then restarts the scan with them.
 */
async function refineSource(id: string, emit: (p: CrawlProgress) => void): Promise<void> {
  try {
    const cur = getSource(id)
    if (!cur) return
    const full = await detectSource(cur.baseUrl) // the slower, complete detection
    // two scans of one site never run at once: let the sitemap import finish first
    while (listSources().find((s) => s.id === id)?.crawling)
      await new Promise((r) => setTimeout(r, 2000))
    addSource({ ...full, sitemaps: cur.sitemaps ?? full.sitemaps, needsRefine: false })
    if (full.maxPages > 0) void crawlSource(id, emit)
  } catch {
    // couldn't work out its list pages: the sitemap alone has to do
    const cur = getSource(id)
    if (cur) addSource({ ...cur, needsRefine: false })
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async () => {
  log('ready')
  // Set app user model id for windows
  // Its own taskbar entry and icon. (The toolkit's helper swaps in Electron's own program path while developing, which
  // makes Windows show Electron's atom icon instead of ours, so the id is set directly.)
  if (process.platform === 'win32') app.setAppUserModelId('com.yomi.reader')

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // IPC test
  ipcMain.on('ping', () => console.log('pong'))
  installImageProxy()

  const emit = (p: unknown): void => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('crawl-progress', p)
  }
  const wrap = async <T>(
    fn: () => Promise<T>
  ): Promise<{ ok: true; data: T } | { ok: false; error: string }> => {
    try {
      return { ok: true, data: await fn() }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  ipcMain.handle('catalog-trouble', () => catalogTrouble())
  ipcMain.handle('screen-crash', () => {
    const r = screenCrash
    screenCrash = null
    return r
  })
  ipcMain.handle('catalog-diagnose', () => catalogDiagnose())
  // The library still can't be read after a while: start Yomi over once (a fresh start has always read it fine).
  ipcMain.handle('restart-app', () => {
    const stamp = join(app.getPath('temp'), 'yomi-relaunch.txt')
    try {
      if (Date.now() - Number(readFileSync(stamp, 'utf8')) < 3 * 60 * 1000) return false // already tried a moment ago
    } catch {
      /* first time */
    }
    writeFileSync(stamp, String(Date.now()))
    log('library still unreadable: starting Yomi over')
    app.relaunch()
    leave('restarting')
    return true
  })
  ipcMain.on('client-log', (_e, m) => log('screen: ' + String(m).slice(0, 400)))
  ipcMain.handle('list-sources', () => {
    try {
      return listSources()
    } catch (e) {
      // never answer "no sites" for a failure: the screen shows "couldn't load, trying again" and asks once more
      dataLog(
        join(app.getPath('userData'), 'catalog.json'),
        'list-sources failed: ' + String((e as Error)?.stack ?? e)
      )
      throw e
    }
  })
  ipcMain.handle('add-site', (_e, url: string) =>
    wrap(async () => {
      setTimeout(() => void fillSiteLanguages(), 4000)
      let u = url.trim()
      if (!/^https?:\/\//i.test(u)) u = 'https://' + u
      new URL(u) // throws on garbage
      const def = await detectSource(
        u,
        (msg) => {
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send('detect-progress', msg)
        },
        { quick: true }
      )
      const info = addSource(def)
      void crawlSource(def.id, emit)
      if (def.needsRefine) void refineSource(def.id, emit)
      return info
    })
  )
  setDownloadEmitter((item) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('dl-progress', item)
  })
  ipcMain.handle('dl-enqueue', (_e, reqs: DownloadRequest[]) => enqueueDownloads(reqs))
  ipcMain.handle('dl-list', () => listDownloads())
  ipcMain.handle('dl-get', (_e, url: string) => getDownload(url))
  ipcMain.handle('dl-cancel', (_e, id: string) => cancelDownload(id))
  ipcMain.handle('dl-remove', (_e, id: string) => removeDownload(id))
  resumeDownloads()

  ipcMain.handle('progress-get', (_e, seriesUrl: string) => getProgress(seriesUrl))
  ipcMain.handle('progress-save', (_e, p: ProgressPatch) => {
    // a chapter counts for your stats the first time it is finished
    if (p.markRead && !(getProgress(p.seriesUrl)?.read ?? []).includes(p.markRead))
      statChapter({ seriesUrl: p.seriesUrl, title: p.title, chapterTitle: p.chapterTitle })
    saveProgress(p)
    // reading a series follows it (so you hear about its new chapters)
    autoFollow({
      seriesUrl: p.seriesUrl,
      sourceId: p.sourceId,
      title: p.title,
      cover: p.cover,
      coverReferer: p.coverReferer
    })
    if (p.markRead) {
      onChapterFinished({
        seriesUrl: p.seriesUrl,
        chapterUrl: p.markRead,
        chapterTitle: p.chapterTitle
      })
    }
  })
  // uploads a finished share card to the Yomi share service and returns its short link
  ipcMain.handle('share-create', async (_e, meta: Record<string, unknown>, image: Uint8Array) => {
    const form = new FormData()
    form.set('meta', JSON.stringify(meta))
    form.set('img', new Blob([image as BlobPart], { type: 'image/jpeg' }), 'card.jpg')
    const res = await fetch('https://yomi.yomi-reader.workers.dev/new', { method: 'POST', body: form, headers: { 'x-yomi': 'app' }, signal: AbortSignal.timeout(20000) })
    if (!res.ok) throw new Error('share failed ' + res.status)
    return String(((await res.json()) as { url: string }).url)
  })
  // the cover as bytes, for drawing the share card (a canvas can't read the mr-img:// pictures itself)
  ipcMain.handle('cover-bytes', async (_e, url: string, referer: string) => {
    const got = await coverBytes(String(url), referer ? String(referer) : undefined)
    return got ? { type: got.type, data: new Uint8Array(got.buf) } : null
  })
  ipcMain.handle('follow-list', () => listFollows())
  ipcMain.handle('follow-get', (_e, url: string) => getFollow(url))
  ipcMain.handle('follow-set', (_e, meta: FollowMeta, following: boolean) =>
    setFollow(meta, following)
  )
  ipcMain.handle('follow-dismiss', (_e, url: string) => dismissNew(url))
  ipcMain.handle('follow-category', (_e, url: string, category: FollowCategory) =>
    setCategory(url, category)
  )
  ipcMain.handle('follow-autodl', (_e, url: string, on: boolean | undefined) =>
    setSeriesAutoDownload(url, on)
  )
  ipcMain.handle('updates-check', () => checkAll(true))
  ipcMain.handle('updates-status', () => updateStatus())
  ipcMain.handle('updates-auto-download', (_e, on: boolean) => setAutoDownload(on))
  startUpdateScheduler()
  startGenreScheduler()
  startAutoUpdates()
  startAniListWorker()
  // A site that "Needs a look" is often fine (a series that opened short once, a site that cuts chapters into a few
  // long strips): a minute and a half after start, each site not marked fine is re-checked quietly, at most once a
  // day, so the Sites screen shows how it really is without you pressing Re-check.
  setTimeout(() => {
    void (async () => {
      for (const h of allHealth()) {
        const doubtful = !h.check || h.check.overall !== 'ok' || h.incomplete + h.failed > 0
        // (never Comix)
        if (!doubtful || /comix/i.test(h.sourceId) || !getSource(h.sourceId) || isOffline())
          continue
        // A source already out of rotation is retried by the light prober, not this full check.
        const avail = getSource(h.sourceId)?.availability
        if (avail === 'down' || avail === 'degraded') continue
        if (h.check && Date.now() - h.check.at < 24 * 3600 * 1000) continue
        if (checking.has(h.sourceId)) continue
        const job = runSiteCheck(h.sourceId).catch(() => undefined)
        checking.set(
          h.sourceId,
          job.finally(() => checking.delete(h.sourceId))
        )
        await job
      }
    })()
  }, 90_000).unref?.()
  // every site gets its language (English / Arabic) for the language switch on Discover
  setTimeout(() => void fillSiteLanguages(), 8000)
  // Down sources are probed in the background (not during a dev smoke run, which quits on its own).
  const smoke = Object.keys(process.env).some(
    (k) => k.startsWith('MR_') && k !== 'MR_DATADIR' && k !== 'MR_NOHUMAN'
  )
  if (!smoke) startSourceProber((id) => checking.has(id))
  ipcMain.handle('progress-recent', (_e, limit: number) => recentProgress(limit))
  ipcMain.handle('progress-hide', (_e, seriesUrl: string) => hideProgress(seriesUrl))
  ipcMain.handle('remove-site', (_e, id: string) => {
    removeSource(id)
    dropHealth(id)
  })
  ipcMain.handle('settings-get', () => getSettings())
  ipcMain.handle('settings-set', (_e, patch: Partial<AppSettings>) => {
    const out = setSettings(withoutTranslation(patch))
    if ('discord' in patch || 'discordDetails' in patch) presenceSettingsChanged()
    if ('language' in patch) translationSettingsChanged()
    return out
  })
  ipcMain.on('presence', (_e, p: PresenceInput) => {
    if (p && typeof p.screen === 'string') setPresence(p)
  })
  if (!smoke) startPresence()
  ipcMain.handle('anilist-status', () => anilistStatus())
  ipcMain.handle('anilist-set-client-id', (_e, id: string) => {
    setSettings({ anilistClientId: String(id ?? '').trim() })
    return anilistStatus()
  })
  ipcMain.handle('anilist-connect', (e) => connectAniList(BrowserWindow.fromWebContents(e.sender)))
  ipcMain.handle('anilist-disconnect', () => disconnectAniList())
  ipcMain.handle('anilist-search', (_e, title: string) => searchAniList(String(title ?? '')))
  ipcMain.handle('anilist-link', (_e, seriesUrl: string, media) =>
    linkAniList(String(seriesUrl ?? ''), media)
  )
  ipcMain.handle('anilist-unlink', (_e, seriesUrl: string) => unlinkAniList(String(seriesUrl ?? '')))
  ipcMain.handle('anilist-link-for', (_e, seriesUrl: string) => getAniListLink(String(seriesUrl ?? '')))
  ipcMain.handle('anilist-import', () => importProgressFromAniList())
  ipcMain.handle('page-bytes', (_e, src: string) => pageBytes(src))
  registerTranslation()
  setSourceSignal(onSourceSignal)
  ipcMain.handle('source-state', (_e, id: string) => sourceState(id))
  ipcMain.handle('source-failed', (_e, id: string, message: string) =>
    reportFailure(id, String(message ?? ''))
  )
  ipcMain.handle('fallback-sites', (_e, title: string, excludeIds: string[]) =>
    listFallbackSites(String(title ?? ''), Array.isArray(excludeIds) ? excludeIds.map(String) : [])
  )
  // Import a Mihon / Tachiyomi backup (asks for the file; progress goes to the window that asked)
  let mihonRunning = false
  ipcMain.handle('mihon-import', async (e) => {
    if (mihonRunning) throw new Error('An import is already running')
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
    const pick = await dialog.showOpenDialog(win as BrowserWindow, {
      title: mt('Choose a Mihon or Tachiyomi backup'),
      filters: [{ name: 'Mihon / Tachiyomi backup', extensions: ['tachibk', 'gz', 'proto'] }, { name: 'All files', extensions: ['*'] }],
      properties: ['openFile']
    })
    if (pick.canceled || pick.filePaths.length === 0) return null
    mihonRunning = true
    try {
      return await importMihonBackup(pick.filePaths[0], (p) => {
        if (!e.sender.isDestroyed()) e.sender.send('mihon-progress', p)
      })
    } finally {
      mihonRunning = false
    }
  })
  ipcMain.handle('stats-time', (_e, ms: number) => statTime(Number(ms)))
  ipcMain.handle('stats-get', () => readingStats())
  ipcMain.handle('recs-similar', (_e, title: string, seriesUrl?: string) =>
    similarTo(String(title ?? ''), seriesUrl ? String(seriesUrl) : undefined).catch(() => [])
  )
  // (`saved`: what was shown last, at once; see home.ts)
  ipcMain.handle('recs-because', (_e, saved?: boolean) =>
    saved ? savedBecause() : becauseYouRead(1).then(keepBecause, savedBecause)
  )
  ipcMain.handle('mal-info', (_e, title: string) => malInfo(String(title ?? '')).catch(() => null))
  ipcMain.handle('mal-top', (_e, kind: string, saved?: boolean) =>
    saved
      ? savedTop(String(kind))
      : malTop(String(kind) as Parameters<typeof malTop>[0]).then(
          (rows) => keepTop(String(kind), rows),
          () => savedTop(String(kind))
        )
  )
  ipcMain.handle('fill-gaps', (_e, title: string, sourceId: string, chapters: SeriesDetail['chapters']) =>
    fillGaps(String(title ?? ''), String(sourceId ?? ''), Array.isArray(chapters) ? chapters : []).catch(
      () => []
    )
  )
  ipcMain.handle('pin-site', (_e, title: string, sourceId: string) =>
    pinSite(String(title ?? ''), String(sourceId ?? ''))
  )
  ipcMain.handle('pinned-site', (_e, title: string) => pinnedSite(String(title ?? '')) ?? null)
  ipcMain.handle('unpin-site', (_e, title: string) => unpinSite(String(title ?? '')))
  ipcMain.handle(
    'series-story',
    (_e, title: string, url: string, sourceId: string, description: string, entries: unknown) =>
      storyFor(
        String(title ?? ''),
        String(url ?? ''),
        String(sourceId ?? ''),
        String(description ?? ''),
        Array.isArray(entries)
          ? entries.filter(
              (e): e is { sourceId: string; sourceName: string; url: string } =>
                !!e && typeof e.url === 'string' && typeof e.sourceId === 'string'
            )
          : []
      )
  )
  const siteEntries = (
    entries: unknown
  ): { sourceId: string; sourceName: string; url: string }[] =>
    Array.isArray(entries)
      ? entries.filter(
          (e): e is { sourceId: string; sourceName: string; url: string } =>
            !!e && typeof e.sourceId === 'string' && typeof e.url === 'string'
        )
      : []
  ipcMain.handle('series-start', (_e, title: string, entries: unknown, lang: string) =>
    seriesStart(String(title ?? ''), siteEntries(entries), String(lang ?? ''))
  )
  ipcMain.handle('better-site', (_e, entries: unknown, url: string, lang: string) =>
    isOffline()
      ? null
      : betterSite(siteEntries(entries), String(url ?? ''), String(lang ?? '')).catch(() => null)
  )
  ipcMain.handle('site-health', () => allHealth())
  ipcMain.handle('site-check', async (_e, id: string) => {
    // one check per site at a time: a second click joins the first
    if (!checking.has(id))
      checking.set(
        id,
        runSiteCheck(id).finally(() => checking.delete(id))
      )
    await checking.get(id)
    return healthOf(id)
  })
  // The daily site check (see siteWatch.ts): the same check, every site, once a day, waiting while you read.
  const tellWatch = (): void => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('watch-changed')
  }
  ipcMain.handle('watch-status', () => watchStatus())
  ipcMain.handle('watch-run', () => runWatch())
  // (dev runs leave it off; MR_WATCHTEST=1 turns it on to try it)
  if (!smoke || process.env['MR_WATCHTEST'])
    startSiteWatch({
      sites: () =>
        listSources()
          .filter((s) => !s.hidden && !isBlockedSource(s.id, s.baseUrl))
          .map((s) => ({ id: s.id, name: s.name })),
      check: async (id) => {
        if (!checking.has(id)) checking.set(id, runSiteCheck(id).finally(() => checking.delete(id)))
        await checking.get(id)
        return healthOf(id).check
      },
      rescan: (id) => crawlSource(id, emit),
      reading: () => screenNow() === 'reader',
      changed: tellWatch,
      broke: (names) => {
        if (!Notification.isSupported()) return
        new Notification({
          title:
            names.length === 1
              ? mt('{site} stopped working', { site: names[0] })
              : mt('{n} sites stopped working', { n: names.length }),
          body:
            (names.length > 1 ? names.slice(0, 4).join(', ') + '. ' : '') +
            mt('Yomi reads their series from your other sites meanwhile. Open Sites to see why.')
        }).show()
      }
    })
  ipcMain.handle('crawl', (_e, id: string) => void crawlSource(id, emit))
  ipcMain.handle('cancel-crawl', (_e, id: string) => cancelCrawl(id))
  ipcMain.handle('search-saved', (_e, sourceIds: string[], sort: string) =>
    savedGrid(sourceIds, sort)
  )
  ipcMain.handle(
    'search',
    async (
      _e,
      q: string,
      sourceIds: string[],
      sort: string,
      offset: number,
      limit: number,
      kind?: 'manga' | 'manhwa' | 'manhua',
      genre?: string
    ) => {
      const r = await searchAsync(q, sourceIds, sort, offset, limit, kind, genre)
      // Discover's first page is kept for the next start (other searches ask for fewer titles)
      if (!q && !offset && limit === 60 && !kind && !genre) keepGrid(sourceIds, sort, r)
      return r
    }
  )
  // Nothing the screens wait for may hang forever: give up with a clear message instead.
  const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
    Promise.race([
      p,
      new Promise<T>((_, rej) =>
        setTimeout(() => rej(new Error(`${what} took too long. Try again in a moment.`)), ms)
      )
    ])
  ipcMain.handle(
    'get-series',
    (_e, sourceId: string, url: string, mode?: 'auto' | 'check' | 'full') =>
      wrap(async () => {
        if (isOffline()) {
          const off = offlineSeries(url)
          if (off) return off
          throw new Error(
            'Offline mode is on and nothing from this series is saved on this computer.'
          )
        }
        try {
          // (long lists behind a "load more" button can take up to 3 minutes; the screen shows chapters as they arrive)
          const d = await withTimeout(
            openSeries(sourceId, url, mode),
            200000,
            'Loading the chapter list'
          )
          recordOpen(
            sourceId,
            d.chapters.length === 0 ? 'failed' : d.incomplete ? 'incomplete' : 'ok',
            d.chapters.length === 0 ? 'No chapters found' : undefined
          )
          return d
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          recordOpen(sourceId, 'failed', message)
          const kind = classifyFailure(message)
          if (kind !== 'none') commitFailure(sourceId, kind, message)
          const off = offlineSeries(url) // the site can't be reached: show what is saved
          if (off) return off
          throw e
        }
      })
  )
  ipcMain.handle('get-series-cached', (_e, url: string) => getSeriesCached(url))
  ipcMain.handle(
    'prefetch-series',
    (_e, title: string, entries: unknown, lang: string) => {
      // (from the site it would open from)
      const list = siteEntries(entries)
      const s = list.length > 0 ? seriesStart(String(title ?? ''), list, String(lang ?? '')) : null
      const e = s?.entries.find((x) => x.url === s.start)
      if (e) void prefetchSeries(e.sourceId, e.url)
    }
  )
  setSeriesPartialEmitter((d) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('series-partial', d)
  })
  ipcMain.handle('enrich', (_e, urls: string[]) => enrichEntries(urls))
  ipcMain.handle('download-get-concurrency', () => getConcurrency())
  ipcMain.handle('download-set-concurrency', (_e, n: number) => setConcurrency(n))
  ipcMain.handle('download-remove-many', (_e, ids: string[]) => removeDownloads(ids))
  ipcMain.on('window-control', (e, action: string) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w) return
    if (action === 'minimize') w.minimize()
    else if (action === 'maximize') w.isMaximized() ? w.unmaximize() : w.maximize()
    else if (action === 'close') w.close()
  })
  ipcMain.handle('mini-open', (_e, raw: unknown) => {
    if (!isMiniSession(raw)) throw new Error('Nothing to open in the mini reader')
    openMini(raw)
  })
  ipcMain.handle('mini-update', (_e, raw: unknown) => {
    if (isMiniSession(raw)) miniSession = raw
  })
  ipcMain.handle('mini-close', () => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.close()
  })
  ipcMain.handle('mini-get', () => miniSession)
  ipcMain.handle('mini-is', () => !!(miniWin && !miniWin.isDestroyed()))
  ipcMain.handle('mini-focus', () => {
    if (!miniWin || miniWin.isDestroyed()) return
    if (miniWin.isMinimized()) miniWin.restore()
    miniWin.show()
    miniWin.focus()
  })
  ipcMain.handle('mini-return', () => {
    const s = miniSession
    if (s) tellMain('mini-return', s)
    if (mainWin && !mainWin.isDestroyed()) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    }
    if (miniWin && !miniWin.isDestroyed()) miniWin.close()
  })
  ipcMain.handle('mini-pinned', () => miniPinned)
  ipcMain.handle('mini-pin', (_e, on: boolean) => {
    miniPinned = !!on
    if (miniWin && !miniWin.isDestroyed()) {
      miniWin.setAlwaysOnTop(miniPinned, 'floating')
      miniSave?.()
    }
    return miniPinned
  })
  ipcMain.handle('title-add', (_e, url: string) => wrap(() => addTitleByUrl(url)))
  ipcMain.handle('title-list', () => listAdded())
  ipcMain.handle('title-remove', (_e, url: string) => removeAdded(url))
  ipcMain.handle('title-import', (_e, list: AddedRec[]) => importAdded(list))
  ipcMain.handle('download-get-paused', () => isPaused())
  ipcMain.handle('download-set-paused', (_e, on: boolean) => setPaused(!!on))
  ipcMain.handle('offline-get', () => isOffline())
  ipcMain.handle('genre-status', () => ({ sites: genreScanStatus(), progress: genreProgress() }))
  ipcMain.handle('genre-scan-now', (_e, id: string) => scanGenresNow(id))
  ipcMain.handle('genre-jobs', () => genreJobs())
  ipcMain.handle('offline-set', (_e, on: boolean) => setOffline(!!on))
  ipcMain.handle('download-export-cbz', async (_e, ids: string[]) => {
    const r = await dialog.showOpenDialog({
      title: mt('Choose a folder for the .cbz files'),
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || r.filePaths.length === 0) return null
    const out = await exportCbz(ids, r.filePaths[0])
    void shell.openPath(r.filePaths[0])
    return out
  })
  ipcMain.handle('prefetch-chapter', (_e, url: string, light?: boolean) =>
    light ? prefetchLight(url) : prefetchChapter(url)
  )

  ipcMain.handle('grab-chapter', async (_e, url: string) => {
    // chapter opens are timed per site, for the speed dots and for picking the fastest site
    const t = Date.now()
    const site = /^https?:/i.test(url) && !isOffline() ? sourceForHost(url)?.id : undefined
    try {
      const data = await withTimeout(grabChapterFast(url), 60000, 'Opening the chapter')
      // (an answer in under 150 ms came from the cache, not the site: it says nothing about the site's speed)
      if (site && Date.now() - t > 150) recordOpenSpeed(site, Date.now() - t)
      return { ok: true as const, data }
    } catch (err) {
      if (site) recordOpenSpeed(site, Math.max(15000, Date.now() - t)) // a failed open counts as a very slow one
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  if (process.env['MR_PROBE']) {
    probeLinks(process.env['MR_PROBE'])
      .then((r) =>
        console.log(
          'PROBE_RESULT ' +
            JSON.stringify({
              title: r.title,
              status: r.status,
              n: r.links.length,
              links: r.links.slice(0, 400)
            })
        )
      )
      .catch((e) => console.log('PROBE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_CRAWL=<site url>[,maxPages] detects the site, crawls a few pages, prints a summary.
  if (process.env['MR_CRAWL']) {
    const [site, max] = process.env['MR_CRAWL'].split(',')
    ;(async () => {
      warmUp() // like the real app, which keeps a spare window ready
      await new Promise((r) => setTimeout(r, 2500))
      const tDetect = Date.now()
      const def = await detectSource(site)
      console.log(
        'DETECTED ' +
          JSON.stringify({
            detectMs: Date.now() - tDetect,
            tpl: def.listTemplate,
            lists: def.listTemplates?.length ?? 1,
            maxPages: def.maxPages,
            sitemaps: def.sitemaps?.length ?? 0
          })
      )
      def.maxPages = Number(max || 3)
      def.id = 'smoke-' + def.id
      addSource(def)
      let last = 0
      const t0 = Date.now()
      await crawlSource(def.id, (p) => (last = p.found))
      const crawlMs = Date.now() - t0
      const r = search('', [def.id], 'site', 0, 3)
      const sample = r.hits.map((h) => ({
        t: h.title.slice(0, 40),
        c: h.cover.slice(-70),
        u: h.entries[0].url
      }))
      console.log(
        'CRAWL_RESULT ' +
          JSON.stringify({
            site: def.name,
            tpl: def.listTemplate,
            re: def.seriesRe,
            pages: def.maxPages,
            found: last,
            crawlMs,
            mode: process.env['MR_FORCE_MODE'] ?? 'auto',
            sample
          })
      )
      if (process.env['MR_CRAWL_ENRICH']) {
        // titles that came from a sitemap (URL-derived): fill in the real ones from the pages
        const all = search('', [def.id], 'az', 0, 5000).hits
        const slugOnes = all.filter((h) => !h.cover).slice(0, 4)
        const before = slugOnes.map((h) => h.title)
        const got = await enrichEntries(slugOnes.map((h) => h.entries[0].url))
        console.log(
          'ENRICH ' +
            JSON.stringify({
              asked: slugOnes.length,
              before,
              after: got.map((g) => ({ t: g.title, cover: g.cover.slice(-40) }))
            })
        )
      }
      if (process.env['MR_CRAWL_SERIES'] && r.hits[0]) {
        const seriesUrl = /^https?:/.test(process.env['MR_CRAWL_SERIES'])
          ? process.env['MR_CRAWL_SERIES']
          : r.hits[0].entries[0].url
        const t1 = Date.now()
        setSeriesPartialEmitter((p) =>
          console.log(
            'PARTIAL ' + JSON.stringify({ atMs: Date.now() - t1, chapters: p.chapters.length })
          )
        )
        const d = await getSeries(def.id, seriesUrl)
        const seriesMs = Date.now() - t1
        console.log(
          'SERIES_RESULT ' +
            JSON.stringify({
              seriesMs,
              title: d.title.slice(0, 40),
              n: d.chapters.length,
              order: d.chapters
                .map((c) => c.title.replace(/chapter\s*/i, ''))
                .slice(0, 30)
                .join(','),
              alts: d.chapters.filter((c) => c.alts).length
            })
        )
      }
      removeSource(def.id)
    })()
      .catch((e) => console.log('CRAWL_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_CHTEST=<site url>,<series url> times each way of reading that series' newest chapter on its own
  // (plain HTTP, light window, full browser), to see which one is slow or stuck.
  if (process.env['MR_CHTEST']) {
    ;(async () => {
      const [site, seriesUrl] = process.env['MR_CHTEST']!.split(',')
      const { grabChapter, grabChapterLight } = await import('./grabber')
      const { parseChapterImages } = await import('../core/staticParse')
      warmUp()
      const def = await detectSource(site)
      def.id = 'ch-test'
      def.maxPages = 0
      addSource(def)
      const d = await getSeries(def.id, seriesUrl)
      const ch = d.chapters[0]?.url
      console.log('CHTEST chapters ' + d.chapters.length + ' newest ' + ch)
      if (!ch) return
      const time = async (name: string, fn: () => Promise<string[]>): Promise<void> => {
        const t0 = Date.now()
        try {
          const pages = await Promise.race([
            fn(),
            new Promise<string[]>((_, rej) => setTimeout(() => rej(new Error('still going after 120 s')), 120000))
          ])
          console.log(`CHTEST ${name} ${Date.now() - t0}ms ${pages.length} pages ${pages.slice(0, 2).join(' ')}`)
        } catch (e) {
          console.log(`CHTEST ${name} ${Date.now() - t0}ms ERROR ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      await time('http', async () => {
        const r = await fetchHtml(ch)
        return r.status === 200 ? parseChapterImages(r.html, ch).pages : Promise.reject(new Error('status ' + r.status))
      })
      await time('light', async () => (await grabChapterLight(ch)).pages)
      await time('browser', async () => (await grabChapter(ch)).pages)
    })()
      .catch((e) => console.log('CHTEST_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_FTEST=<image url>,<referer> tries several ways of fetching an image.
  if (process.env['MR_FTEST']) {
    ;(async () => {
      const [img, ref] = process.env['MR_FTEST']!.split(',')
      const ses = session.fromPartition('persist:sources')
      const tryIt = async (name: string, fn: () => Promise<Response>): Promise<void> => {
        try {
          const r = await fn()
          const b = await r.arrayBuffer()
          console.log(
            'FTEST ' +
              name +
              ' -> ' +
              r.status +
              ' ' +
              r.headers.get('content-type') +
              ' ' +
              b.byteLength
          )
        } catch (e) {
          console.log('FTEST ' + name + ' -> ERR ' + (e instanceof Error ? e.message : String(e)))
        }
      }
      await tryIt('plain', () => ses.fetch(img))
      await tryIt('referer-header', () => ses.fetch(img, { headers: { Referer: ref } }))
      await tryIt('referer+origin', () =>
        ses.fetch(img, { headers: { Referer: ref, Origin: new URL(ref).origin } })
      )
      await tryIt('referrer-option', () =>
        ses.fetch(img, { referrer: ref, referrerPolicy: 'unsafe-url' })
      )
      await tryIt('net.fetch+session', () =>
        net.fetch(img, { headers: { Referer: ref }, session: ses } as RequestInit)
      )
    })().finally(() => app.quit())
    return
  }

  // Dev helper: MR_DLPAR=<n>,<url>,<url>... sets "download n chapters at once", queues all the chapters together and
  // prints how long until every one is done (and the most that ran at the same time).
  if (process.env['MR_DLPAR']) {
    ;(async () => {
      const [n, ...urls] = process.env['MR_DLPAR']!.split(',')
      setConcurrency(Number(n))
      const origin = new URL(urls[0]).origin + '/'
      const t0 = Date.now()
      enqueueDownloads(
        urls.map((u, i) => ({
          chapterUrl: u,
          chapterTitle: 'par' + i,
          seriesUrl: origin + 'x',
          seriesTitle: 'par',
          sourceId: 't',
          referer: origin
        }))
      )
      let peak = 0
      for (;;) {
        const list = listDownloads().filter((i) => urls.includes(i.id))
        peak = Math.max(peak, list.filter((i) => i.status === 'downloading').length)
        if (
          list.every((i) => i.status === 'done' || i.status === 'error') ||
          Date.now() - t0 > 280000
        ) {
          console.log(
            'DLPAR ' +
              JSON.stringify({
                limit: Number(n),
                chapters: urls.length,
                secs: Math.round((Date.now() - t0) / 100) / 10,
                peak,
                done: list.filter((i) => i.status === 'done').length,
                errors: list.filter((i) => i.status === 'error').map((i) => i.error)
              })
          )
          break
        }
        await new Promise((r) => setTimeout(r, 200))
      }
      const tr = Date.now()
      let ticks = 0
      const iv = setInterval(() => ticks++, 10) // counts how often the app got to run while the delete was going on
      await removeDownloads(urls)
      clearInterval(iv)
      console.log(
        'DLDEL ' +
          JSON.stringify({
            ms: Date.now() - tr,
            ticks,
            left: listDownloads().filter((i) => urls.includes(i.id)).length
          })
      )
      // downloading the same chapter again after deleting it must work
      enqueueDownloads([
        {
          chapterUrl: urls[0],
          chapterTitle: 'again',
          seriesUrl: origin + 'x',
          seriesTitle: 'par',
          sourceId: 't',
          referer: origin
        }
      ])
      for (let k = 0; k < 150; k++) {
        const it = listDownloads().find((i) => i.id === urls[0])
        if (it && (it.status === 'done' || it.status === 'error')) break
        await new Promise((r) => setTimeout(r, 200))
      }
      console.log('DLAGAIN ' + listDownloads().find((i) => i.id === urls[0])?.status)
      await removeDownloads([urls[0]])
    })()
      .catch((e) => console.log('DLPAR_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_DLTEST=<chapter url>,<chapter url>… downloads each, verifies files on disk, then deletes them.
  if (process.env['MR_DLTEST']) {
    ;(async () => {
      const { statSync } = await import('fs')
      const { join } = await import('path')
      const { downloadsRoot } = await import('./downloads')
      for (const url of process.env['MR_DLTEST']!.split(',')) {
        const origin = new URL(url).origin + '/'
        enqueueDownloads([
          {
            chapterUrl: url,
            chapterTitle: 'test',
            seriesUrl: origin + 'x',
            seriesTitle: 'test',
            sourceId: 't',
            referer: origin
          }
        ])
        let it = listDownloads().find((i) => i.id === url)!
        const t0 = Date.now()
        while (it.status === 'queued' || it.status === 'downloading') {
          if (Date.now() - t0 > 240000) break
          await new Promise((r) => setTimeout(r, 1000))
          it = listDownloads().find((i) => i.id === url)!
        }
        let onDisk = 0
        let bytes = 0
        for (const f of it.files) {
          try {
            bytes += statSync(join(downloadsRoot(), it.dir, f)).size
            onDisk++
          } catch {
            /* missing */
          }
        }
        console.log(
          'DLTEST ' +
            JSON.stringify({
              url: url.slice(-50),
              status: it.status,
              error: it.error,
              pages: it.total,
              files: it.files.length,
              onDisk,
              kb: Math.round(bytes / 1024),
              first: it.files[0],
              viaGet: !!getDownload(url)
            })
        )
        // The reader loads pages through the mr-img:// scheme: check local serving, the traversal guard and the remote proxy.
        const probe = async (label: string, u: string): Promise<void> => {
          try {
            const r = await net.fetch(u)
            const b = await r.arrayBuffer()
            console.log(
              'SERVE ' +
                label +
                ' -> ' +
                r.status +
                ' ' +
                (r.headers.get('content-type') ?? '') +
                ' ' +
                b.byteLength
            )
          } catch (e) {
            console.log(
              'SERVE ' + label + ' -> ERR ' + (e instanceof Error ? e.message : String(e))
            )
          }
        }
        if (it.files[0]) {
          await probe(
            'local',
            `mr-img://local/?f=${encodeURIComponent(it.dir + '/' + it.files[0])}`
          )
          await probe('traversal', `mr-img://local/?f=${encodeURIComponent('../downloads.json')}`)
        }
        if (url.includes('mangafreak')) {
          const img =
            'https://images.mangafreak.me/mangas/one_piece/one_piece_1198/one_piece_1198_1.jpg'
          await probe(
            'remote-proxy',
            `mr-img://img/?u=${encodeURIComponent(img)}&r=${encodeURIComponent(origin)}`
          )
        }
        removeDownload(url)
      }
    })()
      .catch((e) => console.log('DLTEST_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_PTEST=1 exercises the progress store (save, mark read, reload from disk).
  if (process.env['MR_PTEST']) {
    const base = {
      seriesUrl: 'test://series',
      sourceId: 't',
      title: 'T',
      cover: '',
      coverReferer: '',
      chapterUrl: 'test://c2',
      chapterTitle: 'Chapter 2',
      pos: 0.4
    }
    saveProgress({
      ...base,
      chapterUrl: 'test://c1',
      chapterTitle: 'Chapter 1',
      pos: 1,
      markRead: 'test://c1'
    })
    saveProgress(base)
    flushProgress()
    const got = getProgress('test://series')
    const ok =
      got &&
      got.chapterUrl === 'test://c2' &&
      got.pos === 0.4 &&
      got.read.length === 1 &&
      got.read[0] === 'test://c1'
    console.log(
      'PTEST ' +
        (ok ? 'PASS' : 'FAIL') +
        ' ' +
        JSON.stringify(got) +
        ' recent=' +
        recentProgress(5).length
    )
    app.quit()
    return
  }

  // Dev helper: MR_FAKECHECK=<url> runs the app's own check window on a page and prints how it ended (passed / closed /
  // fake) and where the window ended up. MR_FAKECLIP=<text> puts text on the clipboard 2 s in, the way a fake check
  // page would on a click (the clipboard is put back afterwards).
  if (process.env['MR_FAKECHECK']) {
    ;(async () => {
      const { clipboard } = await import('electron')
      const before = await clipboard.readText().catch(() => '')
      const plant = process.env['MR_FAKECLIP']
      if (plant) setTimeout(() => void clipboard.writeText(plant), 2000)
      const started = Date.now()
      const how = await waitForHuman(process.env['MR_FAKECHECK']!)
      const after = await clipboard.readText().catch(() => '')
      console.log(`FAKECHECK ${how} after ${Math.round((Date.now() - started) / 1000)}s clipboard=${JSON.stringify(after)}`)
      await clipboard.writeText(before)
      app.quit()
    })()
    return
  }

  // Dev helper: MR_HUMANLOOK=<url>,<folder> opens the "verify you are human" window the way the app does and records
  // what it shows (screenshots, console, refused requests) for 40 s. It never clicks anything: the check is a person's.
  if (process.env['MR_HUMANLOOK']) {
    ;(async () => {
      const [u, dir] = process.env['MR_HUMANLOOK']!.split(',')
      const { writeFileSync } = await import('fs')
      const { join: pjoin } = await import('path')
      // MR_HUMANPLAIN=1: a fresh session with none of Yomi's hooks (to tell a site problem from a Yomi one)
      const plain = process.env['MR_HUMANPLAIN']
      const partition = plain ? 'persist:cftest-' + Date.now() : 'persist:sources'
      if (!plain) ensureSession()
      const win = new BrowserWindow({
        width: 980,
        height: 760,
        show: true,
        autoHideMenuBar: true,
        webPreferences: { partition, sandbox: true, contextIsolation: true }
      })
      const ses = win.webContents.session
      if (!plain) ses.webRequest.onCompleted((d) => {
        if (d.webContentsId === win.webContents.id && d.statusCode >= 400)
          console.log(`HUMAN status ${d.statusCode} ${d.url.slice(0, 160)}`)
      })
      if (!plain) ses.webRequest.onErrorOccurred((d) => {
        if (d.webContentsId === win.webContents.id) console.log(`HUMAN error ${d.error} ${d.url.slice(0, 160)}`)
      })
      if (!plain) ses.webRequest.onSendHeaders((d) => {
        if (d.webContentsId !== win.webContents.id || d.resourceType !== 'mainFrame') return
        const h = { ...d.requestHeaders }
        if (h['Cookie']) h['Cookie'] = h['Cookie'].replace(/=[^;]*/g, '=…')
        console.log('HUMAN sent ' + d.method + ' ' + d.url.slice(0, 80) + ' ' + JSON.stringify(h))
      })
      win.webContents.on('console-message', (_e, level, message) =>
        console.log(`HUMAN console[${level}] ${message.slice(0, 300)}`)
      )
      win.webContents.on('did-navigate', (_e, nav) => console.log('HUMAN navigate ' + nav))
      void win.loadURL(u).catch((e) => console.log('HUMAN load ' + String(e)))
      const t0 = Date.now()
      for (const at of [3, 8, 15, 25, 40]) {
        await new Promise((r) => setTimeout(r, Math.max(0, at * 1000 - (Date.now() - t0))))
        if (win.isDestroyed()) break
        try {
          const img = await win.webContents.capturePage()
          writeFileSync(pjoin(dir, `human-${at}s.png`), img.toPNG())
        } catch (e) {
          console.log('HUMAN capture ' + String(e))
        }
        const info = await win.webContents
          .executeJavaScript(
            `JSON.stringify({ title: document.title, webdriver: navigator.webdriver, chrome: typeof window.chrome === 'object' ? Object.keys(window.chrome) : String(typeof window.chrome), plugins: navigator.plugins.length, pdf: navigator.pdfViewerEnabled, langs: navigator.languages, notif: typeof Notification !== 'undefined' ? Notification.permission : 'none', webgl: (() => { try { const g = document.createElement('canvas').getContext('webgl'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL) } catch (x) { return String(x) } })(), text: document.body ? document.body.innerText.slice(0, 120) : '' })`
          )
          .catch((e) => String(e))
        console.log(`HUMAN at ${at}s ${info}`)
      }
      const cookies = await ses.cookies.get({ url: u })
      console.log('HUMAN cookies ' + cookies.map((c) => c.name).join(','))
      if (!win.isDestroyed()) win.destroy()
    })()
      .catch((e) => console.log('HUMAN_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_HTMLDUMP=<url>,<file> saves the page's HTML as the hidden browser has it (for sites that refuse plain
  // requests), plus the address it ended up on.
  if (process.env['MR_HTMLDUMP']) {
    ;(async () => {
      const [u, file] = process.env['MR_HTMLDUMP']!.split(',')
      const { writeFileSync } = await import('fs')
      const win = hiddenWindow({ light: true })
      try {
        await loadPage(win, u)
        await new Promise((r) => setTimeout(r, 2500))
        // a site's own "checking your browser" stop (Batcave's /_c?t=…) moves on by itself: wait for that
        const checking = (): boolean =>
          /\/_c\?|just a moment/i.test(win.webContents.getURL() + ' ' + win.webContents.getTitle())
        for (let i = 0; i < 50 && checking(); i++) await new Promise((r) => setTimeout(r, 500))
        const html: string = await win.webContents.executeJavaScript('document.documentElement.outerHTML')
        writeFileSync(file, html)
        console.log('HTMLDUMP ' + html.length + ' ' + win.webContents.getURL())
      } finally {
        if (!win.isDestroyed()) win.destroy()
      }
    })()
      .catch((e) => console.log('HTMLDUMP_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_DUMP=<url> prints the page's visible text, button labels and network JSON calls.
  if (process.env['MR_DUMP']) {
    ;(async () => {
      const win = hiddenWindow()
      const calls: string[] = []
      win.webContents.session.webRequest.onCompleted((d) => {
        if (
          /api|json|graphql|chapter/i.test(d.url) &&
          !/\.(png|jpe?g|webp|css|js|woff2?)(\?|$)/i.test(d.url)
        )
          calls.push(d.statusCode + ' ' + d.method + ' ' + d.url)
      })
      await loadPage(win, process.env['MR_DUMP']!)
      await new Promise((r) => setTimeout(r, 5000))
      const info = await win.webContents.executeJavaScript(`({
        text: document.body.innerText.slice(0, 2500),
        buttons: [...document.querySelectorAll('button, [role=tab], select, [role=button]')].map(b => (b.textContent||'').trim().slice(0,40)).filter(Boolean).slice(0, 40),
        chapterLinks: document.querySelectorAll('a[href*="chapter-detail"]').length
      })`)
      console.log('DUMP_RESULT ' + JSON.stringify({ info, calls: calls.slice(0, 30) }))
      win.destroy()
    })()
      .catch((e) => console.log('DUMP_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_UPDTEST=<site url>,<series url> simulates a new chapter appearing and runs the update check.
  if (process.env['MR_UPDTEST']) {
    ;(async () => {
      const [site, seriesUrl] = process.env['MR_UPDTEST']!.split(',')
      const def = await detectSource(site)
      def.id = 'smoke-upd'
      addSource(def)
      const meta = {
        seriesUrl,
        sourceId: def.id,
        title: 'Test series',
        cover: '',
        coverReferer: site
      }
      const log = (k: string, v: unknown): void => console.log('UPD ' + k + ' ' + JSON.stringify(v))
      setAutoDownload(false) // don't download anything during the test
      setFollow(meta, true) // no cached list yet, so the first check only records a baseline
      await checkAll(true)
      log('after-baseline', { unread: getFollow(seriesUrl)?.unread })
      debugForget(seriesUrl, 2) // pretend the newest 2 chapters were never seen
      await checkAll(true)
      const f = getFollow(seriesUrl)
      log('after-forget', { unread: f?.unread, titles: f?.unreadChapters.map((c) => c.title) })
      await checkAll(true) // nothing changed: must not announce them twice
      log('repeat-check', { unread: getFollow(seriesUrl)?.unread })
      dismissNew(seriesUrl)
      log('after-dismiss', { unread: getFollow(seriesUrl)?.unread })
      setFollow(meta, false)
      log('after-unfollow', { following: listFollows().some((x) => x.seriesUrl === seriesUrl) })
      removeSource(def.id)
    })()
      .catch((e) => console.log('UPD_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_SEARCHBENCH=1 times loading the catalog and a set of searches (use MR_DATADIR=bench with a copy of
  // the real catalog.json in %TEMP%\manga-reader-devtestbench).
  if (process.env['MR_SEARCHBENCH']) {
    ;(async () => {
      const t0 = Date.now()
      const sources = listSources()
      const loadMs = Date.now() - t0
      console.log(
        'BENCH_LOAD ' + JSON.stringify({ loadMs, sources: sources.length, ...debugSaveCost() })
      )
      const all: string[] = []
      const time = (
        label: string,
        q: string,
        ids: string[],
        sort: 'site' | 'az',
        offset: number
      ): void => {
        const t = Date.now()
        const r = search(q, ids, sort, offset, 60)
        console.log(
          'BENCH_SEARCH ' +
            JSON.stringify({ label, ms: Date.now() - t, total: r.total, returned: r.hits.length })
        )
      }
      time('all sites, empty query, page 1', '', all, 'site', 0)
      time('all sites, empty query, page 50', '', all, 'site', 3000)
      time('all sites, A-Z, page 1', '', all, 'az', 0)
      time('all sites, "a" (1 letter)', 'a', all, 'site', 0)
      time('all sites, "one piece"', 'one piece', all, 'site', 0)
      time('all sites, "zzzzq" (no match)', 'zzzzq', all, 'site', 0)
      time('one site, empty query', '', [sources[0].id], 'site', 0)
      time(
        '2 sites, "love"',
        'love',
        sources.slice(0, 2).map((s) => s.id),
        'site',
        0
      )
      time('all sites, empty query, page 1 AGAIN', '', all, 'site', 0)
    })()
      .catch((e) => console.log('BENCH_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_ANCH=<series url> loads the page, scrolls it, and reports which links look like chapters.
  if (process.env['MR_ANCH']) {
    ;(async () => {
      const w = hiddenWindow({ light: !process.env['MR_ANCH_FULL'] })
      w.webContents.on('console-message', (_e, level, m) => {
        if (process.env['MR_ANCH_CLICK'] && level >= 2)
          console.log('ANCH_CONSOLE ' + m.slice(0, 200))
      })
      await loadPage(w, process.env['MR_ANCH']!)
      const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      await sleepMs(2500)
      const probe = `(() => {
        const as = [...document.querySelectorAll('a[href]')];
        const txt = (a) => (a.innerText || a.textContent || '').trim().replace(/\\s+/g, ' ');
        const chap = as.filter((a) => /^(chapter|chap\\.?|ch\\.?|episode|ep\\.?)\\s*\\d/i.test(txt(a)));
        const slug = location.pathname.split('/').filter(Boolean).pop() || '';
        return { total: as.length, byText: chap.length, sample: chap.slice(0, 3).map((a) => txt(a).slice(0, 30) + ' -> ' + a.getAttribute('href')), underSlug: as.filter((a) => a.href.includes(slug) && /chapter/i.test(a.href)).length, height: document.documentElement.scrollHeight };
      })()`
      const before = await w.webContents.executeJavaScript(probe)
      // which elements scroll on their own (a chapter list inside a scrollable box)? what do the buttons say?
      const boxes = await w.webContents.executeJavaScript(
        `[...document.querySelectorAll('div,ul,section')].filter((e) => e.scrollHeight > e.clientHeight + 40 && ['auto','scroll'].includes(getComputedStyle(e).overflowY) && e.querySelectorAll('a[href]').length > 10).slice(0, 4).map((e) => e.tagName + '.' + String(e.className).slice(0, 40) + ' links=' + e.querySelectorAll('a[href]').length + ' h=' + e.scrollHeight)`
      )
      const btns = await w.webContents.executeJavaScript(
        `[...document.querySelectorAll('button,[role=button]')].map((b) => (b.textContent || '').trim().slice(0, 24)).filter(Boolean).slice(0, 25).join(' | ')`
      )
      console.log('ANCH_BOXES ' + JSON.stringify({ boxes, btns }))
      const nets: string[] = []
      w.webContents.session.webRequest.onCompleted((d) => {
        if (/\/api\//.test(d.url))
          nets.push(d.statusCode + ' ' + d.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 90))
      })
      if (process.env['MR_ANCH_CLICK']) {
        // press the "load more" button and list every request the page makes in response
        const all: string[] = []
        w.webContents.session.webRequest.onCompleted((d) =>
          all.push(d.statusCode + ' ' + d.method + ' ' + d.url.slice(0, 110))
        )
        w.webContents.session.webRequest.onErrorOccurred((d) =>
          all.push('ERR ' + d.error + ' ' + d.url.slice(0, 110))
        )
        const msg = await w.webContents.executeJavaScript(
          `(async () => { window.__l = []; const of = window.fetch; window.fetch = function () { window.__l.push('fetch ' + arguments[0]); return of.apply(this, arguments).then((r) => { window.__l.push('->' + r.status + ' ' + r.url); r.clone().text().then((t) => window.__l.push('BODY ' + t.slice(0, 300))); return r }, (e) => { window.__l.push('ERR ' + e); throw e }) }; window.addEventListener('error', (e) => window.__l.push('jserr ' + e.message)); [...document.querySelectorAll('[role=tab],button')].filter((x) => /^chapters?\b/i.test(x.textContent.trim())).forEach((x) => x.click()); await new Promise((r) => setTimeout(r, 800)); const bs = [...document.querySelectorAll('button')].filter((x) => /load more/i.test(x.textContent)); window.__l.push('buttons=' + bs.length + ' sizes=' + bs.map((x) => x.getBoundingClientRect().width).join(',')); const b = bs.find((x) => x.getBoundingClientRect().width > 0) || bs[0]; const n0 = document.querySelectorAll('a[href]').length; if (!b) return 'no button'; b.click(); await new Promise((r) => setTimeout(r, 3000)); const bb = document.querySelector('.detail-load-chapters'); window.__l.push('items2=' + document.querySelectorAll('.chapter-item').length + ' ' + (document.querySelector('.loaded-count')||{}).innerText); window.__l.push('react=' + (bb ? Object.keys(bb).filter((k) => k.startsWith('__react')).join(',') : 'nobtn') + ' scripts=' + [...document.scripts].filter((x) => x.src.includes('_next')).length + ' next=' + typeof window.next + ' ua=' + navigator.userAgent); return 'items=' + document.querySelectorAll('.chapter-item').length + ' links ' + n0 + ' -> ' + document.querySelectorAll('a[href]').length + ' LOG ' + window.__l.join(' ; ') + ' busy=' + document.querySelector('#detail-chapter-list')?.getAttribute('aria-busy') })()`
        )
        {
          const r = await w.webContents.executeJavaScript(
            `(() => { const b = [...document.querySelectorAll('button')].find((x) => /load more/i.test(x.textContent)); if (!b) return null; b.scrollIntoView({block:'center'}); const q = b.getBoundingClientRect(); return { x: Math.round(q.x + q.width / 2), y: Math.round(q.y + q.height / 2), vis: document.visibilityState, hasFocus: document.hasFocus() } })()`
          )
          if (r) {
            w.webContents.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y })
            w.webContents.sendInputEvent({
              type: 'mouseDown',
              x: r.x,
              y: r.y,
              button: 'left',
              clickCount: 1
            })
            w.webContents.sendInputEvent({
              type: 'mouseUp',
              x: r.x,
              y: r.y,
              button: 'left',
              clickCount: 1
            })
            await new Promise((res) => setTimeout(res, 2500))
            console.log(
              'ANCH_REAL ' +
                JSON.stringify(r) +
                ' chapters now ' +
                (await w.webContents.executeJavaScript(
                  `document.querySelectorAll('a[href*=chapter]').length`
                ))
            )
          }
        }
        console.log('ANCH_CLICK ' + msg + ' ' + JSON.stringify(all))
      }
      await w.webContents.executeJavaScript(
        `[...document.querySelectorAll('div,ul,section')].filter((e) => e.scrollHeight > e.clientHeight + 40 && ['auto','scroll'].includes(getComputedStyle(e).overflowY)).forEach((e) => { e.scrollTop = e.scrollHeight })`
      )
      await sleepMs(1800)
      console.log('ANCH_NET_AFTER_INNER_SCROLL ' + JSON.stringify(nets))
      for (let i = 0; i < 12; i++) {
        await w.webContents.executeJavaScript('window.scrollBy(0, 900)')
        await sleepMs(350)
      }
      await sleepMs(1000)
      const after = await w.webContents.executeJavaScript(probe)
      console.log('ANCH ' + JSON.stringify({ before, afterScroll: after }))
      w.destroy()
    })()
      .catch((e) => console.log('ANCH_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_SITEPIPE=<json file of {name,url}> runs the WHOLE chain on each site, one at a time:
  // detect -> title list -> chapter list -> chapter pages -> first page image. One line per site.
  if (process.env['MR_SITEPIPE']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      const { readFileSync } = await import('fs')
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const list = JSON.parse(
        readFileSync(process.env['MR_SITEPIPE']!, 'utf8').replace(/^﻿/, '')
      ) as { name: string; url: string }[]
      for (const it of list) {
        const o: Record<string, unknown> = { name: it.name, url: it.url }
        // Each site gets its own id: with one shared id, titles left over from the site before (or from the last run)
        // were tested in this site's name.
        const pipeId = 'pipe-' + Date.now().toString(36)
        const t0 = Date.now()
        const lap = (k: string): void => {
          o[k] = Date.now() - t0
        }
        const run = async (): Promise<void> => {
          const def = await detectSource(it.url)
          lap('detectMs')
          o.listTemplate = def.maxPages > 1 ? 'paged' : def.maxPages === 1 ? 'single page' : 'none'
          o.sitemap = def.sitemaps?.length ?? 0
          def.id = pipeId
          if (def.sitemaps && def.sitemaps.length > 1) def.sitemaps = def.sitemaps.slice(0, 1) // keep the test light
          def.maxPages = Math.min(def.maxPages, 2)
          addSource(def)
          await crawlSource(def.id, () => undefined)
          const host = (u: string): string => new URL(u).hostname.replace(/^www\./, '')
          const hits = search('', [def.id], 'site', 0, 60).hits.filter(
            (h) => host(h.entries[0].url) === host(def.baseUrl)
          )
          o.titles = hits.length
          o.withCovers = hits.filter((h) => h.cover).length
          lap('listMs')
          if (hits.length === 0) throw new Error('no titles found')
          // Read up to 6 titles and keep the one with the most chapters. A site only counts as fully working if that
          // list is substantial (8+) and does not look cut short (e.g. 2 chapters when the newest is Chapter 66).
          let chapters: { title: string; url: string }[] = []
          let seriesUrl = ''
          let incomplete = false
          let tried = 0
          for (const h of process.env['MR_PIPESERIES']
            ? ([{ entries: [{ url: process.env['MR_PIPESERIES'] }] }] as typeof hits)
            : hits.slice(0, 6)) {
            try {
              const d = await getSeries(def.id, h.entries[0].url)
              tried++
              if (process.env['MR_PIPEDEBUG'])
                console.log(
                  'PIPETRY',
                  h.entries[0].url,
                  d.chapters.length,
                  !!d.incomplete,
                  d.chapters
                    .slice(0, 3)
                    .map((c) => c.title)
                    .join(' / '),
                  '...',
                  d.chapters
                    .slice(-3)
                    .map((c) => c.title)
                    .join(' / ')
                )
              if (d.chapters.length > chapters.length) {
                chapters = d.chapters
                seriesUrl = h.entries[0].url
                incomplete = !!d.incomplete
              }
              if (chapters.length >= 8 && !incomplete) break
            } catch (e) {
              o.seriesError = (e instanceof Error ? e.message : String(e)).slice(0, 80)
            }
          }
          o.chapters = chapters.length
          o.incomplete = incomplete
          o.seriesTried = tried
          lap('chaptersMs')
          if (chapters.length === 0) throw new Error('no chapters found')
          // A site that sells its newest chapters (they open later for free): read the newest one that is open.
          let g = { pages: [] as string[] }
          for (let k = 0; k < Math.min(chapters.length, 8); k++) {
            try {
              g = await grabChapterFast(chapters[k].url)
              if (k > 0) o.lockedNewest = k
              break
            } catch (e) {
              if (!/locked on the site|needs an account/.test(e instanceof Error ? e.message : '')) throw e
            }
          }
          if (process.env['MR_PIPEDEBUG'])
            console.log(
              'PIPECH',
              chapters[0].url,
              g.pages.length,
              g.pages.slice(0, 2).join(' '),
              g.pages.slice(-2).join(' ')
            )
          o.pages = g.pages.length
          lap('pagesMs')
          if (g.pages.length === 0) throw new Error('no pages found in the newest chapter')
          const ses = session.fromPartition('persist:sources')
          ensureSession()
          refererHints.set(g.pages[0], new URL(seriesUrl).origin + '/')
          const r = await ses.fetch(g.pages[0])
          const pic = unseal(g.pages[0], Buffer.from(await r.arrayBuffer()), (r.headers.get('content-type') ?? '').split(';')[0])
          const buf = pic.buf
          refererHints.delete(g.pages[0])
          o.imageStatus = r.status
          o.imageKb = Math.round(buf.byteLength / 1024)
          o.imageType = pic.type
          lap('imageMs')
          // the same picture the way the reader gets it: through Yomi's image server (mr-img://)
          const shown = await net.fetch(
            `mr-img://img/?u=${encodeURIComponent(g.pages[0])}&r=${encodeURIComponent(new URL(seriesUrl).origin + '/')}`
          )
          o.readerImage = shown.ok ? (shown.headers.get('content-type') ?? '') : 'HTTP ' + shown.status
          await shown.arrayBuffer().catch(() => null)
          const imageOk =
            r.ok &&
            String(o.imageType).startsWith('image/') &&
            buf.byteLength > 5000 &&
            String(o.readerImage).startsWith('image/')
          const solid =
            chapters.length >= 8 && !incomplete && g.pages.length >= 4 && g.pages.length <= 80
          o.result = !imageOk ? 'IMAGE-FAILED' : solid ? 'WORKS' : 'CHECK' // CHECK: passes, but the numbers look thin or odd

          // Updates, not just the first import. (1) New chapters: follow the series, pretend its newest 2 chapters were
          // never seen, and the update check must announce exactly those.
          const meta = { seriesUrl, sourceId: def.id, title: 'Test', cover: '', coverReferer: it.url }
          setAutoDownload(false)
          setFollow(meta, true)
          await checkAll(true)
          debugForget(seriesUrl, 2)
          await checkAll(true)
          o.newChapters = getFollow(seriesUrl)?.unread ?? 0
          setFollow(meta, false)
          // (2) New titles: a rescan reads the list from page 1 and stops at the first page with nothing new, so the
          // list must show the newest first. A sitemap is re-read in full each time and covers an A-Z list.
          o.tpl = def.listTemplate
          const slugOf = (h: string): string =>
            decodeURIComponent(h.replace(/\/$/, '').split('/').pop() ?? '').toLowerCase()
          const orderOf = (slugs: string[]): string => {
            const sorted = slugs.length >= 8 && slugs.every((x, i) => i === 0 || slugs[i - 1] <= x)
            return slugs.length < 8 ? 'unknown' : sorted ? 'a-z' : 'newest-first'
          }
          try {
            const first = await fetchHtml(def.listTemplate.replace('{n}', '1'), 15000)
            const sre = new RegExp(def.seriesRe)
            const slugs = [
              ...new Set(
                [...first.html.matchAll(/href=["']([^"']+)["']/g)]
                  .map((m) => m[1])
                  .filter((h) => sre.test(h))
                  .map(slugOf)
              )
            ]
            o.listOrder = orderOf(slugs)
          } catch {
            o.listOrder = 'unknown'
          }
          // A list drawn by the page's script shows little in the plain copy: judge the order from the list as Yomi
          // read it (page 1 first; only without a sitemap, which would come first).
          if (o.listOrder === 'unknown' && !def.sitemaps?.length)
            o.listOrder = orderOf(debugSeriesOrder(def.id).slice(0, 30).map(slugOf))
          // a "latest updates" page lists the newest first by what it is
          if (o.listOrder !== 'a-z' && /\/(latest|updates?|recent|new)(?:[/?-]|$)/i.test(def.listTemplate))
            o.listOrder = 'newest-first'
          // (a data feed is read in full on every rescan, like a sitemap)
          o.newTitles =
            o.listOrder === 'newest-first' ||
            (def.sitemaps?.length ?? 0) > 0 ||
            !!def.api ||
            // a list on one page is read whole on every rescan, whatever its order
            !def.listTemplate.includes('{n}')
              ? 'ok'
              : 'AT-RISK'
          if (o.result === 'WORKS' && (o.newChapters !== 2 || o.newTitles !== 'ok')) o.result = 'UPDATES-FAILED'
        }
        try {
          await Promise.race([
            run(),
            new Promise((_, rej) =>
              setTimeout(() => rej(new Error('timed out after 200 s')), 200000)
            )
          ])
        } catch (e) {
          o.result = 'FAILED'
          o.error = (e instanceof Error ? e.message : String(e)).slice(0, 110)
        }
        try {
          removeSource(pipeId)
        } catch {
          /* nothing to remove */
        }
        console.log('PIPE ' + JSON.stringify(o))
        if (process.env['MR_PIPEOUT']) {
          const { appendFileSync } = await import('fs')
          appendFileSync(process.env['MR_PIPEOUT'], 'PIPE ' + JSON.stringify(o) + '\n') // written at once, not at the end
        }
      }
    })()
      .catch((e) => console.log('PIPE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_FEEDDETECT=<url>,<url>,… says whether each site has a data feed (and how long the lookup took).
  if (process.env['MR_FEEDDETECT']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      const { detectFeedApi } = await import('./feedapi')
      for (const u of process.env['MR_FEEDDETECT']!.split(',')) {
        const t = Date.now()
        const r = await detectFeedApi(new URL(u).origin).catch((e) => 'ERR ' + e)
        console.log(
          'FD ' +
            JSON.stringify({
              site: u,
              ms: Date.now() - t,
              feed: r && typeof r === 'object' ? r.base : r
            })
        )
      }
    })().finally(() => app.quit())
    return
  }

  // Dev helper: MR_UITEST=<folder for pictures> tries the newer features on the data folder's library (fill missing
  // chapters, recommendations, stats) and takes pictures of their screens in a hidden window.
  if (process.env['MR_UITEST']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      const out = process.env['MR_UITEST']!
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      // 1. fill missing chapters on your followed / read series
      const cands = [...listFollows().map((f) => ({ url: f.seriesUrl, id: f.sourceId, title: f.title })), ...recentProgress(30).map((p) => ({ url: p.seriesUrl, id: p.sourceId, title: p.title }))]
      let tried = 0
      for (const c of cands) {
        const d = getSeriesCached(c.url)
        if (!d || d.chapters.length < 2) continue
        const others = await listFallbackSites(c.title, [c.id])
        if (others.length === 0) continue
        tried++
        const t0 = Date.now()
        const fills = await fillGaps(c.title, c.id, d.chapters)
        console.log('UT fill ' + JSON.stringify({ title: c.title, site: c.id, own: d.chapters.length, others: others.map((o) => o.sourceId), fills: fills.length, sample: fills.slice(0, 4).map((f) => f.title + ' <- ' + f.fillName), ms: Date.now() - t0 }))
        if (tried >= 8) break
      }
      console.log('UT fill tried ' + tried + ' of ' + cands.length)
      // 2. recommendations
      const t1 = Date.now()
      const rows = await becauseYouRead(2)
      console.log('UT because ' + JSON.stringify({ ms: Date.now() - t1, rows: rows.map((r) => ({ from: r.title, n: r.hits.length, first: r.hits.slice(0, 5).map((h) => h.title) })) }))
      // 3. stats (test folder only)
      statChapter({ seriesUrl: cands[0]?.url ?? 'x', title: cands[0]?.title ?? 'Test', chapterTitle: 'Chapter 1' })
      statTime(25 * 60000)
      console.log('UT stats ' + JSON.stringify(readingStats()).slice(0, 300))
      // 4. pictures of the screens, in a window that is never shown
      const w = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false } })
      if (is.dev && process.env['ELECTRON_RENDERER_URL']) await w.loadURL(process.env['ELECTRON_RENDERER_URL'])
      else await w.loadFile(join(__dirname, '../renderer/index.html'))
      await wait(6000)
      const js = (code: string): Promise<unknown> => w.webContents.executeJavaScript(code).catch((e) => 'ERR ' + e)
      const shot = async (name: string): Promise<void> => {
        await wait(1500)
        const img = await w.webContents.capturePage()
        writeFileSync(join(out, name + '.png'), img.toPNG())
        console.log('UT shot ' + name)
      }
      await shot('1-discover')
      await js(`[...document.querySelectorAll('.navitem')].find(b => b.textContent.includes('Stats')).click()`)
      await wait(2500)
      await shot('2-stats')
      await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))`)
      await wait(400)
      await js(`(() => { const i = document.querySelector('.qo-field input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'solo'); i.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
      await shot('3-quickopen')
      console.log('UT quickopen ' + (await js(`JSON.stringify([...document.querySelectorAll('.qo-item')].slice(0, 8).map(b => b.innerText.replace(/\\n/g, ' | ')))`)))
      await js(`document.querySelector('.qo-item.on')?.click()`)
      await wait(5000)
      await js(`document.querySelector('.similar')?.scrollIntoView()`)
      await shot('4-series')
      console.log('UT series ' + (await js(`JSON.stringify({ title: document.querySelector('.series h2')?.textContent, similar: [...document.querySelectorAll('.similar .name')].map(n => n.textContent).slice(0, 8), filled: document.querySelectorAll('.filltag').length, chapters: document.querySelectorAll('.chapter').length })`)))
      await js(`[...document.querySelectorAll('.navitem')].find(b => b.textContent.includes('Settings')).click()`)
      await wait(800)
      await js(`[...document.querySelectorAll('.setting h2')].find(h => h.textContent.includes('Mihon'))?.scrollIntoView()`)
      await shot('5-settings-import')
      w.destroy()
    })()
      .catch((e) => console.log('UT_ERROR ' + (e instanceof Error ? e.stack : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_E2E=<folder> runs a Mihon import of a small made-up backup (real titles from the data folder plus
  // one that doesn't exist), then opens a series with a filled-in chapter in a hidden window and reads that chapter.
  if (process.env['MR_E2E']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      const out = process.env['MR_E2E']!
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      // --- Mihon import ---
      const vi = (n: bigint): number[] => {
        const o: number[] = []
        let v = BigInt.asUintN(64, n)
        do {
          let b = Number(v & 0x7fn)
          v >>= 7n
          if (v) b |= 0x80
          o.push(b)
        } while (v)
        return o
      }
      const k = (no: number, w: number): number[] => vi(BigInt((no << 3) | w))
      const I = (no: number, n: number): number[] => [...k(no, 0), ...vi(BigInt(n))]
      const S = (no: number, s: string): number[] => {
        const b = [...Buffer.from(s, 'utf8')]
        return [...k(no, 2), ...vi(BigInt(b.length)), ...b]
      }
      const M = (no: number, body: number[]): number[] => [...k(no, 2), ...vi(BigInt(body.length)), ...body]
      const F = (no: number, f: number): number[] => {
        const b = Buffer.alloc(4)
        b.writeFloatLE(f)
        return [...k(no, 5), ...b]
      }
      const follows = listFollows().filter((f) => f.following)
      const withProgress = recentProgress(50).find((p) => (numberOfTitle(p.chapterTitle) ?? 0) > 5)
      const pickA = follows.filter((f) => f.seriesUrl !== withProgress?.seriesUrl).slice(0, 2)
      const books = [
        ...pickA.map((f, i) => ({ title: f.title, cat: i === 0 ? 1 : 0 })),
        ...(withProgress ? [{ title: withProgress.title, cat: 0 }] : []),
        { title: 'Totally Made Up Series 12345', cat: 0 }
      ]
      // a series nobody follows yet (to see a new follow on the right shelf)
      const fresh = search('', [], 'sites', 0, 40).hits.find((h) => !getFollow(h.entries[0].url) && !getProgress(h.entries[0].url))
      if (fresh) books.push({ title: fresh.title, cat: 1 })
      const before = Object.fromEntries(books.map((b) => [b.title, null as unknown]))
      if (withProgress) before[withProgress.title] = { chapter: withProgress.chapterTitle, read: withProgress.read.length }
      for (const f of pickA) before[f.title] = { ...(before[f.title] as object), shelf: f.category ?? 'reading' }
      const chapters = [1, 2, 3].map((n) => M(16, [...S(1, '/c/' + n), ...S(2, 'Chapter ' + n), ...I(4, 1), ...F(9, n)]))
      const backup = [
        ...books.flatMap((b) => M(1, [...I(1, 7), ...S(2, '/m/' + b.title), ...S(3, b.title), ...chapters.flat(), ...I(17, b.cat), ...I(100, 1)])),
        ...M(2, [...S(1, 'Reading'), ...I(2, 0)]),
        ...M(2, [...S(1, 'Plan to read'), ...I(2, 1)]),
        ...M(101, [...S(1, 'Some Source'), ...I(2, 7)])
      ]
      const file = join(out, 'test.tachibk')
      writeFileSync(file, gzipSync(Buffer.from(backup)))
      let broadcasts = 0
      const probe = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false } })
      await probe.loadURL('about:blank')
      const origSend = probe.webContents.send.bind(probe.webContents)
      probe.webContents.send = (ch: string, ...a: unknown[]) => {
        if (ch === 'updates-changed') broadcasts++
        origSend(ch, ...a)
      }
      const t0 = Date.now()
      const res = process.env['MR_E2E_SKIPIMPORT'] ? null : await importMihonBackup(file, () => undefined)
      console.log('E2E import ' + JSON.stringify({ ms: Date.now() - t0, res, broadcasts }))
      for (const b of books) {
        const hit = search(b.title, [], 'az', 0, 5).hits.find((h) => h.title === b.title)
        const url = hit?.entries.map((e) => e.url).find((u) => getFollow(u)) ?? hit?.entries[0]?.url
        const f = url ? getFollow(url) : null
        const p = url ? getProgress(url) : null
        console.log('E2E book ' + JSON.stringify({ title: b.title, cat: b.cat, following: f?.following, shelf: f?.category ?? 'reading', progress: p ? { chapter: p.chapterTitle, read: p.read.length } : null, before: before[b.title] }))
      }
      // (the probe window stays open until the end: closing the last window would quit the app)
      // --- a filled-in chapter, end to end in the screen ---
      const w = new BrowserWindow({ width: 1366, height: 860, show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false } })
      if (is.dev && process.env['ELECTRON_RENDERER_URL']) await w.loadURL(process.env['ELECTRON_RENDERER_URL'])
      else
        for (let tries = 0; tries < 3; tries++) {
          const ok = await w.loadFile(join(__dirname, '../renderer/index.html')).then(() => true, (e) => (console.log('E2E load retry ' + String(e)), false))
          if (ok) break
          await wait(1500)
        }
      await wait(6000)
      const js = (code: string): Promise<unknown> => w.webContents.executeJavaScript(code).catch((e) => 'ERR ' + String(e))
      const shot = async (name: string): Promise<void> => {
        await wait(1200)
        writeFileSync(join(out, name + '.png'), (await w.capturePage()).toPNG())
      }
      await shot('e2e-0-nav')
      const target = process.env['MR_E2E_SERIES'] ?? 'Overgeared'
      const site = process.env['MR_E2E_SITE'] ?? 'Azora'
      await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true }))`)
      await wait(300)
      await js(`(() => { const i = document.querySelector('.qo-field input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(target)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
      await wait(1500)
      await js(`[...document.querySelectorAll('.qo-item')].find(b => b.querySelector('.qo-label').textContent.trim() === ${JSON.stringify(target)})?.click()`)
      await wait(4000)
      await js(`[...document.querySelectorAll('.srcs button')].find(b => b.textContent.includes(${JSON.stringify(site)}))?.click()`)
      let tags = 0
      for (let i = 0; i < 45 && tags === 0; i++) {
        await wait(1000)
        tags = Number(await js(`document.querySelectorAll('.filltag').length`)) || 0
      }
      console.log('E2E series ' + (await js(`JSON.stringify({ title: document.querySelector('.series h2')?.textContent, site: document.querySelector('.srcs button.on')?.textContent, chapters: document.querySelectorAll('.chapter').length, filled: [...document.querySelectorAll('.filltag')].map(t => t.closest('.chapter').textContent.trim()), resume: document.querySelector('.resume .primary')?.textContent })`)))
      await js(`document.querySelector('.filltag')?.scrollIntoView({ block: 'center' })`)
      await shot('e2e-1-series')
      await js(`document.querySelector('.filltag')?.closest('.chapter')?.click()`)
      let loaded = 0
      for (let i = 0; i < 40 && loaded === 0; i++) {
        await wait(1000)
        loaded = Number(await js(`[...document.querySelectorAll('img.page')].filter(i => i.naturalWidth > 0).length`)) || 0
      }
      await wait(2000)
      console.log('E2E reader ' + (await js(`JSON.stringify({ header: document.querySelector('.rtitle span')?.textContent, pages: document.querySelectorAll('img.page').length, loaded: [...document.querySelectorAll('img.page')].filter(i => i.naturalWidth > 0).length, error: document.querySelector('.readerview .error')?.textContent ?? null })`)))
      await shot('e2e-2-reader')
      w.destroy()
      probe.destroy()
    })()
      .catch((e) => console.log('E2E_ERROR ' + (e instanceof Error ? e.stack : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_FEEDTEST=<site url>[,<series url to open>] adds the site like "Add a site" does, reads its whole title
  // list, and reports titles / genres / types, then opens a series (and its first chapter) to check the feed reader.
  if (process.env['MR_FEEDTEST']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      warmUp()
      const [site, openUrl] = process.env['MR_FEEDTEST']!.split(',')
      const def = await detectSource(site, undefined, { quick: true })
      console.log('FT detected ' + JSON.stringify({ id: def.id, api: def.api }))
      def.id = 'feed-test'
      addSource(def)
      const t0 = Date.now()
      await crawlSource(def.id, () => undefined)
      const r = search('', [def.id], 'az', 0, 5)
      console.log(
        'FT crawl ' +
          JSON.stringify({
            ms: Date.now() - t0,
            total: r.total,
            counts: r.counts,
            genres: (r.genres ?? []).slice(0, 8),
            noGenre: r.noGenre,
            status: genreScanStatus()[def.id]
          })
      )
      const url = openUrl || r.hits[0].entries[0].url
      for (const newest of [false, true]) {
        const t1 = Date.now()
        const d = await getSeries(def.id, url, newest)
        console.log(
          'FT series ' +
            JSON.stringify({
              newestOnly: newest,
              ms: Date.now() - t1,
              title: d.title,
              type: d.type,
              status: d.status,
              genres: d.genres?.length,
              n: d.chapters.length,
              first: d.chapters[0]?.title,
              last: d.chapters[d.chapters.length - 1]?.title
            })
        )
        if (!newest) {
          const t2 = Date.now()
          const g = await grabChapterFast(d.chapters[d.chapters.length - 1].url)
          console.log(
            'FT chapter ' +
              JSON.stringify({
                ms: Date.now() - t2,
                title: g.title,
                pages: g.pages.length,
                p1: g.pages[0]
              })
          )
        }
      }
    })()
      .catch((e) => console.log('FT_ERROR ' + (e instanceof Error ? e.stack : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_HEALTHCHECK=<site id,site id,…> runs the Sites screen's Re-check on each site and opens the series
  // you follow / read there, printing whether each chapter list looks cut short (and its first / last chapters).
  if (process.env['MR_HEALTHCHECK']) {
    ;(async () => {
      process.env['MR_NOHUMAN'] = '1'
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      for (const id of process.env['MR_HEALTHCHECK']!.split(',')) {
        await runSiteCheck(id)
        console.log('HC ' + JSON.stringify({ id, check: healthOf(id).check }))
        const mine = listFollows()
          .filter((f) => f.sourceId === id)
          .slice(0, 8)
        for (const f of mine) {
          try {
            const d = await getSeries(id, f.seriesUrl)
            const t = d.chapters.map((c) => c.title)
            console.log(
              'HS ' +
                JSON.stringify({
                  id,
                  title: f.title,
                  n: t.length,
                  incomplete: !!d.incomplete,
                  newest: t[0],
                  oldest: t[t.length - 1]
                })
            )
          } catch (e) {
            console.log(
              'HS ' + JSON.stringify({ id, title: f.title, error: String(e).slice(0, 100) })
            )
          }
        }
      }
    })()
      .catch((e) => console.log('HC_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_SITECHECK=<json file of {name,url}> runs the cheap checks on each site (loads? human check? robots?
  // sitemap?) and prints one line per site.
  if (process.env['MR_SITECHECK']) {
    ;(async () => {
      const { readFileSync } = await import('fs')
      const { fetchHtml } = await import('./http')
      const { robotsAllows } = await import('./robots')
      const { discoverSitemap } = await import('./sitemap')
      const list = JSON.parse(
        readFileSync(process.env['MR_SITECHECK']!, 'utf8').replace(/^﻿/, '')
      ) as { name: string; url: string }[]
      const queue = [...list]
      const worker = async (): Promise<void> => {
        for (;;) {
          const it = queue.shift()
          if (!it) return
          const t0 = Date.now()
          const o: Record<string, unknown> = { name: it.name, url: it.url }
          try {
            const r = await fetchHtml(it.url, 12000)
            o.status = r.status
            o.bytes = r.html.length
            o.challenge =
              /just a moment|security verification|attention required|cf-browser-verification|enable javascript and cookies|ddos-guard|checking your browser|verify you are human/i.test(
                r.html.slice(0, 4000)
              )
            o.title = (r.html.match(/<title>([^<]*)/i)?.[1] ?? '').trim().slice(0, 50)
            const origin = new URL(r.finalUrl).origin
            o.final = origin
            o.robotsOk = await robotsAllows(origin + '/')
            const plan = o.challenge ? null : await discoverSitemap(origin).catch(() => null)
            o.sitemapFiles = plan ? plan.files.length : 0
          } catch (e) {
            o.error = (e instanceof Error ? e.message : String(e)).slice(0, 70)
          }
          o.ms = Date.now() - t0
          console.log('SC1 ' + JSON.stringify(o))
        }
      }
      await Promise.all([worker(), worker(), worker(), worker()])
    })()
      .catch((e) => console.log('SC1_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_MOELIST=<everythingmoe section url> reads each entry page and prints the real site address.
  if (process.env['MR_MOELIST']) {
    ;(async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      const first = hiddenWindow()
      await loadPage(first, process.env['MR_MOELIST']!)
      await sleepMs(4000)
      const items: string[] = await first.webContents.executeJavaScript(
        `[...new Set([...document.querySelectorAll('a[href^="/s/"]')].map(a => a.getAttribute('href')))]`
      )
      first.destroy()
      console.log('MOE_COUNT ' + items.length)
      const queue = [...items]
      const skip =
        /(discord|twitter|x\.com|reddit|github|patreon|ko-fi|facebook|instagram|youtube|telegram|everythingmoe|t\.me)/i
      const worker = async (): Promise<void> => {
        const w = hiddenWindow()
        try {
          for (;;) {
            const path = queue.shift()
            if (!path) return
            try {
              await loadPage(w, 'https://everythingmoe.com' + path, 20000)
              await sleepMs(1500)
              const r: { title: string; links: string[] } = await w.webContents.executeJavaScript(
                `({ title: document.title, links: [...document.querySelectorAll('a[href^="http"]')].map(a => a.href) })`
              )
              const links = [...new Set(r.links.filter((l) => !skip.test(new URL(l).hostname)))]
              console.log(
                'MOE ' +
                  JSON.stringify({
                    slug: path.replace('/s/', ''),
                    title: r.title.replace(/\s*[-|].*$/, ''),
                    url: links[0] ?? '',
                    more: links.slice(1, 3)
                  })
              )
            } catch (e) {
              console.log(
                'MOE ' +
                  JSON.stringify({ slug: path, error: e instanceof Error ? e.message : String(e) })
              )
            }
            await sleepMs(400)
          }
        } finally {
          if (!w.isDestroyed()) w.destroy()
        }
      }
      await Promise.all([worker(), worker()])
    })()
      .catch((e) => console.log('MOE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_HEALTHTEST=<site url> adds the site, runs the Sites "Re-check" on it and prints the result.
  // Dev helper: MR_LOCKTEST=1 reads the catalog while another program holds it busy, then again a bit later.
  if (process.env['MR_LOCKTEST']) {
    void (async () => {
      const t0 = Date.now()
      console.log(
        'LOCK first ' + listSources().length + ' sites after ' + (Date.now() - t0) + ' ms'
      )
      await new Promise((r) => setTimeout(r, 12000))
      console.log('LOCK later ' + listSources().length + ' sites')
    })().finally(() => app.quit())
    return
  }
  // Dev helper: MR_GENREJOB=<site id>,<seconds> runs that site's real genre job for a while and prints its progress.
  if (process.env['MR_GENREJOB']) {
    void (async () => {
      warmUp()
      const [id, secs] = process.env['MR_GENREJOB']!.split(',')
      const src = getSource(id)!
      const before = catalogUrls(id).length
      const job = runGenreJob(src)
      const show = (): void => {
        const j = genreJobs().find((x) => x.id === id)
        console.log(
          'JOB ' +
            JSON.stringify({
              ...j,
              etaMin: j?.etaMs ? Math.round(j.etaMs / 60000) : null,
              catalog: catalogUrls(id).length,
              before
            })
        )
      }
      const timer = setInterval(show, 15000)
      await Promise.race([job, new Promise((r) => setTimeout(r, Number(secs) * 1000))])
      cancelGenreScan(id)
      clearInterval(timer)
      show()
    })().finally(() => setTimeout(() => app.quit(), 3000))
    return
  }
  // Dev helper: MR_CHECKALL=1 runs the full site check (titles, chapter list, pages, image) on every site in the catalog.
  if (process.env['MR_CHECKALL']) {
    void (async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      for (const s of listSources()) {
        try {
          await runSiteCheck(s.id)
          const h = healthOf(s.id)
          let lang = ''
          try {
            const r = await fetchHtml(getSource(s.id)!.baseUrl, 15000)
            lang =
              (r.html.match(/<html[^>]*lang=["']?([a-zA-Z-]+)/i)?.[1] ?? '') +
              (/[؀-ۿ]{20,}/.test(r.html) ? ' arabic-text' : '')
          } catch {
            /* no language */
          }
          console.log(
            'CHECK ' +
              JSON.stringify({
                id: s.id,
                name: s.name,
                titles: s.count,
                overall: h?.check?.overall,
                lang,
                steps: h?.check?.steps.map(
                  (x) => x.name + ':' + x.status + ' ' + x.detail.slice(0, 60)
                )
              })
          )
        } catch (e) {
          console.log('CHECK ' + JSON.stringify({ id: s.id, error: String(e) }))
        }
      }
    })().finally(() => app.quit())
    return
  }
  if (process.env['MR_HEALTHTEST']) {
    void (async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const def = await detectSource(process.env['MR_HEALTHTEST']!)
      def.id = 'health-test'
      if (def.sitemaps && def.sitemaps.length > 1) def.sitemaps = def.sitemaps.slice(0, 1)
      def.maxPages = Math.min(def.maxPages, 2)
      addSource(def)
      await crawlSource(def.id, () => undefined)
      await runSiteCheck(def.id)
      console.log('HEALTH ' + JSON.stringify(healthOf(def.id)))
    })()
      .catch((e) => console.log('HEALTH_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }
  // Dev helper: MR_ADDTITLE=<title page url> adds that one title and prints what was saved.
  if (process.env['MR_ADDTITLE']) {
    ;(async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const r = await addTitleByUrl(process.env['MR_ADDTITLE']!)
      const hits = search(r.title.split(' ')[0], [], 'site', 0, 5).hits
      console.log(
        'ADDTITLE ' +
          JSON.stringify({
            ...r,
            foundInSearch: hits.some((h) => h.entries.some((e) => e.url === r.url))
          })
      )
    })()
      .catch((e) => console.log('ADDTITLE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }
  // Dev helper: MR_GENRETEST=<site id>,<site id>...;<genres>;<pages> reads a few genre pages of each site (nothing is
  // saved) and reports what it found and how many of the site's catalog titles it matched.
  if (process.env['MR_GENRETEST']) {
    ;(async () => {
      warmUp()
      const [ids, ng, np] = process.env['MR_GENRETEST']!.split(';')
      for (const id of ids.split(',')) {
        const src = getSource(id)
        if (!src) {
          console.log('GENRETEST ' + id + ' unknown site')
          continue
        }
        const t = Date.now()
        try {
          const found = await discoverGenres(src)
          const r = await scanSiteGenres(src, {
            maxGenres: Number(ng || 3),
            maxPages: Number(np || 3),
            save: !!process.env['MR_GENRESAVE']
          })
          const known = new Set(catalogUrls(id).map(urlKey))
          const all = new Set<string>()
          // (the report keeps keys only for the top-tagged; count matches from a fresh run of the keys)
          console.log(
            'GENRETEST ' +
              JSON.stringify({
                id,
                discovered: found.length,
                sample: found
                  .slice(0, 8)
                  .map((g) => g.name + (g.type ? '(type)' : '') + ' ' + g.url),
                genres: r.genres,
                titles: r.titles,
                pages: r.pages,
                top: r.topTagged,
                catalog: known.size,
                secs: Math.round((Date.now() - t) / 1000)
              })
          )
          const matched = r.matchKeys.filter((k) => known.has(k)).length
          all.add('x')
          console.log('GENRETEST_MATCH ' + JSON.stringify({ id, matched, of: r.matchKeys.length }))
          if (process.env['MR_GENRESAVE']) {
            const res = search('', [id], 'site', 0, 1, undefined, 'Action')
            console.log(
              'GENRESEARCH ' +
                JSON.stringify({
                  action: res.total,
                  genres: res.genres?.slice(0, 8),
                  byGenreFirst: search('', [id], 'genre', 0, 3).hits.map((h) => h.title)
                })
            )
          }
        } catch (e) {
          console.log('GENRETEST ' + id + ' error ' + (e instanceof Error ? e.message : String(e)))
        }
      }
    })()
      .catch((e) => console.log('GENRETEST_ERROR ' + String(e)))
      .finally(() => app.quit())
    return
  }
  // Dev helper: MR_PRELOAD=1 runs the background pre-load of chapter lists once and says how many series it read.
  if (process.env['MR_PRELOAD']) {
    ;(async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const t = Date.now()
      const n = await preloadLists(30)
      console.log(
        'PRELOAD ' + JSON.stringify({ read: n, secs: Math.round((Date.now() - t) / 100) / 10 })
      )
    })()
      .catch((e) => console.log('PRELOAD_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }
  // Dev helper: MR_OPENTEST=<site>,<series url> checks that a series is read once and then only checked for new chapters.
  if (process.env['MR_OPENTEST']) {
    ;(async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const [site, seriesUrl] = process.env['MR_OPENTEST']!.split(',')
      const def = await detectSource(site)
      def.id = 'smoke-open'
      addSource(def)
      const step = async (label: string, mode: 'auto' | 'check' | 'full'): Promise<void> => {
        const t = Date.now()
        const d = await openSeries(def.id, seriesUrl, mode)
        console.log(
          'OPEN ' +
            JSON.stringify({
              step: label,
              mode,
              ms: Date.now() - t,
              chapters: d.chapters.length,
              newest: d.chapters[0]?.title
            })
        )
      }
      await step('1 first time ever (full read)', 'auto')
      await step('2 open again right away', 'auto')
      await step('3 "Check for new chapters" button', 'check')
      debugTrimSeries(seriesUrl, 2) // pretend 2 new chapters came out since the list was saved
      await step('4 reopen after a long time (2 chapters missing)', 'auto')
      await step('5 open again right away', 'auto')
      await step('6 "Reload full list" button', 'full')
      removeSource(def.id)
    })()
      .catch((e) => console.log('OPEN_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_BENCH=<chapter url>|<referer>;... opens chapters one after another in one running app and
  // times each: the page list, then the first page image (what you wait for before you see anything).
  if (process.env['MR_BENCH']) {
    ;(async () => {
      warmUp()
      primeNetwork()
      await new Promise((r) => setTimeout(r, 3000))
      const { fetchHtml } = await import('./http')
      for (const item of process.env['MR_BENCH']!.split(';')) {
        const [url, ref] = item.split('|')
        const t0 = Date.now()
        const g = await grabChapterFast(url)
        const tList = Date.now() - t0
        let tImg = -1
        let bytes = 0
        if (g.pages[0]) {
          const t1 = Date.now()
          const ses = session.fromPartition('persist:sources')
          ensureSession()
          refererHints.set(g.pages[0], ref)
          const r = await ses.fetch(g.pages[0])
          bytes = (await r.arrayBuffer()).byteLength
          refererHints.delete(g.pages[0])
          tImg = Date.now() - t1
        }
        console.log(
          'BENCH ' +
            JSON.stringify({
              chapter: url.slice(-45),
              pages: g.pages.length,
              pageListMs: tList,
              firstImageMs: tImg,
              kb: Math.round(bytes / 1024)
            })
        )
      }
      void fetchHtml
    })()
      .catch((e) => console.log('BENCH_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_QUICK=<site url> times the quick start (what "Add site" waits for), then the background refine.
  if (process.env['MR_QUICK']) {
    ;(async () => {
      warmUp()
      await new Promise((r) => setTimeout(r, 2500))
      const t0 = Date.now()
      const q = await detectSource(process.env['MR_QUICK']!, undefined, { quick: true })
      console.log(
        'QUICK ' +
          JSON.stringify({
            addSiteWaitMs: Date.now() - t0,
            sitemaps: q.sitemaps?.length ?? 0,
            maxPages: q.maxPages,
            needsRefine: !!q.needsRefine
          })
      )
      const t1 = Date.now()
      const full = await detectSource(process.env['MR_QUICK']!)
      console.log(
        'REFINED ' +
          JSON.stringify({
            backgroundMs: Date.now() - t1,
            tpl: full.listTemplate,
            maxPages: full.maxPages
          })
      )
    })()
      .catch((e) => console.log('QUICK_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_VISAPI=<url>,<show 1|0> loads a page in a visible or hidden window and lists its data requests.
  if (process.env['MR_VISAPI']) {
    ;(async () => {
      const [url, show] = process.env['MR_VISAPI']!.split(',')
      ensureSession()
      const calls: string[] = []
      session.fromPartition('persist:sources').webRequest.onCompleted((d) => {
        if (/\/api\//.test(d.url))
          calls.push(d.statusCode + ' ' + d.url.replace(/^https:\/\/[^/]+/, '').slice(0, 110))
      })
      const w = new BrowserWindow({
        width: 1000,
        height: 760,
        show: show === '1',
        webPreferences: { partition: 'persist:sources' }
      })
      await w.loadURL(url).catch(() => undefined)
      await new Promise((r) => setTimeout(r, 7000))
      const vis = await w.webContents
        .executeJavaScript('document.visibilityState + " hidden=" + document.hidden')
        .catch(() => '?')
      console.log('VISAPI ' + JSON.stringify({ show, visibility: vis, calls }))
      w.destroy()
    })()
      .catch((e) => console.log('VISAPI_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_VISIBLE=<url> opens a normal visible window on the site and reports whether its check clears.
  if (process.env['MR_VISIBLE']) {
    ;(async () => {
      ensureSession()
      const w = new BrowserWindow({
        width: 900,
        height: 700,
        show: true,
        webPreferences: { partition: 'persist:sources' }
      })
      await w.loadURL(process.env['MR_VISIBLE']!).catch(() => undefined)
      let last = ''
      for (let i = 0; i < 40 && !w.isDestroyed(); i++) {
        await new Promise((r) => setTimeout(r, 1000))
        const t = await w.webContents
          .executeJavaScript(
            'document.title + " | " + (document.body ? document.body.innerText.slice(0, 80).replace(/\\s+/g, " ") : "")'
          )
          .catch(() => '')
        if (t !== last) console.log('VISIBLE t=' + (i + 1) + 's ' + t)
        last = t
        if (!/just a moment|security verification|checking your browser/i.test(t)) break
      }
      console.log(
        'VISIBLE_DONE title=' +
          (w.isDestroyed()
            ? 'window closed'
            : await w.webContents.executeJavaScript('document.title'))
      )
      if (!w.isDestroyed()) w.destroy()
    })()
      .catch((e) => console.log('VISIBLE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_ROBOTS=<url>,<url>... prints whether robots.txt allows each one.
  if (process.env['MR_ROBOTS']) {
    ;(async () => {
      const { robotsAllows } = await import('./robots')
      for (const u of process.env['MR_ROBOTS']!.split(','))
        console.log('ROBOTS ' + ((await robotsAllows(u)) ? 'allowed ' : 'BLOCKED ') + u)
    })()
      .catch((e) => console.log('ROBOTS_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_DISCOVER=<site url> runs the sitemap discovery and prints the plan.
  if (process.env['MR_DISCOVER']) {
    ;(async () => {
      const { discoverSitemap } = await import('./sitemap')
      const t0 = Date.now()
      const plan = await discoverSitemap(process.env['MR_DISCOVER']!)
      console.log(
        'DISCOVER ' +
          JSON.stringify({
            ms: Date.now() - t0,
            plan: plan && {
              files: plan.files.length,
              firstFile: plan.files[0],
              lastFile: plan.files[plan.files.length - 1],
              re: plan.seriesRe,
              sample: plan.sample
            }
          })
      )
    })()
      .catch((e) => console.log('DISCOVER_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_META=<url> shows the title/cover a plain-HTTP fetch of the page gives (no browser).
  if (process.env['MR_META']) {
    ;(async () => {
      const { fetchHtml } = await import('./http')
      const cheerio = await import('cheerio')
      const t0 = Date.now()
      const r = await fetchHtml(process.env['MR_META']!, 20000)
      const $ = cheerio.load(r.html)
      const m = (p: string): string => $(`meta[property="${p}"]`).attr('content') ?? ''
      console.log(
        'META ' +
          JSON.stringify({
            status: r.status,
            ms: Date.now() - t0,
            ogTitle: m('og:title'),
            ogImage: m('og:image'),
            title: $('title').text().trim().slice(0, 80),
            h1: $('h1').first().text().trim().slice(0, 60)
          })
      )
    })()
      .catch((e) => console.log('META_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_SITEMAP=<url> summarises a sitemap file (kind, how many entries, a few examples).
  if (process.env['MR_SITEMAP']) {
    ;(async () => {
      const { fetchHtml } = await import('./http')
      const cheerio = await import('cheerio')
      const r = await fetchHtml(process.env['MR_SITEMAP']!, 30000)
      const $ = cheerio.load(r.html, { xmlMode: true })
      const kind = $('sitemapindex').length ? 'index' : $('urlset').length ? 'urlset' : 'unknown'
      const locs = $(kind === 'index' ? 'sitemap > loc' : 'url > loc')
        .map((_, e) => $(e).text().trim())
        .get()
      const first = $(kind === 'index' ? 'sitemap' : 'url').first()
      console.log(
        'SITEMAP ' +
          JSON.stringify({
            status: r.status,
            kind,
            entries: locs.length,
            bytes: r.html.length,
            sample: locs.slice(0, 4),
            lastSample: locs.slice(-2),
            firstEntryXml: (first.toString() || r.html.slice(0, 300))
              .replace(/\s+/g, ' ')
              .slice(0, 500)
          })
      )
    })()
      .catch((e) => console.log('SITEMAP_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_IMGTEST=<page url>,<image url> loads the image from inside the real page (browser context).
  if (process.env['MR_IMGTEST']) {
    ;(async () => {
      const [page, img] = process.env['MR_IMGTEST']!.split(',')
      const win = hiddenWindow()
      try {
        await loadPage(win, page)
        await new Promise((r) => setTimeout(r, 2000))
        const out = await win.webContents.executeJavaScript(
          `new Promise((res) => { const i = new Image(); i.onload = () => res('LOADED ' + i.naturalWidth + 'x' + i.naturalHeight); i.onerror = () => res('ERROR'); setTimeout(() => res('TIMEOUT'), 15000); i.src = ${JSON.stringify(img)}; })`
        )
        console.log(
          'IMGTEST ' + out + ' title=' + (await win.webContents.executeJavaScript('document.title'))
        )
      } finally {
        if (!win.isDestroyed()) win.destroy()
      }
    })()
      .catch((e) => console.log('IMGTEST_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_BODY=<url>,<referer> prints the status, key headers and start of the body.
  if (process.env['MR_BODY']) {
    ;(async () => {
      const [u, ref] = process.env['MR_BODY']!.split(',')
      const ses = session.fromPartition('persist:sources')
      ensureSession()
      if (ref) refererHints.set(u, ref)
      const r = await ses.fetch(u)
      const t = await r.text()
      const h: Record<string, string> = {}
      r.headers.forEach((v, k) => {
        if (/^(server|cf-|content-type|retry-after|x-|cache-control|www-authenticate)/i.test(k))
          h[k] = v.slice(0, 80)
      })
      console.log(
        'BODY ' +
          JSON.stringify({ status: r.status, h, body: t.replace(/\s+/g, ' ').slice(0, 500) })
      )
    })()
      .catch((e) => console.log('BODY_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_STATIC=<chapter url> shows what plain-HTTP parsing finds on a chapter page.
  if (process.env['MR_STATIC']) {
    ;(async () => {
      const { fetchHtml } = await import('./http')
      const { parseChapterImages } = await import('../core/staticParse')
      const r = await fetchHtml(process.env['MR_STATIC']!)
      const p = parseChapterImages(r.html, process.env['MR_STATIC']!)
      console.log(
        'STATIC ' +
          JSON.stringify({
            status: r.status,
            n: p.pages.length,
            pages: p.pages.map((u) => u.slice(-60))
          })
      )
    })()
      .catch((e) => console.log('STATIC_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  // Dev helper: MR_SMOKE=<chapter url> prints the pages the grabber finds, then exits.
  if (process.env['MR_SMOKE']) {
    warmUp() // like the real app, which keeps a spare window ready
    await new Promise((r) => setTimeout(r, 2500))
    const t0 = Date.now()
    grabChapterFast(process.env['MR_SMOKE'])
      .then(async (r) => {
        console.log(
          'SMOKE_RESULT ' +
            JSON.stringify({
              ms: Date.now() - t0,
              mode: process.env['MR_FORCE_MODE'] ?? 'auto',
              count: r.pages.length,
              first: r.pages[0]
            })
        )
        await settleVerifications() // let the first-time site check finish and be saved
        const { fetchHtml } = await import('./http')
        const t1 = Date.now()
        await fetchHtml(process.env['MR_SMOKE']!)
        const t2 = Date.now()
        await fetchHtml(process.env['MR_SMOKE']!)
        console.log(
          'STEADY ' + JSON.stringify({ secondRequestMs: t2 - t1, thirdRequestMs: Date.now() - t2 })
        )
      })
      .catch((e) => console.log('SMOKE_ERROR ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => app.quit())
    return
  }

  createWindow()
  // Dev helper: MR_SHOTS=<folder> walks through the main screens and saves a picture of each (used for the design kit).
  if (process.env['MR_SHOTS']) {
    const dir = process.env['MR_SHOTS']
    setTimeout(async () => {
      const win = BrowserWindow.getAllWindows()[0]
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
      const js = (c: string): Promise<unknown> => win.webContents.executeJavaScript(c)
      const click = (sel: string, text = ''): Promise<unknown> =>
        js(
          '(() => { const t = ' +
            JSON.stringify(text.toLowerCase()) +
            '; const el = [...document.querySelectorAll(' +
            JSON.stringify(sel) +
            ')].find((e) => !t || (e.textContent || "").toLowerCase().includes(t)); if (el) { el.click(); return true } return false })()'
        )
      const shot = async (name: string): Promise<void> => {
        if (!name.includes('all-titles'))
          await js("document.querySelectorAll('.browse').forEach((e) => e.scrollTo(0, 0))")
        await wait(800)
        let img: Electron.NativeImage | null = null
        for (let i = 0; i < 4 && !img; i++)
          img = await win.webContents.capturePage().catch(async () => (await wait(700), null))
        if (!img) throw new Error('capture failed: ' + name)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, name + '.png'), img.toPNG())
        console.log('SHOT ' + name)
      }
      const fresh = async (): Promise<void> => {
        win.webContents.reload()
        await wait(7000)
      }
      try {
        win.setSize(1366, 860)
        win.center()
        await wait(10000)
        await shot('01-main-page')
        if (process.env['MR_LANGTEST']) {
          const sel = "document.querySelector('.genresel')"
          console.log('NOGENRE_OPTION ' + (await js(sel + '.options[1].textContent')))
          await js(
            "(() => { const s = document.querySelector('.genresel'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '__none__'); s.dispatchEvent(new Event('change', { bubbles: true })) })()"
          )
          await wait(2500)
          console.log(
            'NOGENRE_LIST ' +
              (await js(
                "document.querySelector('.gridtop .eyebrow')?.textContent + ' | note: ' + !!document.querySelector('.nogenre-note')"
              ))
          )
          console.log(
            'LANGTABS ' +
              (await js(
                "[...document.querySelectorAll('.langtabs button')].map((b) => b.textContent).join(' | ')"
              ))
          )
          await js("document.querySelectorAll('.langtabs button')[2].click()")
          await wait(2500)
          console.log(
            'ARABIC ' +
              (await js(
                "[...new Set([...document.querySelectorAll('.grid .card .from')].flatMap((o) => o.textContent.split(' · ')))].join(', ')"
              ))
          )
          await js("document.querySelector('.gridtop')?.scrollIntoView()")
          await wait(1500)
          await shot('lang-arabic-all-titles')
          await js("document.querySelector('.browse').scrollTo(0, 0)")
          await wait(800)
          await shot('lang-arabic')
          await js("document.querySelectorAll('.langtabs button')[0].click()")
          app.quit()
          return
        }
        if (process.env['MR_README']) {
          // README pictures: a Featured series whose text is in English, then that series' page
          const n = Number(await js("document.querySelectorAll('.flist button').length"))
          for (let i = 0; i < n; i++) {
            await js('document.querySelectorAll(".flist button")[' + i + '].click()')
            await wait(400)
            const txt = String(
              await js(
                "(document.querySelector('.fdesc')?.textContent || '') + (document.querySelector('.fbody h2')?.textContent || '')"
              )
            )
            if (!/[؀-ۿ぀-ヿ一-鿿가-힯]/.test(txt)) break
          }
          await wait(1500)
          await shot('readme-1-discover')
          await click('.factions .secondary')
          await wait(7000)
          await shot('readme-2-series')
          app.quit()
          return
        }
        console.log(
          'GENRES ' +
            (await js(
              "[...document.querySelectorAll('.genresel option')].map((o) => o.textContent).join(' | ')"
            ))
        )
        console.log(
          'FIRST ' +
            (await js(
              "[...document.querySelectorAll('.grid .card .from')].slice(0, 16).map((o) => o.textContent.split(' · ')[0]).join(' | ')"
            ))
        )
        console.log(
          'KINDS ' +
            (await js(
              "[...document.querySelectorAll('.kindtabs button')].map((o) => o.textContent).join(' | ')"
            ))
        )
        await click('.winctl button[aria-label=Maximize]')
        await wait(800)
        console.log('MAXIMIZED ' + win.isMaximized())
        await click('.winctl button[aria-label=Maximize]')
        await wait(800)
        console.log('RESTORED ' + !win.isMaximized())
        await click('.topbar button[aria-label="Switch theme"]')
        await wait(600)
        console.log('THEME ' + (await js('document.documentElement.className')))
        await shot('01b-main-page-light-toggle')
        await click('.topbar button[aria-label="Switch theme"]')
        await wait(600)
        console.log('THEME ' + (await js('document.documentElement.className')))
        console.log('added', await click('.navitem', 'added by me'))
        await wait(1500)
        await fresh()
        await js("document.querySelector('.gridtop')?.scrollIntoView()")
        await wait(1500)
        await shot('01c-all-titles')
        await click('.navitem', 'added by me')
        await wait(1500)
        await shot('02-added-by-me')
        await fresh()
        console.log(
          'sites',
          await js(
            "[...document.querySelectorAll('.navitem')].find((b) => (b.textContent || '').trim() === 'Sites')?.click()"
          )
        )
        await wait(2500)
        await shot('03-sites-screen')
        await fresh()
        await click('.navitem', 'downloads')
        await wait(2000)
        await shot('04-downloads')
        await fresh()
        await click('.navitem', 'following')
        await wait(2500)
        await shot('05-following')
        await click('.grid .card')
        await wait(5000)
        console.log(
          'FROMFOLLOW ' + (await js("document.querySelector('.head .back')?.textContent"))
        )
        await shot('05b-series-from-following')
        await click('.head .back')
        await wait(1500)
        console.log('AFTERBACK ' + (await js("document.querySelector('.navitem.on')?.textContent")))
        await fresh()
        console.log('card', await click('.grid .card'))
        await wait(7000)
        await shot('06-series-page')
        console.log('BACKLABEL ' + (await js("document.querySelector('.head .back')?.textContent")))
        console.log('chapter', await click('.chapter'))
        await wait(10000)
        await js(
          "document.querySelector('.readerview').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientY: 10 }))"
        )
        await wait(500)
        await shot('07-reader')
        for (let i = 0; i < 8; i++) {
          await js(
            "(() => { const r = document.querySelector('.reader'); if (r) r.scrollTop = r.scrollHeight })()"
          )
          await wait(1500)
        }
        await wait(2500)
        await shot('07b-reader-end')
        if (process.env['MR_SHOTS_LIGHT']) {
          await js("localStorage.setItem('yomi-theme', 'light')")
          await fresh()
          await shot('08-main-page-light')
          await click('.grid .card')
          await wait(7000)
          await shot('09-series-page-light')
          await js("localStorage.setItem('yomi-theme', 'dark')")
        }
      } catch (e) {
        console.log('SHOTS_ERROR ' + (e instanceof Error ? e.message : String(e)))
      }
      app.quit()
    }, 500)
    return
  }
  warmUp()
  primeNetwork()
  // Keep every site's title list complete and fresh without being asked: one site at a time, resuming unfinished scans
  // and refreshing finished ones twice a day. Starts a little after launch so the app is responsive first.
  const autoScan = async (): Promise<void> => {
    try {
      for (const s of listSources()) {
        if (!scanDue(s.id)) continue
        console.log('AUTOSCAN', s.name)
        await crawlSource(s.id, emit)
        await new Promise((r) => setTimeout(r, 5000)) // a pause between sites
      }
    } catch (e) {
      console.log('AUTOSCAN failed', e instanceof Error ? e.message : String(e))
    }
  }
  if (!process.env['MR_NOAUTOSCAN']) {
    setTimeout(
      () => {
        void autoScan()
        setInterval(() => void autoScan(), 30 * 60 * 1000)
      },
      process.env['MR_AUTOSCAN_FAST'] ? 3000 : 25000
    )
  }
  // Sites saved with chapter links as titles (older detection) are rebuilt from scratch in the background.
  setTimeout(async () => {
    // Sites whose list address is one series' chapters: detect the list again, keeping the titles they have.
    for (const id of sourcesWithSeriesAsList()) {
      try {
        const old = getSource(id)
        if (!old) continue
        console.log('HEAL relisting', id, old.listTemplate)
        const def = await detectSource(old.baseUrl)
        def.id = id
        def.name = old.name
        if (def.lang === undefined && old.lang !== undefined) def.lang = old.lang
        if (def.listTemplate === old.listTemplate) continue // still the same: leave it alone
        addSource(def) // keeps the titles; a new list address restarts the scan
        void crawlSource(id, emit)
      } catch (e) {
        console.log('HEAL relist failed', id, e instanceof Error ? e.message : String(e))
      }
    }
    for (const id of sourcesWithChapterTitles()) {
      try {
        const old = getSource(id)
        if (!old) continue
        console.log('HEAL rebuilding', id, old.baseUrl)
        const def = await detectSource(old.baseUrl)
        removeSource(id)
        def.id = id
        addSource(def)
        void crawlSource(id, emit)
      } catch (e) {
        console.log('HEAL failed', id, e instanceof Error ? e.message : String(e))
      }
    }
  }, 3000)
  // Sites added by an older version: look once for a sitemap, and for a better way to list the site than just
  // its home page (100 titles). If either turns up, start a scan that uses it.
  setTimeout(async () => {
    for (const s of listSources()) {
      if (s.needsRefine && !s.crawling) {
        // the app was closed before this site's list pages were worked out: finish that now
        void refineSource(s.id, (p) => {
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send('crawl-progress', p)
        })
        continue
      }
      const homeOnly = s.maxPages <= 1 && !s.sitemaps?.length
      if (s.api || s.crawling || (s.sitemapChecked && !homeOnly)) continue // (a site with a data feed has all it needs)
      try {
        const def = await detectSource(s.baseUrl)
        const gotSitemap = !!def.sitemaps?.length && !s.sitemaps?.length
        const gotList = def.maxPages > 1 && s.maxPages <= 1
        addSource(def)
        if (gotSitemap || gotList) {
          void crawlSource(def.id, (p) => {
            for (const w of BrowserWindow.getAllWindows()) w.webContents.send('crawl-progress', p)
          })
        }
      } catch {
        /* leave it as it is */
      }
    }
  }, 8000)

  app.on('activate', function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
function saveEverything(): void {
  flushCatalog()
  flushProgress()
  flushStats()
  flushDownloads()
  flushSeriesCache()
  flushModes()
  flushHealth()
  flushCounts()
  flushUpdates()
  flushAniList()
}
app.on('before-quit', () => {
  stopPresence()
  stopTranslation()
  if (!leaving) log('before-quit')
  saveEverything()
})

app.on('window-all-closed', () => {
  // Dev smoke modes run with hidden windows only; they call app.quit() themselves when done.
  if (
    process.env['MR_CRAWL'] ||
    process.env['MR_SMOKE'] ||
    process.env['MR_PROBE'] ||
    process.env['MR_DUMP'] ||
    process.env['MR_DLTEST'] ||
    process.env['MR_ADDTITLE'] ||
    process.env['MR_PRELOAD'] ||
    process.env['MR_GENRETEST'] ||
    process.env['MR_CHECKALL'] ||
    process.env['MR_GENREJOB'] ||
    process.env['MR_LOCKTEST'] ||
    process.env['MR_DLPAR'] ||
    process.env['MR_FTEST'] ||
    process.env['MR_STATIC'] ||
    process.env['MR_BODY'] ||
    process.env['MR_IMGTEST'] ||
    process.env['MR_UPDTEST'] ||
    process.env['MR_CHTEST'] ||
    process.env['MR_SITEMAP'] ||
    process.env['MR_META'] ||
    process.env['MR_DISCOVER'] ||
    process.env['MR_ROBOTS'] ||
    process.env['MR_VISIBLE'] ||
    process.env['MR_QUICK'] ||
    process.env['MR_BENCH'] ||
    process.env['MR_VISAPI'] ||
    process.env['MR_OPENTEST'] ||
    process.env['MR_MOELIST'] ||
    process.env['MR_SITECHECK'] ||
    process.env['MR_SITEPIPE'] ||
    process.env['MR_HEALTHTEST'] ||
    process.env['MR_ANCH'] ||
    process.env['MR_SEARCHBENCH'] ||
    process.env['MR_HTMLDUMP']
  )
    return
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
