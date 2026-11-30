/*
 * What has to be on the computer before pages can be read: the reading models, downloaded once when the reader asks
 * for them, and Microsoft's Visual C++ runtime. Nothing here knows Electron, so the tests can use it.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TranslationInstall, TranslationInstallResult } from '../../core/translation/api'
import { TranslationError } from '../../core/translation/types'

// ---- the download -----------------------------------------------------------------

type Work = (
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void
) => Promise<void>

/** One download at a time, however many windows ask for it. */
export class Installer {
  private readonly work: Work
  private readonly tell: (progress: TranslationInstall | null) => void
  private stopper: AbortController | null = null
  private running: Promise<TranslationInstallResult> | null = null
  /** How far it is; null while nothing is being downloaded. */
  progress: TranslationInstall | null = null

  /** `tell` hears of every percent, and null when it ends. */
  constructor(work: Work, tell: (progress: TranslationInstall | null) => void) {
    this.work = work
    this.tell = tell
  }

  start(): Promise<TranslationInstallResult> {
    this.running ??= this.run().finally(() => {
      this.running = null
      this.progress = null
      this.tell(null)
    })
    return this.running
  }

  cancel(): void {
    this.stopper?.abort()
  }

  private async run(): Promise<TranslationInstallResult> {
    const stopper = new AbortController()
    this.stopper = stopper
    let shown = -1
    try {
      await this.work(stopper.signal, (done, total) => {
        const percent = Math.floor((done / total) * 100)
        this.progress = { done, total }
        if (percent !== shown && !stopper.signal.aborted) this.tell(this.progress)
        shown = percent
      })
      return 'done'
    } catch (e) {
      if (stopper.signal.aborted) return 'cancelled'
      if (!(e instanceof TranslationError)) console.warn('[translation] download:', e)
      return 'failed'
    } finally {
      this.stopper = null
    }
  }
}

// ---- privacy ----------------------------------------------------------------------

/**
 * What the reading process is started with. Microsoft's builds of onnxruntime send usage data to Microsoft, with a
 * number made for the computer, unless this is set before they start (Privacy.md in docs/translation/licences).
 * worker.ts doesn't load onnxruntime without it.
 */
export const workerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  ORT_DISABLE_TELEMETRY: '1'
})

// ---- Visual C++ -------------------------------------------------------------------

/** What onnxruntime.dll needs. Windows doesn't come with them, and neither does Electron. */
const RUNTIME = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll']

/** Is Microsoft's Visual C++ runtime installed? `system` is Windows' folder System32. */
export async function hasRuntime(system: string, arch: string): Promise<boolean> {
  const files = arch === 'x64' ? [...RUNTIME, 'vcruntime140_1.dll'] : RUNTIME
  const found = await Promise.all(
    files.map((name) =>
      stat(join(system, name)).then(
        (file) => file.isFile(),
        () => false
      )
    )
  )
  return found.every(Boolean)
}

/** Microsoft's own installer of it, for this kind of computer. */
export const runtimeUrl = (arch: string): string =>
  `https://aka.ms/vs/17/release/vc_redist.${arch === 'arm64' ? 'arm64' : 'x64'}.exe`
