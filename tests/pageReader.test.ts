// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import {
  TranslationError,
  type FromWorker,
  type ReadPage,
  type ToWorker
} from '../src/core/translation/types'
import { PageReader, TIMES, type WorkerProcess } from '../src/main/translation/pageReader'

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
afterEach(() => mock.timers.reset())

class FakeProcess implements WorkerProcess {
  sent: ToWorker[] = []
  killed = false
  private onMessage: (m: FromWorker) => void = () => undefined
  private onExit: (code: number) => void = () => undefined

  postMessage(message: ToWorker): void {
    this.sent.push(message)
  }
  on(
    ...[event, cb]: ['message', (m: FromWorker) => void] | ['exit', (code: number) => void]
  ): this {
    if (event === 'message') this.onMessage = cb
    else this.onExit = cb
    return this
  }
  kill(): boolean {
    this.killed = true
    return true
  }
  says(message: FromWorker): void {
    this.onMessage(message)
  }
  exits(): void {
    this.onExit(1)
  }
  kinds(): string[] {
    return this.sent.map((m) => m.type)
  }
}

function setup(): { reader: PageReader; started: FakeProcess[] } {
  const started: FakeProcess[] = []
  const reader = new PageReader(() => {
    const child = new FakeProcess()
    started.push(child)
    return child
  })
  return { reader, started }
}

const image = new Uint8Array([1])
const page: ReadPage = { width: 10, height: 10, bubbles: [] }
const isInternal = (e: unknown): boolean => e instanceof TranslationError && e.code === 'internal'

test('a page is sent when the process is ready, with the latest place', async () => {
  const { reader, started } = setup()
  const partials: ReadPage[] = []
  const reading = reader.read(image, 0.1, (p) => partials.push(p))
  assert.throws(() => reader.read(image), /already/)
  reading.focus(0.5)
  assert.deepEqual(started[0].sent, [])
  started[0].says({ type: 'ready' })
  assert.deepEqual(started[0].sent, [{ type: 'read', id: 1, image, focus: 0.5 }])
  reading.focus(0.7)
  assert.deepEqual(started[0].sent[1], { type: 'focus', id: 1, focus: 0.7 })
  started[0].says({ type: 'partial', id: 1, page })
  started[0].says({ type: 'partial', id: 99, page })
  assert.equal(partials.length, 1)
  started[0].says({ type: 'page', id: 1, page })
  assert.equal(await reading.page, page)
  // The next page goes to the same process. What is said about the first no longer counts
  const next = reader.read(image)
  reading.cancel()
  reading.focus(1)
  assert.deepEqual(started[0].kinds(), ['read', 'focus', 'read'])
  started[0].says({ type: 'error', id: 2, code: 'bad-image', message: 'x' })
  await assert.rejects(next.page, { code: 'bad-image' })
  assert.equal(started.length, 1)
  assert.equal(reader.failed, false)
})

test('it stops after some time with nothing to do, and starts again', () => {
  const { reader, started } = setup()
  void reader.read(image)
  started[0].says({ type: 'ready' })
  mock.timers.tick(TIMES.silence - 1)
  started[0].says({ type: 'page', id: 1, page })
  mock.timers.tick(TIMES.idle - 1)
  assert.equal(reader.running, true)
  reader.warm() // (the time starts again)
  mock.timers.tick(TIMES.idle - 1)
  assert.equal(reader.running, true)
  mock.timers.tick(1)
  assert.equal(reader.running, false)
  assert.equal(started[0].killed, true)
  started[0].exits()
  assert.equal(reader.failed, false, 'being stopped is not a crash')
  void reader.read(image)
  assert.equal(started.length, 2)
})

test('the idle time does not stop it while it reads', () => {
  const { reader, started } = setup()
  reader.warm()
  started[0].says({ type: 'ready' })
  void reader.read(image)
  for (let i = 0; i < 5; i++) {
    mock.timers.tick(TIMES.silence - 1)
    started[0].says({ type: 'partial', id: 1, page })
  }
  assert.equal(reader.running, true)
})

