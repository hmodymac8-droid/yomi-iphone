import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { TranslationInstall } from '../src/core/translation/api'
import { TranslationError } from '../src/core/translation/types'
import { hasRuntime, Installer, runtimeUrl } from '../src/main/translation/install'
import {
  MODEL_FILES,
  MODELS_BYTES,
  MODELS_URL,
  MODELS_VERSION
} from '../src/main/translation/models'

test('one download at a time; each percent is told once, then that it ended', async () => {
  const told: (TranslationInstall | null)[] = []
  let runs = 0
  const installer = new Installer(
    async (_signal, onProgress) => {
      runs++
      for (let done = 0; done <= 1000; done++) onProgress(done, 1000)
    },
    (p) => told.push(p)
  )
  const [a, b] = await Promise.all([installer.start(), installer.start()])
  assert.deepEqual([a, b, runs], ['done', 'done', 1])
  assert.equal(told.length, 102)
  assert.deepEqual(told.at(-2), { done: 1000, total: 1000 })
  assert.equal(told.at(-1), null)
  assert.equal(installer.progress, null)
  assert.equal(await installer.start(), 'done')
  assert.equal(runs, 2)
})

test('cancelled, failed, and tried again', async () => {
  const told: (TranslationInstall | null)[] = []
  let fail = false
  const installer = new Installer(
    (signal, onProgress) =>
      new Promise((resolve, reject) => {
        onProgress(1, 2)
        if (fail) reject(new TranslationError('network'))
        signal.addEventListener('abort', () => {
          onProgress(2, 2)
          reject(signal.reason)
        })
      }),
    (p) => told.push(p)
  )
  installer.cancel() // nothing to cancel
  const first = installer.start()
  assert.deepEqual(installer.progress, { done: 1, total: 2 })
  installer.cancel()
  assert.equal(await first, 'cancelled')
  assert.deepEqual(told, [{ done: 1, total: 2 }, null])
  fail = true
  assert.equal(await installer.start(), 'failed')
  assert.equal(installer.progress, null)
})

test('the Visual C++ runtime: every file must be there', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'yomi-runtime-'))
  const files = ['msvcp140', 'msvcp140_1', 'msvcp140_atomic_wait', 'vcruntime140']
  try {
    assert.equal(await hasRuntime(join(folder, 'none'), 'x64'), false)
    for (const name of files) {
      assert.equal(await hasRuntime(folder, 'arm64'), false)
      await writeFile(join(folder, name + '.dll'), '')
    }
    assert.equal(await hasRuntime(folder, 'arm64'), true)
    assert.equal(await hasRuntime(folder, 'x64'), false, 'x64 needs one more')
    await mkdir(join(folder, 'vcruntime140_1.dll'))
    assert.equal(await hasRuntime(folder, 'x64'), false, 'a folder is not a file')
    await rm(join(folder, 'vcruntime140_1.dll'), { recursive: true })
    await writeFile(join(folder, 'vcruntime140_1.dll'), '')
    assert.equal(await hasRuntime(folder, 'x64'), true)
  } finally {
    await rm(folder, { recursive: true })
  }
  for (const arch of ['x64', 'arm64'])
    assert.equal(runtimeUrl(arch), `https://aka.ms/vs/17/release/vc_redist.${arch}.exe`)
})

test('the models have an address of their own for every version', () => {
  assert.match(MODELS_URL, /^https:\/\/[^/]+\.yomi-reader\.workers\.dev\/translation\/[^/]+\/$/)
  assert.ok(MODELS_URL.endsWith(`/${MODELS_VERSION}/`))
  assert.equal(
    MODELS_BYTES,
    MODEL_FILES.reduce((sum, f) => sum + f.bytes, 0)
  )
  // (the largest file Cloudflare serves this way)
  assert.ok(MODEL_FILES.every((f) => f.bytes <= 25 * 1024 * 1024))
})
