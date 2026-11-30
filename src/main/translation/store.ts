// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
/*
 * What is kept in Yomi's data folder besides its own settings: what the reader chose for some
 * series, and their own keys, encrypted. It knows nothing of Electron, so the tests can use it.
 */
import { join } from 'node:path'
import type { SeriesTranslation } from '../../core/translation/api'
import { TRANSLATORS } from '../../core/translation/translators/index'
import type { TranslatorId } from '../../core/translation/types'
import { checkSeries, isFields, isSeries } from './validate'

/** The series chosen for longest ago are forgotten first. */
export const MAX_SERIES_CHOICES = 2000

/** Encrypts and decrypts. null: that cannot be done safely on this computer. */
export interface Safe {
  encrypt(text: string): string | null
  decrypt(text: string): string | null
}

/** How Yomi reads and writes its data files: readJson and writeAtomic of safefile.ts. */
export interface Files {
  read(path: string): unknown
  write(path: string, text: string): void
}

const load = (files: Files, path: string): [string, unknown][] => {
  const saved = files.read(path)
  return isFields(saved) ? Object.entries(saved) : []
}

const save = (files: Files, path: string, values: Map<string, unknown>): void =>
  files.write(path, JSON.stringify(Object.fromEntries(values)))

export class SeriesChoices {
  private readonly path: string
  private readonly files: Files
  private choices: Map<string, SeriesTranslation> | null = null

  constructor(folder: string, files: Files) {
    this.files = files
    this.path = join(folder, 'translation-series.json')
  }

  private all(): Map<string, SeriesTranslation> {
    this.choices ??= new Map(
      load(this.files, this.path)
        .filter(([series]) => isSeries(series))
        .map(([series, choice]) => [series, checkSeries(choice)])
    )
    return this.choices
  }

  get(series: string): SeriesTranslation {
    return this.all().get(series) ?? {}
  }

  set(series: string, choice: SeriesTranslation): void {
    const all = this.all()
    all.delete(series) // (so it becomes the last one)
    if (Object.keys(choice).length > 0) all.set(series, choice)
    for (const oldest of all.keys()) {
      if (all.size <= MAX_SERIES_CHOICES) break
      all.delete(oldest)
    }
    save(this.files, this.path, all)
  }
}

export class Keys {
  private readonly path: string
  private readonly files: Files
  private readonly safe: Safe
  /** Still encrypted. */
  private saved: Map<TranslatorId, string> | null = null

  constructor(folder: string, files: Files, safe: Safe) {
    this.files = files
    // Not ".json": safefile.ts would keep copies of it, and bring a key back after it was removed
    this.path = join(folder, 'translation-keys.dat')
    this.safe = safe
  }

  private all(): Map<TranslatorId, string> {
    if (!this.saved) {
      const entries = new Map(load(this.files, this.path))
      this.saved = new Map()
      for (const { id, needsKey } of TRANSLATORS) {
        const key = entries.get(id)
        if (needsKey && typeof key === 'string') this.saved.set(id, key)
      }
    }
    return this.saved
  }

  /** The translators whose key is saved. */
  list(): TranslatorId[] {
    return [...this.all().keys()]
  }

  get(translator: TranslatorId): string | undefined {
    const key = this.all().get(translator)
    return key === undefined ? undefined : (this.safe.decrypt(key) ?? undefined)
  }

  /** '' removes it. False when it is not a key, or cannot be kept encrypted: nothing changes. */
  set(translator: TranslatorId, key: string): boolean {
    const clean = key.trim()
    const all = this.all()
    if (clean === '') {
      if (all.delete(translator)) save(this.files, this.path, all)
      return true
    }
    const needed = TRANSLATORS.some((t) => t.id === translator && t.needsKey)
    if (!needed || !/^[\x21-\x7E]{1,500}$/.test(clean)) return false
    const encrypted = this.safe.encrypt(clean)
    if (encrypted === null) return false
    all.set(translator, encrypted)
    save(this.files, this.path, all)
    return true
  }
}