test('after a crash it waits before it starts again, longer the second time', async () => {
  const { reader, started } = setup()
  const first = reader.read(image).page
  started[0].says({ type: 'ready' })
  started[0].exits()
  await assert.rejects(first, isInternal)

  const second = reader.read(image).page
  reader.warm()
  mock.timers.tick(TIMES.again[0] - 1)
  assert.equal(started.length, 1)
  mock.timers.tick(1)
  assert.equal(started.length, 2)
  started[1].exits()
  await assert.rejects(second, isInternal)

  const third = reader.read(image).page
  mock.timers.tick(TIMES.again[1] - 1)
  assert.equal(started.length, 2)
  mock.timers.tick(1)
  assert.equal(started.length, 3)
  assert.equal(reader.failed, false)
  started[2].exits()
  await assert.rejects(third, isInternal)

  // The third crash: nothing more is started until the reader asks
  assert.equal(reader.failed, true)
  await assert.rejects(reader.read(image).page, isInternal)
  reader.warm()
  mock.timers.tick(60_000)
  assert.equal(started.length, 3)
  reader.retry()
  assert.equal(reader.failed, false)
  void reader.read(image)
  assert.equal(started.length, 4)
})

test('crashes far apart are not added up', async () => {
  const { reader, started } = setup()
  for (let i = 0; i < 4; i++) {
    const reading = reader.read(image).page
    started[i].exits()
    await assert.rejects(reading, isInternal)
    mock.timers.tick(TIMES.crashes)
  }
  assert.equal(reader.failed, false)
})

test('a process that is not ready in time, or goes silent, is taken for crashed', async () => {
  const { reader, started } = setup()
  const first = reader.read(image).page
  mock.timers.tick(TIMES.start - 1)
  assert.equal(started[0].killed, false)
  mock.timers.tick(1)
  assert.equal(started[0].killed, true)
  await assert.rejects(first, isInternal)
  started[0].says({ type: 'ready' })
  started[0].exits()
  assert.equal(reader.running, false)

  const second = reader.read(image).page
  mock.timers.tick(TIMES.again[0])
  started[1].says({ type: 'ready' })
  mock.timers.tick(TIMES.silence - 1)
  started[1].says({ type: 'partial', id: 2, page })
  mock.timers.tick(TIMES.silence - 1)
  assert.equal(started[1].killed, false)
  mock.timers.tick(1)
  assert.equal(started[1].killed, true)
  await assert.rejects(second, isInternal)
  assert.equal(reader.failed, false, 'the exit of a killed process is not counted again')
})

test('cancelled before it is ready: nothing is sent, but it must still become ready', async () => {
  const { reader, started } = setup()
  const first = reader.read(image)
  first.cancel()
  assert.equal(await first.page, null)
  const second = reader.read(image).page
  assert.equal(started.length, 1)
  mock.timers.tick(TIMES.start)
  assert.equal(started[0].killed, true)
  await assert.rejects(second, isInternal)

  const third = reader.read(image)
  mock.timers.tick(TIMES.again[0])
  third.cancel()
  started[1].says({ type: 'ready' })
  assert.deepEqual(started[1].sent, [])
  assert.equal(await third.page, null)
  mock.timers.tick(TIMES.idle)
  assert.equal(reader.running, false)
})

test('cancelled while it reads: it is over when the process says so', async () => {
  const { reader, started } = setup()
  const reading = reader.read(image)
  started[0].says({ type: 'ready' })
  reading.cancel()
  assert.equal(reader.busy, true)
  assert.deepEqual(started[0].kinds(), ['read', 'cancel'])
  started[0].says({ type: 'cancelled', id: 1 })
  assert.equal(await reading.page, null)
  assert.equal(reader.busy, false)
})

test('models or native files that do not load are said once, and are not a crash', async () => {
  const { reader, started } = setup()
  const reading = reader.read(image).page
  started[0].says({ type: 'error', id: 0, code: 'models', message: 'x' })
  started[0].exits()
  await assert.rejects(reading, { code: 'models' })
  assert.equal(started[0].killed, true)
  assert.equal(reader.failed, false)
  mock.timers.tick(60_000)
  assert.equal(started.length, 1)
})

test('a process that cannot be started at all', async () => {
  const reader = new PageReader(() => {
    throw new Error('no process')
  })
  reader.warm()
  await assert.rejects(reader.read(image).page, /no process/)
  assert.equal(reader.busy, false)
})

test('stop() ends everything now', async () => {
  const { reader, started } = setup()
  const reading = reader.read(image).page
  started[0].says({ type: 'ready' })
  reader.stop()
  assert.equal(await reading, null)
  assert.equal(started[0].killed, true)
  started[0].says({ type: 'page', id: 1, page })
  started[0].exits()
  assert.deepEqual([reader.running, reader.busy, reader.failed], [false, false, false])

  // Also while it waits to start again
  const crashing = reader.read(image).page
  started[1].exits()
  await assert.rejects(crashing, isInternal)
  const waiting = reader.read(image).page
  reader.stop()
  assert.equal(await waiting, null)
  mock.timers.tick(60_000)
  assert.equal(started.length, 2)
})
