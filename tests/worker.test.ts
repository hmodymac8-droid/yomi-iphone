// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import type { FromWorker } from '../src/core/translation/types'

test('native files that cannot be loaded are a "runtime" error, not a crash', async () => {
  process.env['ORT_DISABLE_TELEMETRY'] = '1'
  // As on a computer without the Visual C++ runtime
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'onnxruntime-node' || specifier === 'sharp') {
        throw new Error(`${specifier} cannot be loaded`)
      }
      return next(specifier, context)
    }
  })
  const said = new Promise<FromWorker>((resolve) => {
    Object.assign(process, { parentPort: { postMessage: resolve, on: () => undefined } })
  })
  await import('../src/main/translation/worker')
  const answer = await said
  assert.ok(answer.type === 'error')
  assert.deepEqual([answer.id, answer.code], [0, 'runtime'])
  assert.match(answer.message, /cannot be loaded/)
})
