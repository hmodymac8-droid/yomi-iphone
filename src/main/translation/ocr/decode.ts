// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import sharp, { type Metadata } from 'sharp'
import { TranslationError } from '../../../core/translation/types'
import type { Picture } from './picture'

/** The largest file, and the most pixels, a page may have. */
export const MAX_BYTES = 40 * 1024 * 1024
export const MAX_PIXELS = 40_000_000

sharp.cache(false)
sharp.concurrency(1)

/** Opens a page picture (JPEG, PNG, WebP, AVIF, GIF: its first frame), turned the way the reader shows it. */
export async function decode(bytes: Uint8Array): Promise<Picture> {
  if (bytes.length > MAX_BYTES) throw new TranslationError('too-large')
  let meta: Metadata
  try {
    meta = await sharp(bytes, { limitInputPixels: false }).metadata()
  } catch {
    throw new TranslationError('bad-image')
  }
  // (known before the picture is unpacked: a small file can unpack to gigabytes)
  if (!meta.width || !meta.height) throw new TranslationError('bad-image')
  if (meta.width * meta.height > MAX_PIXELS) throw new TranslationError('too-large')
  try {
    const { data, info } = await sharp(bytes, {
      limitInputPixels: MAX_PIXELS,
      sequentialRead: true,
      failOn: 'error'
    })
      .autoOrient()
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 3) throw new TranslationError('bad-image')
    return {
      width: info.width,
      height: info.height,
      data: new Uint8Array(data.buffer, data.byteOffset, data.length)
    }
  } catch (e) {
    throw e instanceof TranslationError ? e : new TranslationError('bad-image')
  }
}
