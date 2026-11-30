// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Connects the translation to Electron: the windows, the reading process, the battery, and the
 * files. While it is off only the answers to the windows are set up: nothing is started, and
 * onnxruntime and sharp are never loaded in this process, on or off.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  powerMonitor,
  safeStorage,
  session,
  shell,
  utilityProcess,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import { join } from 'node:path'
import type { TranslationSettings, TranslationStatus } from '../../core/translation/api'
import { translateTexts, TRANSLATORS } from '../../core/translation/translators/index'
import { pageBytes } from '../pagebytes'
import { readJson, writeAtomic } from '../safefile'
import { getSettings, setSettings } from '../settings'
import { DiskCache } from './cache'
import { hasRuntime, Installer, runtimeUrl, workerEnv } from './install'
import {
  bundledModels,
  downloadedModels,
  findModels,
  installModels,
  MODELS_BYTES,
  MODELS_URL
} from './models'
import { PageReader, type WorkerProcess } from './pageReader'
import { TranslationService } from './service'
import { Keys, SeriesChoices, type Files, type Safe } from './store'
import {
  checkSeries,
  checkSession,
  checkSettings,
  checkView,
  isFields,
  isSeries,
  isSessionId,
  isTranslator,
  settingsFrom
} from './validate'
import workerPath from './worker?modulePath'

// ---- settings and keys --------------------------------------------------------------

function settings(): TranslationSettings {
  const { translation, language } = getSettings()
  return settingsFrom(translation, language)
}

/** Linux without a keyring "encrypts" with a password everyone knows. */
const canEncrypt = (): boolean =>
  safeStorage.isEncryptionAvailable() &&
  (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')

const safe: Safe = {
  encrypt(text) {
    try {
      return canEncrypt() ? safeStorage.encryptString(text).toString('base64') : null
    } catch {
      return null
    }
  },
  decrypt(text) {
    try {
      return safeStorage.decryptString(Buffer.from(text, 'base64'))
    } catch {
      return null
    }
  }
}

// ---- the reading process --------------------------------------------------------------

/** The folder of the models, once they have been found. They are not looked for again. */
let modelsFolder: string | null = null
/** What turned out not to work, although it is there: not used again until it is replaced, or checked again. */
let unusable: 'models' | 'runtime' | null = null

async function haveModels(): Promise<boolean> {
  if (unusable === 'models') return false
  if (modelsFolder !== null) return true
  const place = await findModels([
    bundledModels(app.getAppPath()),
    downloadedModels(app.getPath('userData'))
  ])
  modelsFolder = place.folder
  if (place.folder === null) console.warn('[translation] no models:', place.why)
  return place.folder !== null
}

async function haveRuntime(): Promise<boolean> {
  if (unusable === 'runtime') return false
  if (process.platform !== 'win32') return true
  return hasRuntime(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32'), process.arch)
}

/** A request of a session of its own, kept only in memory: it knows no cookies, and keeps nothing. */
const askAlone = ((url: string, init?: RequestInit) =>
  session
    .fromPartition('yomi-translation', { cache: false })
    .fetch(url, { ...init, credentials: 'omit' })) as typeof fetch

const installer = new Installer(
  async (signal, onProgress) => {
    const folder = downloadedModels(app.getPath('userData'))
    await installModels({ from: MODELS_URL, folder, fetch: askAlone, signal, onProgress })
    modelsFolder = folder
    if (unusable === 'models') unusable = null
    service?.partsChanged()
  },
  (progress) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed()) window.webContents.send('translation-install-progress', progress)
  }
)

/** How much of what the reading process complains about is written down, each time it runs. */
const MAX_COMPLAINTS = 4096

function startWorker(): WorkerProcess {
  if (modelsFolder === null) throw new Error('The models were not looked for')
  const child = utilityProcess.fork(workerPath, [modelsFolder], {
    serviceName: 'Yomi Translation',
    env: workerEnv(process.env),
    stdio: 'pipe'
  })
  // Both are always read to the end: a full pipe would stop the process
  child.stdout?.resume()
  let left = MAX_COMPLAINTS
  child.stderr?.on('data', (data: Buffer) => {
    if (left > 0) console.error('[translation]', data.toString().slice(0, left).trimEnd())
    left -= data.length
  })
  return child
}

// ---- made when they are first needed --------------------------------------------------

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined
  return () => (made ??= { value: make() }).value
}

const files: Files = { read: readJson, write: writeAtomic }
const cache = once(() => new DiskCache(join(app.getPath('userData'), 'translations')))
const choices = once(() => new SeriesChoices(app.getPath('userData'), files))
const keys = once(() => new Keys(app.getPath('userData'), files, safe))

let service: TranslationService | null = null
let closing = false

