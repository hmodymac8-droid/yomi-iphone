// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * The saved translations: what was read on each page, and its translations, each in a small file of
 * its own. A page is known by the bytes of its picture, not by its address, so a picture that
 * changes is read again. Everything happens in the background, and nothing here ever fails: what
 * cannot be saved is worked out again another time.
 */
import { createHash, randomUUID, webcrypto } from 'node:crypto'
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { READER_VERSION, type ReadPage, type TranslatorId } from '../../core/translation/types'
import { checkPage, isFields, MAX_BUBBLES } from './validate'

/** Part of the key of the saved translations: change it when they should be asked for again. */
export const TRANSLATION_VERSION = '1'

/** The longest translation worth believing in. */
export const MAX_TRANSLATION = 20_000
const HOUR = 3_600_000

export interface CacheLimits {
  /** Bytes. Above this, the files used longest ago are deleted, */
  most: number
  /** until there are only this many. */
  after: number
  /** The size is looked at after the first file saved, then after each of this many. */
  every: number
}

export const LIMITS: CacheLimits = {
  most: 50 * 1024 * 1024,
  after: 40 * 1024 * 1024,
  every: 100
}

/** Only files with these names are ever deleted. r: what was read on a page, t: translations. */
const SAVED = /^[rt]-[0-9a-f]{64}\.json$/
const TEMPORARY = /^[rt]-[0-9a-f]{64}\.json\.[0-9a-f-]{36}\.tmp$/

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** What a page is known by. Its bytes, often megabytes, are hashed away from the main thread. */
export async function pageKey(image: Uint8Array): Promise<string> {
  const hash = await webcrypto.subtle.digest('SHA-256', image as Uint8Array<ArrayBuffer>)
  return sha256(`${READER_VERSION}\n${Buffer.from(hash).toString('hex')}`)
}

/** The texts of a page, each with its translation. */
export type Texts = Map<string, string>

export interface Cache {
  reading(key: string): Promise<ReadPage | null>
  saveReading(key: string, page: ReadPage): Promise<void>
  texts(key: string, target: string, translator: TranslatorId): Promise<Texts | null>
  saveTexts(key: string, target: string, translator: TranslatorId, texts: Texts): Promise<void>
}

function checkTexts(raw: unknown): Texts | null {
  if (!Array.isArray(raw) || raw.length > MAX_BUBBLES) return null
  const texts: Texts = new Map()
  for (const pair of raw as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null
    const [from, to] = pair as unknown[]
    if (typeof from !== 'string' || typeof to !== 'string') return null
    if (to.length > MAX_TRANSLATION) return null
    texts.set(from, to)
  }
  return texts
}

const readingName = (key: string): string => `r-${sha256(key)}.json`
const textsName = (key: string, target: string, translator: TranslatorId): string =>
  `t-${sha256([key, target, translator, TRANSLATION_VERSION].join('\n'))}.json`

export class DiskCache implements Cache {
  private readonly folder: string
  private readonly limits: CacheLimits
  private writing = new Set<Promise<void>>()
  /** Goes up when everything is deleted: what was being saved at that moment is not kept. */
  private round = 0
  private saves = 0
  private looking: Promise<void> | null = null
  /** The size of all the files, once they have been looked at. */
  private total: number | null = null

  constructor(folder: string, limits: CacheLimits = LIMITS) {
    this.folder = folder
    this.limits = limits
  }

  reading(key: string): Promise<ReadPage | null> {
    return this.load(readingName(key), (saved) => checkPage(saved.page))
  }

  saveReading(key: string, page: ReadPage): Promise<void> {
    return this.save(readingName(key), { page })
  }

  texts(key: string, target: string, translator: TranslatorId): Promise<Texts | null> {
    return this.load(textsName(key, target, translator), (saved) => checkTexts(saved.texts))
  }

  /** All the texts of a page (`sounds` included, when they were asked for), never some of them. */
  saveTexts(key: string, target: string, translator: TranslatorId, texts: Texts): Promise<void> {
    return this.save(textsName(key, target, translator), { texts: [...texts] })
  }

  /** In bytes. The folder is only looked through the first time. */
  async size(): Promise<number> {
    if (this.total === null) await this.look()
    return this.total ?? 0
  }

  /** Deletes everything that is saved or being saved. */
  async clear(): Promise<void> {
    this.round++
    await Promise.allSettled(this.writing)
    await this.looking
    for (const name of await this.names()) await this.remove(name)
    this.total = null // (it is looked at again: a file may have been in use)
  }

  private async load<T>(
    name: string,
    check: (saved: Record<string, unknown>) => T | null
  ): Promise<T | null> {
    const path = join(this.folder, name)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch {
      return null
    }
    try {
      const saved: unknown = JSON.parse(text)
      const value = isFields(saved) ? check(saved) : null
      if (value !== null) {
        this.used(path)
        return value
      }
    } catch {
      // damaged
    }
    await this.remove(name)
    return null
  }

  /** The time of a file is when it was last used, give or take an hour, so most uses cost nothing. */
  private used(path: string): void {
    const now = new Date()
    stat(path)
      .then((file) => (now.getTime() - file.mtimeMs > HOUR ? utimes(path, now, now) : undefined))
      .catch(() => undefined)
  }

  private save(name: string, value: object): Promise<void> {
    const work = this.write(name, JSON.stringify(value), this.round).then(() => {
      this.writing.delete(work)
      if (this.saves++ % this.limits.every === 0) void this.look()
    })
    this.writing.add(work)
    return work
  }

  private async write(name: string, text: string, round: number): Promise<void> {
    const path = join(this.folder, name)
    // (a name of its own: two windows can save the same page at once)
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await mkdir(this.folder, { recursive: true })
      const old = await stat(path).catch(() => null)
      await writeFile(temporary, text)
      if (round === this.round) {
        await rename(temporary, path)
        if (this.total !== null) this.total += Buffer.byteLength(text) - (old?.size ?? 0)
        return
      }
    } catch {
      // not saved this time
    }
    await unlink(temporary).catch(() => undefined)
  }

  private async names(): Promise<string[]> {
    const all = await readdir(this.folder).catch((): string[] => [])
    return all.filter((name) => SAVED.test(name) || TEMPORARY.test(name))
  }

  private async remove(name: string): Promise<void> {
    await unlink(join(this.folder, name)).catch(() => undefined)
  }

  /** Works out the size, and deletes what is too much. */
  private look(): Promise<void> {
    this.looking ??= this.lookThrough().finally(() => {
      this.looking = null
    })
    return this.looking
  }

  private async lookThrough(): Promise<void> {
    const files: { name: string; size: number; time: number }[] = []
    let total = 0
    const names = await this.names()
    // A few at a time, so nothing else waits for the disk because of this
    for (let i = 0; i < names.length; i += 32) {
      const some = names.slice(i, i + 32)
      const found = await Promise.all(
        some.map((name) => stat(join(this.folder, name)).catch(() => null))
      )
      for (const [at, name] of some.entries()) {
        const file = found[at]
        if (!file) continue
        if (SAVED.test(name)) {
          files.push({ name, size: file.size, time: file.mtimeMs })
          total += file.size
        } else if (Date.now() - file.mtimeMs > HOUR) {
          await this.remove(name) // left behind when Yomi was stopped
        }
      }
    }
    if (total > this.limits.most) {
      files.sort((a, b) => a.time - b.time)
      for (const file of files) {
        if (total <= this.limits.after) break
        await this.remove(file.name)
        total -= file.size
      }
    }
    this.total = total
  }
}
