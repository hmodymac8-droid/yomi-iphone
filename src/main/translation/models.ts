// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * Where the reading models are. They can come inside Yomi, or be downloaded later into its data
 * folder: whoever asks is only told which folder has them, or why none does. The sizes and hashes
 * are part of Yomi, so wherever the files come from, they are the ones it was tested with.
 *
 * (What runs the models is in ocr/models.ts. This file must stay free of onnxruntime.)
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { TranslationError } from '../../core/translation/types'

export interface ModelFile {
  name: string
  bytes: number
  sha256: string
}

/** The folder downloaded models are kept in. Change it when any of the files changes. */
export const MODELS_VERSION = 'ppocrv6-small-ko-v5-1'

/** The same as in models/manifest.json (a test compares them). */
export const MODEL_FILES: readonly ModelFile[] = [
  {
    name: 'detect.onnx',
    bytes: 9929594,
    sha256: '090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f'
  },
  {
    name: 'read.onnx',
    bytes: 21234383,
    sha256: '6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884'
  },
  {
    name: 'read.json',
    bytes: 131082,
    sha256: 'e6948b0b16c8d2c1255403b884fb9b3ecc3e5dea0ddafdfebe7276ef41520a08'
  },
  {
    name: 'read-korean.onnx',
    bytes: 13488748,
    sha256: 'cd6e2ea50f6943ca7271eb8c56a877a5a90720b7047fe9c41a2e541a25773c9b'
  },
  {
    name: 'read-korean.json',
    bytes: 83297,
    sha256: '7a309d23c237a56db758a7e4457e27baee5adfbc1c50011640b3ffcc6bf19fb3'
  }
]

export const MODELS_BYTES = MODEL_FILES.reduce((sum, file) => sum + file.bytes, 0)

/**
 * Where the five files are downloaded from (web/files), ending in '/'. The files of a version never change: other
 * files get another version. Only downloaded when the reader asks for it.
 */
export const MODELS_URL = `https://yomi-files.yomi-reader.workers.dev/translation/${MODELS_VERSION}/`

// ---- finding them -----------------------------------------------------------------

export type ModelsPlace = { folder: string } | { folder: null; why: string }

/**
 * Where the models are when Yomi is run from its source. The installer leaves them out (see files in
 * electron-builder.yml). Should they ever be in it, they would be outside app.asar.
 */
export function bundledModels(appPath: string): string {
  return join(appPath.replace(/\bapp\.asar$/, 'app.asar.unpacked'), 'resources/translation-models')
}

/** Where downloaded models are kept. */
export function downloadedModels(userData: string): string {
  return join(userData, 'translation-models', MODELS_VERSION)
}

/** The first of `folders` with all the files. Only their sizes are compared, so this is quick. */
export async function findModels(
  folders: string[],
  files: readonly ModelFile[] = MODEL_FILES
): Promise<ModelsPlace> {
  const why: string[] = []
  for (const folder of folders) {
    const wrong: string[] = []
    for (const file of files) {
      const found = await stat(join(folder, file.name)).catch(() => null)
      if (!found?.isFile()) wrong.push(`${file.name} is missing`)
      else if (found.size !== file.bytes) wrong.push(`${file.name} has the wrong size`)
    }
    if (wrong.length === 0) return { folder }
    why.push(`${folder}: ${wrong.join(', ')}`)
  }
  return { folder: null, why: why.join('; ') }
}

// ---- downloading them -------------------------------------------------------------

export interface InstallOptions {
  /** Where they are downloaded from (https, ending in '/'). */
  from: string
  /** Where to: downloadedModels(). */
  folder: string
  files?: readonly ModelFile[]
  fetch?: typeof fetch
  /** Cancels it. Files already finished are kept, and are not downloaded again. */
  signal?: AbortSignal
  /** Bytes finished, and bytes in all. */
  onProgress?: (done: number, total: number) => void
  /** It is given up after this many ms without anything arriving. */
  silence?: number
}

