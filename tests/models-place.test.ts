// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { TranslationError } from '../src/core/translation/types'
import {
  bundledModels,
  downloadedModels,
  findModels,
  installModels,
  MODEL_FILES,
  MODELS_VERSION,
  type ModelFile
} from '../src/main/translation/models'

const newFolder = (): Promise<string> => mkdtemp(join(tmpdir(), 'yomi-models-'))
const FROM = 'https://models.example/v1/'

const CONTENT: Record<string, Buffer> = {
  'a.onnx': Buffer.alloc(5000, 1),
  'b.json': Buffer.from('["x"]')
}
const FILES: ModelFile[] = Object.entries(CONTENT).map(([name, data]) => ({
  name,
  bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex')
}))

/** Answers with `content`, in pieces of 1000 bytes. */
function server(content: Record<string, Buffer> = CONTENT): {
  fetch: typeof fetch
  asked: string[]
} {
  const asked: string[] = []
  const answer = async (url: string | URL | Request): Promise<Response> => {
    asked.push(String(url))
    const data = content[String(url).slice(FROM.length)]
    if (!data) return new Response('', { status: 404 })
    let at = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= data.length) return controller.close()
        controller.enqueue(new Uint8Array(data.subarray(at, (at += 1000))))
      }
    })
    return new Response(body)
  }
  return { fetch: answer as typeof fetch, asked }
}

const isCode =
  (code: string) =>
  (e: unknown): boolean =>
    e instanceof TranslationError && e.code === code

test('the files built into Yomi are the ones in the manifest', async (t) => {
  const places = ['../models/', '../resources/translation-models/']
  const found = places
    .map((place) => new URL(`${place}manifest.json`, import.meta.url))
    .find((url) => existsSync(url))
  if (!found) return t.skip('there is no manifest.json here')
  const manifest = JSON.parse(await readFile(found, 'utf8')) as Record<string, ModelFile>
  assert.deepEqual(
    MODEL_FILES,
    Object.entries(manifest).map(([name, { bytes, sha256 }]) => ({ name, bytes, sha256 }))
  )
})

test('the two places', () => {
  const at = (path: string): string => path.split(sep).join('/')
  assert.equal(
    at(bundledModels(join('C:', 'Yomi', 'resources', 'app.asar'))),
    'C:/Yomi/resources/app.asar.unpacked/resources/translation-models'
  )
  assert.equal(
    at(bundledModels(join('D:', 'app.asar.copy', 'yomi'))),
    'D:/app.asar.copy/yomi/resources/translation-models'
  )
  assert.ok(at(downloadedModels('data')).endsWith(`data/translation-models/${MODELS_VERSION}`))
})

test('the first folder with every file is used, or it says what is wrong', async () => {
  const [empty, wrong, right] = [await newFolder(), await newFolder(), await newFolder()]
  for (const [name, data] of Object.entries(CONTENT)) await writeFile(join(right, name), data)
  await writeFile(join(wrong, 'a.onnx'), 'short')
  await writeFile(join(wrong, 'b.json'), CONTENT['b.json'])
  assert.deepEqual(await findModels([empty, wrong, right], FILES), { folder: right })
  const none = await findModels([empty, wrong], FILES)
  assert.equal(none.folder, null)
  assert.match((none as { why: string }).why, /a\.onnx is missing.*a\.onnx has the wrong size/)
})

test('nothing is downloaded without an https address', async () => {
  const { fetch, asked } = server()
  const folder = join(await newFolder(), 'models')
  for (const from of ['', 'http://models.example/', 'https://models.example']) {
    const install = installModels({ from, folder, files: FILES, fetch })
    await assert.rejects(install, isCode('models'))
  }
  assert.equal(asked.length, 0)
  assert.equal(existsSync(folder), false)
})

test('the files are downloaded and checked', async () => {
  const folder = join(await newFolder(), 'deep', 'models')
  const { fetch, asked } = server()
  const progress: [number, number][] = []
  const onProgress = (done: number, total: number): void => void progress.push([done, total])
  await installModels({ from: FROM, folder, files: FILES, fetch, onProgress })
  assert.deepEqual(await findModels([folder], FILES), { folder })
  assert.deepEqual(asked, [`${FROM}a.onnx`, `${FROM}b.json`])
  assert.deepEqual(progress[0], [1000, 5005])
  assert.deepEqual(progress.at(-1), [5005, 5005])
  assert.ok(progress.every(([done], i) => i === 0 || done >= progress[i - 1][0]))
  assert.deepEqual((await readdir(folder)).sort(), ['a.onnx', 'b.json'])

  // Again: only a damaged file is downloaded, even one of the right size
  await writeFile(join(folder, 'a.onnx'), Buffer.alloc(5000, 2))
  await installModels({ from: FROM, folder, files: FILES, fetch })
  assert.deepEqual(asked.slice(2), [`${FROM}a.onnx`])
  assert.deepEqual(await readFile(join(folder, 'a.onnx')), CONTENT['a.onnx'])
})

test('a wrong file is never kept, and what was finished is', async () => {
  const cases: [Buffer | undefined, string][] = [
    [Buffer.alloc(5000, 9), 'models'], // another file
    [Buffer.alloc(9000, 1), 'models'], // too large
    [Buffer.alloc(4000, 1), 'network'], // cut short
    [undefined, 'network'] // HTTP 404
  ]
  for (const [data, code] of cases) {
    const folder = await newFolder()
    const content: Record<string, Buffer> = { 'b.json': CONTENT['b.json'] }
    if (data) content['a.onnx'] = data
    const files = [...FILES].reverse()
    const install = installModels({ from: FROM, folder, files, ...server(content) })
    await assert.rejects(install, isCode(code))
    assert.deepEqual(await readdir(folder), ['b.json'])
  }
})

test('it can be cancelled, and started again', async () => {
  const folder = await newFolder()
  const { fetch, asked } = server()
  const stop = new AbortController()
  const reason = new Error('cancelled by the reader')
  const install = installModels({
    from: FROM,
    folder,
    files: FILES,
    fetch,
    signal: stop.signal,
    onProgress: (done) => done === 2000 && stop.abort(reason)
  })
  await assert.rejects(install, reason)
  assert.deepEqual(await readdir(folder), [])
  await assert.rejects(
    installModels({ from: FROM, folder, files: FILES, fetch, signal: stop.signal }),
    reason
  )
  assert.equal(asked.length, 1)
  await installModels({ from: FROM, folder, files: FILES, fetch })
  assert.deepEqual(await findModels([folder], FILES), { folder })
})

test('a server that stops answering is given up on', async () => {
  const folder = await newFolder()
  const never = (() => new Promise(() => undefined)) as typeof fetch
  const half = (async () =>
    new Response(
      new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1000)) })
    )) as typeof fetch
  for (const fetch of [never, half]) {
    const install = installModels({ from: FROM, folder, files: FILES, fetch, silence: 50 })
    await assert.rejects(install, isCode('network'))
    assert.deepEqual(await readdir(folder), [])
  }
})

test('what an earlier install left behind is cleaned up, and nothing else', async () => {
  const folder = await newFolder()
  for (const name of ['a.onnx.123.part', 'notes.part', 'a.onnx.bak']) {
    await writeFile(join(folder, name), 'x')
  }
  await installModels({ from: FROM, folder, files: FILES, ...server() })
  assert.deepEqual((await readdir(folder)).sort(), ['a.onnx', 'a.onnx.bak', 'b.json', 'notes.part'])
})
