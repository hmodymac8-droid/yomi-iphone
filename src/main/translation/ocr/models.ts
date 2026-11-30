// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
// The steps and numbers follow RapidOCR and PaddleOCR (Apache-2.0): see THIRD-PARTY.md.
/*
 * The three reading models (PP-OCR), run by onnxruntime on the processor: one finds the lines of text, one reads them,
 * and one reads Korean, which the second does not know (loaded the first time it is needed).
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { boxesFrom, DETECT_SIDE } from './boxes'
import { fillTensor, resizeLinear, type Picture, type Point } from './picture'

const LINE_HEIGHT = 48
const LEAST_WIDTH = 320
/** Lines read at once. */
const TOGETHER = 6

export interface Reading {
  text: string
  /** How sure the model is, from 0 to 1. */
  score: number
}

/** What the page reader needs from the models (the tests give their own). */
export interface Models {
  find(picture: Picture): Promise<Point[][]>
  read(lines: Picture[], korean: boolean): Promise<Reading[]>
  release(): Promise<void>
}

const multiple = (v: number): number => Math.max(32, Math.round(v / 32) * 32)

interface TextModel {
  session: InferenceSession
  /** What each number of its answer means; the first is "nothing here". */
  characters: string[]
}

export class OnnxModels implements Models {
  private readonly folder: string
  private readonly threads: number
  private detector: Promise<InferenceSession> | null = null
  private readers = new Map<string, Promise<TextModel>>()

  constructor(folder: string, threads = 2) {
    this.folder = folder
    this.threads = threads
  }

  private open(name: string): Promise<InferenceSession> {
    return InferenceSession.create(join(this.folder, name), {
      executionProviders: ['cpu'],
      intraOpNumThreads: this.threads,
      interOpNumThreads: 1,
      executionMode: 'sequential',
      graphOptimizationLevel: 'all',
      // Pages differ in size: kept memory would only grow
      enableCpuMemArena: false,
      enableMemPattern: false,
      logSeverityLevel: 3
    })
  }

  private reader(name: string): Promise<TextModel> {
    let model = this.readers.get(name)
    if (!model) {
      model = (async () => {
        const list = JSON.parse(
          await readFile(join(this.folder, name + '.json'), 'utf8')
        ) as string[]
        return { session: await this.open(name + '.onnx'), characters: list }
      })()
      this.readers.set(name, model)
      // A load that failed is tried again next time
      model.catch(() => this.readers.delete(name))
    }
    return model
  }

  /** Loads what every page needs, so the first page does not wait for it. */
  async load(): Promise<void> {
    this.detector ??= this.open('detect.onnx')
    this.detector.catch(() => (this.detector = null))
    await Promise.all([this.detector, this.reader('read')])
  }

  async find(picture: Picture): Promise<Point[][]> {
    await this.load()
    const session = await (this.detector as Promise<InferenceSession>)
    const longest = Math.max(picture.width, picture.height)
    const ratio = longest > DETECT_SIDE ? DETECT_SIDE / longest : 1
    const width = multiple(Math.trunc(picture.width * ratio))
    const height = multiple(Math.trunc(picture.height * ratio))
    const input = new Float32Array(width * height * 3)
    fillTensor(resizeLinear(picture, width, height), input, width)
    const out = await session.run({
      [session.inputNames[0]]: new Tensor('float32', input, [1, 3, height, width])
    })
    const answer = out[session.outputNames[0]]
    const [mapHeight, mapWidth] = answer.dims.slice(-2)
    const map = answer.data as Float32Array
    const boxes = boxesFrom(map, mapWidth, mapHeight, picture.width, picture.height)
    answer.dispose()
    return boxes
  }

  async read(lines: Picture[], korean: boolean): Promise<Reading[]> {
    const { session, characters } = await this.reader(korean ? 'read-korean' : 'read')
    const shape = (p: Picture): number => p.width / p.height
    // Lines of about the same length together: the shorter ones are padded to the longest
    const order = lines.map((_, i) => i).sort((a, b) => shape(lines[a]) - shape(lines[b]))
    const out: Reading[] = lines.map(() => ({ text: '', score: 0 }))
    for (let start = 0; start < order.length; start += TOGETHER) {
      const batch = order.slice(start, start + TOGETHER)
      const widest = Math.max(LEAST_WIDTH / LINE_HEIGHT, ...batch.map((i) => shape(lines[i])))
      const width = Math.trunc(LINE_HEIGHT * widest)
      const input = new Float32Array(batch.length * 3 * LINE_HEIGHT * width)
      batch.forEach((i, at) => {
        const wide = Math.max(1, Math.min(width, Math.ceil(LINE_HEIGHT * shape(lines[i]))))
        fillTensor(resizeLinear(lines[i], wide, LINE_HEIGHT), input, width, at)
      })
      const result = await session.run({
        [session.inputNames[0]]: new Tensor('float32', input, [batch.length, 3, LINE_HEIGHT, width])
      })
      const answer = result[session.outputNames[0]]
      const [, steps, classes] = answer.dims
      const data = answer.data as Float32Array
      batch.forEach((i, at) => {
        out[i] = decode(
          data.subarray(at * steps * classes, (at + 1) * steps * classes),
          steps,
          classes,
          characters
        )
      })
      answer.dispose()
    }
    return out
  }

  async release(): Promise<void> {
    const sessions: Promise<InferenceSession>[] = [...this.readers.values()].map((m) =>
      m.then((x) => x.session)
    )
    if (this.detector) sessions.push(this.detector)
    this.detector = null
    this.readers = new Map()
    for (const s of await Promise.allSettled(sessions))
      if (s.status === 'fulfilled') await s.value.release().catch(() => undefined)
  }
}

/** The model names a character for each step across the line: repeats and empty steps are left out. */
export function decode(
  data: Float32Array,
  steps: number,
  classes: number,
  characters: string[]
): Reading {
  let text = ''
  let sum = 0
  let count = 0
  let before = -1
  for (let s = 0; s < steps; s++) {
    const row = s * classes
    let best = 0
    for (let c = 1; c < classes; c++) if (data[row + c] > data[row + best]) best = c
    if (best !== 0 && best !== before) {
      text += characters[best] ?? ''
      sum += data[row + best]
      count++
    }
    before = best
  }
  return { text, score: count ? sum / count : 0 }
}
