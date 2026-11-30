/* (apart from worker.test.ts, which changes how modules are found) */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { FromWorker } from '../src/core/translation/types'
import { workerEnv } from '../src/main/translation/install'

test('onnxruntime is not loaded unless its usage data is turned off', async () => {
  delete process.env['ORT_DISABLE_TELEMETRY']
  const said = new Promise<FromWorker>((resolve) => {
    Object.assign(process, { parentPort: { postMessage: resolve, on: () => undefined } })
  })
  await import('../src/main/translation/worker')
  const answer = await said
  assert.ok(answer.type === 'error')
  assert.match(answer.message, /usage data is not turned off/)
})

test('the reading process is always started with it turned off', () => {
  assert.deepEqual(workerEnv({ PATH: 'x', ORT_DISABLE_TELEMETRY: '0' }), {
    PATH: 'x',
    ORT_DISABLE_TELEMETRY: '1'
  })
})