const PART = '.part'

async function hashOf(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * Downloads the models that are missing or damaged. Each goes to a temporary file, and only gets
 * its name once its size and hash are right. Only one install may run at a time. Fails with a
 * TranslationError ('network', or 'models' for a wrong file), or with the signal's own error when
 * it is cancelled.
 */
export async function installModels(options: InstallOptions): Promise<void> {
  const { from, folder, files = MODEL_FILES, signal, onProgress } = options
  if (!/^https:\/\/.+\/$/.test(from)) {
    throw new TranslationError('models', 'There is nowhere to download the models from')
  }
  signal?.throwIfAborted()
  await mkdir(folder, { recursive: true })
  // What an install that was cut short left behind (only our own files)
  for (const name of await readdir(folder)) {
    const ours = files.some((f) => name.startsWith(`${f.name}.`)) && name.endsWith(PART)
    if (ours) await unlink(join(folder, name)).catch(() => undefined)
  }
  const total = files.reduce((sum, file) => sum + file.bytes, 0)
  let done = 0
  for (const file of files) {
    signal?.throwIfAborted()
    const path = join(folder, file.name)
    const found = await stat(path).catch(() => null)
    if (found?.size !== file.bytes || (await hashOf(path)) !== file.sha256) {
      await download(file, path, options, (bytes) => onProgress?.(done + bytes, total))
    }
    done += file.bytes
    onProgress?.(done, total)
  }
}

async function download(
  file: ModelFile,
  path: string,
  { from, fetch: ask = globalThis.fetch, signal, silence = 30_000 }: InstallOptions,
  onBytes: (bytes: number) => void
): Promise<void> {
  const stopper = new AbortController()
  const stop = (): void => stopper.abort()
  signal?.addEventListener('abort', stop, { once: true })
  let quiet = setTimeout(stop, silence)
  const heard = (): void => {
    clearTimeout(quiet)
    quiet = setTimeout(stop, silence)
  }
  // Whatever it is waiting for, it stops at once (a fetch can be slow to notice the signal)
  const stopped = new Promise<never>((_, reject) => {
    stopper.signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
  })
  stopped.catch(() => undefined)

  const temporary = `${path}.${randomUUID()}${PART}`
  const out = await open(temporary, 'wx')
  let body: ReadableStreamDefaultReader<Uint8Array> | undefined
  let finished = false
  try {
    const net = async <T>(work: Promise<T>): Promise<T> => {
      try {
        const result = await Promise.race([work, stopped])
        stopper.signal.throwIfAborted() // (when there is always more to read, that wins the race)
        return result
      } catch {
        signal?.throwIfAborted()
        throw new TranslationError('network', `${file.name} could not be downloaded`)
      }
    }
    const answer = await net(
      ask(from + file.name, { signal: stopper.signal, cache: 'no-store', credentials: 'omit' })
    )
    if (!answer.ok || !answer.body) {
      throw new TranslationError('network', `${file.name}: HTTP ${answer.status}`)
    }
    const hash = createHash('sha256')
    let bytes = 0
    body = answer.body.getReader()
    for (;;) {
      const { done, value } = await net(body.read())
      if (done) break
      heard()
      bytes += value.length
      if (bytes > file.bytes) throw new TranslationError('models', `${file.name} is too large`)
      hash.update(value)
      await out.write(value)
      onBytes(bytes)
    }
    if (bytes < file.bytes) throw new TranslationError('network', `${file.name} was cut short`)
    if (hash.digest('hex') !== file.sha256) {
      throw new TranslationError('models', `${file.name} is not the right file`)
    }
    await out.sync()
    finished = true
  } finally {
    clearTimeout(quiet)
    signal?.removeEventListener('abort', stop)
    if (!finished) {
      stopper.abort()
      body?.cancel().catch(() => undefined)
    }
    await out.close()
    if (!finished) await unlink(temporary).catch(() => undefined)
  }
  try {
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}
