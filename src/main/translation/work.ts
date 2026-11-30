// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The work of the reading process: one page at a time, at a lower priority. Loaded by worker.ts.
 */
import { constants, setPriority } from 'node:os'
import { TranslationError, type FromWorker, type ToWorker } from '../../core/translation/types'
import { decode } from './ocr/decode'
import { OnnxModels } from './ocr/models'
import { readPage } from './ocr/reader'

const THREADS = 2

try {
  setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL)
} catch {
  /* it only runs at the usual priority */
}

const port = process.parentPort
const send = (message: FromWorker): void => port.postMessage(message)
const models = new OnnxModels(process.argv[2], THREADS)
const jobs = new Map<number, { focus: number; cancelled: boolean }>()
let queue: Promise<void> = models.load().then(
  () => send({ type: 'ready' }),
  (e) => send({ type: 'error', id: 0, code: 'models', message: String(e) })
)

async function read(id: number, image: Uint8Array): Promise<void> {
  const job = jobs.get(id)
  try {
    if (!job || job.cancelled) return send({ type: 'cancelled', id })
    const picture = await decode(image)
    const page = await readPage(picture, models, {
      focus: () => job.focus,
      cancelled: () => job.cancelled,
      onPartial: (partial) => {
        if (partial.bubbles.length > 0 && !job.cancelled)
          send({ type: 'partial', id, page: partial })
      }
    })
    send(page ? { type: 'page', id, page } : { type: 'cancelled', id })
  } catch (e) {
    const code = e instanceof TranslationError ? e.code : 'internal'
    send({ type: 'error', id, code, message: e instanceof Error ? e.message : String(e) })
  } finally {
    jobs.delete(id)
  }
}

port.on('message', ({ data }: { data: ToWorker }) => {
  if (data.type === 'read') {
    const { id, image, focus } = data
    jobs.set(id, { focus, cancelled: false })
    queue = queue.then(() => read(id, image))
    return
  }
  const job = jobs.get(data.id)
  if (!job) return
  if (data.type === 'focus') job.focus = data.focus
  else job.cancelled = true
})