function getService(): TranslationService {
  if (service) return service
  const made = new TranslationService({
    reader: new PageReader(startWorker),
    cache: cache(),
    pageBytes: async (src) => (await pageBytes(src))?.data ?? null,
    translate: (translator, texts, target, options) =>
      translateTexts(translator, texts, target, { ...options, fetch: askAlone }),
    settings,
    series: (name) => choices().get(name),
    key: (translator) => keys().get(translator),
    models: haveModels,
    unusable: (code) => {
      unusable = code
      if (code === 'models') modelsFolder = null
    },
    onBattery: () => powerMonitor.isOnBatteryPower(),
    send: (window, update) => {
      const contents = webContents.fromId(window)
      if (contents && !contents.isDestroyed()) contents.send('translation-update', update)
    }
  })
  powerMonitor.on('on-battery', () => made.powerChanged())
  powerMonitor.on('on-ac', () => made.powerChanged())
  if (closing) made.stop()
  service = made
  return made
}

// ---- the windows ----------------------------------------------------------------------

/** Only Yomi's own pages ask for anything (they have the preload), never a frame inside one. */
const isWindow = (e: IpcMainEvent | IpcMainInvokeEvent): boolean =>
  e.senderFrame !== null && e.senderFrame === e.sender.mainFrame

const watched = new WeakSet<WebContents>()

/** A window that is closed, reloaded or crashes has no chapter open any more. */
function watch(contents: WebContents): void {
  if (watched.has(contents)) return
  watched.add(contents)
  const { id } = contents
  const gone = (): void => service?.closeWindow(id)
  contents.on('destroyed', gone)
  contents.on('render-process-gone', gone)
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) gone()
  })
}

async function status(): Promise<TranslationStatus> {
  const [runtime, models, saved] = await Promise.all([haveRuntime(), haveModels(), cache().size()])
  // (said first: the models would be downloaded for nothing)
  const error = !runtime ? 'runtime' : !models ? 'models' : null
  return {
    available: error === null,
    error,
    settings: settings(),
    translators: TRANSLATORS,
    keys: keys().list(),
    saved,
    installSize: MODELS_BYTES,
    install: installer.progress,
    runtimeUrl: runtimeUrl(process.arch)
  }
}

/** Call it when Yomi is ready. */
export function registerTranslation(): void {
  const handle = (channel: string, answer: (...values: unknown[]) => unknown): void =>
    ipcMain.handle(channel, (e, ...values: unknown[]) => {
      if (!isWindow(e)) throw new Error('Not allowed')
      return answer(...values)
    })
  const on = (channel: string, act: (window: WebContents, value: unknown) => void): void => {
    ipcMain.on(channel, (e, value: unknown) => {
      if (isWindow(e) && !closing) act(e.sender, value)
    })
  }

  handle('translation-status', status)
  handle('translation-settings-set', (patch) => {
    // Only what the reader chose is saved: the rest follows the defaults (and Yomi's language)
    const before = checkSettings(getSettings().translation)
    setSettings({ translation: { ...before, ...checkSettings(patch) } })
    translationSettingsChanged()
    return settings()
  })
  handle('translation-key-set', (translator, key) => {
    if (!isTranslator(translator) || typeof key !== 'string') return false
    const saved = keys().set(translator, key)
    if (saved) service?.keyChanged(translator)
    return saved
  })
  handle('translation-series-get', (series) => (isSeries(series) ? choices().get(series) : {}))
  handle('translation-series-set', (series, choice) => {
    if (!isSeries(series) || !isFields(choice)) return
    choices().set(series, checkSeries(choice))
    service?.settingsChanged()
  })
  handle('translation-clear', () => cache().clear())
  handle('translation-install', () => (closing ? 'cancelled' : installer.start()))
  handle('translation-licences', async () => {
    await shell.openPath(
      app.isPackaged
        ? join(process.resourcesPath, 'translation-notices')
        : join(app.getAppPath(), 'docs/translation')
    )
  })
  handle('translation-recheck', () => {
    if (unusable === 'runtime') unusable = null
    service?.partsChanged()
  })

  on('translation-install-cancel', () => installer.cancel())
  on('translation-warm', (_window, series) => {
    if (isSeries(series) && settings().enabled) getService().warm(series)
  })
  on('translation-open', (window, value) => {
    const opened = checkSession(value)
    if (!opened) return
    watch(window)
    getService().open(window.id, opened)
  })
  on('translation-view', (window, value) => {
    const view = service && checkView(value)
    if (view) service?.view(window.id, view)
  })
  on('translation-close', (window, id) => {
    if (isSessionId(id)) service?.close(window.id, id)
  })
  on('translation-retry', (window, id) => {
    if (isSessionId(id)) service?.retry(window.id, id)
  })
}

/** Also when Yomi's own language changes: the translation follows it until one is chosen. */
export function translationSettingsChanged(): void {
  service?.settingsChanged()
}

/** Yomi is closing. It waits for nothing. */
export function stopTranslation(): void {
  closing = true
  installer.cancel()
  service?.stop()
}
