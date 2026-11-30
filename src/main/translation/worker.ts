// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The reading process. It runs apart from Yomi's windows and main process (Electron's
 * utilityProcess), so reading pages never makes scrolling stutter, and if it ever crashes Yomi goes
 * on. Started by pageReader.ts with one argument: the folder of the reading models.
 *
 * Only this much is here, because onnxruntime and sharp are native. On a computer where one of them
 * cannot be loaded (the Visual C++ runtime is missing, for one), a file that imports them at its
 * top never runs: there would be one crash after another, and no reason given. It imports nothing
 * else but types: anything shared with work.ts would make the built files load this one again.
 */
import type { FromWorker } from '../../core/translation/types'

/** onnxruntime sends usage data to Microsoft unless this is set before it starts: see workerEnv() in install.ts. */
const load = async (): Promise<unknown> => {
  if (process.env['ORT_DISABLE_TELEMETRY'] !== '1')
    throw new Error('its usage data is not turned off')
  return import('./work')
}

load().catch((e) => {
  const failed: FromWorker = { type: 'error', id: 0, code: 'runtime', message: String(e) }
  process.parentPort.postMessage(failed)
})
