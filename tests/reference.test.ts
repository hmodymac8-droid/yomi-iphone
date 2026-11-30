// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Reads the pages of reference/ with the real models, and compares them with what EchoSub Lens read. It needs
 * onnxruntime-node and sharp, the models and the pages: it is left out, and says so, when any of them is missing.
 *
 * The folders are found next to tests/; TRANSLATION_MODELS and TRANSLATION_REFERENCE name others.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import type { Bubble, ReadPage } from '../src/core/translation/types'

// onnxruntime must not send usage data from the tests either (it is loaded further down)
process.env.ORT_DISABLE_TELEMETRY = '1'

const models = process.env.TRANSLATION_MODELS ?? join(import.meta.dirname, '..', 'models')
const pages = process.env.TRANSLATION_REFERENCE ?? join(import.meta.dirname, '..', 'reference')
const NAMES = ['english', 'small', 'japanese', 'korean', 'chinese', 'on-picture', 'strip']
/** Lens reads "have tto" and this "have tt" in one bubble of small letters. The page says "HAVE IT?". */
const MAY_DIFFER = 1

async function load(): Promise<{
  read: (file: string) => Promise<ReadPage | null>
} | null> {
  if (!existsSync(join(models, 'read.onnx')) || !existsSync(join(pages, 'english.png'))) return null
  try {
    const { decode } = await import('../src/main/translation/ocr/decode')
    const { OnnxModels } = await import('../src/main/translation/ocr/models')
    const { readPage } = await import('../src/main/translation/ocr/reader')
    const onnx = new OnnxModels(models, 2)
    await onnx.load()
    return {
      read: async (file) =>
        readPage(await decode(new Uint8Array(readFileSync(file))), onnx, {
          focus: () => 0,
          cancelled: () => false,
          onPartial: () => undefined
        })
    }
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_MODULE_NOT_FOUND') return null
    throw e
  }
}

const reader = await load()
const skip = reader ? false : 'the models, the pages, onnxruntime-node or sharp are missing'

test('it reads the same as EchoSub Lens', { skip }, async (t) => {
  assert.ok(reader)
  let same = 0
  let total = 0
  for (const name of NAMES) {
    const lens = JSON.parse(readFileSync(join(pages, name + '.json'), 'utf8')) as {
      bubbles: { kind: Bubble['kind']; text: string; box: number[] }[]
    }
    const began = performance.now()
    const page = await reader.read(join(pages, name + '.png'))
    assert.ok(page)
    const ms = Math.round(performance.now() - began)
    assert.equal(page.bubbles.length, lens.bubbles.length, `${name}: as many bubbles`)
    const different: string[] = []
    for (const b of page.bubbles) {
      for (const n of [...b.box, ...b.erase.flat(), ...b.shape.flat(), b.size]) {
        assert.ok(
          Number.isFinite(n) && n >= -0.01 && n <= 1.01,
          `${name}: ${n} is a share of the page`
        )
      }
    }
    for (const l of lens.bubbles) {
      const mine = page.bubbles.find((b) => b.text === l.text && b.kind === l.kind)
      if (mine) same++
      else different.push(l.text)
    }
    total += lens.bubbles.length
    t.diagnostic(
      `${name}: ${ms} ms${different.length ? ', differs: ' + different.join(' | ') : ''}`
    )
  }
  t.diagnostic(`${same} of ${total} the same`)
  assert.ok(total > 0 && total - same <= MAY_DIFFER, `${total - same} of ${total} bubbles differ`)
})
