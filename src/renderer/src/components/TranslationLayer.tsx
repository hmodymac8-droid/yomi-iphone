// Copyright (C) 2026 Mohammad Al-Safadi. Used in Yomi with permission: see LICENSE-KIT.md.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TranslatedPage } from '../../../core/translation/api'
import { largestFit } from '../../../core/translation/layout'
import {
  LINE_HEIGHT,
  NO_CROP,
  asWritten,
  eraseMore,
  growBox,
  isOutside,
  pictureIn,
  shownRect,
  shownShape,
  splittable,
  startSize,
  textDirection,
  type Crop
} from '../../../core/translation/place'
import type { Bubble, Rect, Rgb } from '../../../core/translation/types'
import { useTranslatedPage } from '../useChapterTranslation'

const WEIGHT = 600
/** Yomi's own fonts (see --font-sans), the one for the language first. */
const fontFor = (language: string): string =>
  textDirection(language) === 'rtl'
    ? "'Noto Sans Arabic Variable', 'Segoe UI', sans-serif"
    : "'DM Sans Variable', 'Noto Sans Arabic Variable', system-ui, 'Segoe UI', sans-serif"

// ---- the fonts --------------------------------------------------------------------

const lettersOf = (page: TranslatedPage): string => page.translations.join('')
const sampleOf = (page: TranslatedPage): string => `${WEIGHT} 16px ${fontFor(page.target)}`

/**
 * The page, once the letters it needs have arrived: laid out with other letters, its lines would be too long or too
 * short. Until then the last one that was ready stays.
 */
function useWithLetters(page: TranslatedPage): TranslatedPage | null {
  const [ready, setReady] = useState(() =>
    document.fonts.check(sampleOf(page), lettersOf(page)) ? page : null
  )
  useEffect(() => {
    let cancelled = false
    // (a font that can't be loaded is replaced by the next one, when measuring too)
    void document.fonts
      .load(sampleOf(page), lettersOf(page))
      .catch(() => undefined)
      .then(() => document.fonts.ready)
      .then(() => !cancelled && setReady(page))
    return () => {
      cancelled = true
    }
  }, [page])
  return ready
}

// ---- the layout -------------------------------------------------------------------

interface Laid {
  /** Painted behind the text, for a text that is not in a bubble. */
  box: Rect | null
  size: number
  lines: string[]
  /** The middle of the text. */
  x: number
  y: number
}

let pen: CanvasRenderingContext2D | null = null
function widthAt(text: string, size: number, font: string): number {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen) return text.length * size
  pen.font = `${WEIGHT} ${size}px ${font}`
  return pen.measureText(text).width
}

const MAX_LAID = 400
const laidOut = new Map<string, Laid>()

/** Where the text of a bubble goes. Kept, as the same bubbles are drawn again and again while scrolling. */
function layOut(
  bubble: Bubble,
  text: string,
  language: string,
  crop: Crop,
  w: number,
  h: number
): Laid {
  const font = fontFor(language)
  const key = JSON.stringify([text, language, font, w, h, crop, bubble])
  const old = laidOut.get(key)
  if (old) return old

  const measure = (s: string, size: number): number => widthAt(asWritten(s, language), size, font)
  const words = splittable(text, language)
  const box = shownRect(bubble.box, crop, w, h)
  const x = box[0] + box[2] / 2
  const y = box[1] + box[3] / 2
  const start = startSize(bubble.size, crop, w)
  const inside = largestFit(words, measure, shownShape(bubble.shape, crop, w, h), x, y, start)
  let laid: Laid
  if (inside) laid = { ...inside, box: null, x, y }
  else {
    const { rect, size, lines } = growBox(words, measure, box, w, h, start)
    laid = { box: rect, size, lines, x: rect[0] + rect[2] / 2, y: rect[1] + rect[3] / 2 }
  }
  laid.lines = laid.lines.map((line) => asWritten(line, language))
  if (laidOut.size >= MAX_LAID) laidOut.clear()
  laidOut.set(key, laid)
  return laid
}

const rgb = (c: Rgb): string => `rgb(${c.join(' ')})`
/** `more`: pixels added to each side. */
const at = ([left, top, width, height]: Rect, more = 0): React.CSSProperties => ({
  left: left - more,
  top: top - more,
  width: width + 2 * more,
  height: height + 2 * more
})

/** The translated bubbles of a page that is shown at this size. */
function Bubbles({
  page,
  crop,
  w,
  h
}: {
  page: TranslatedPage
  crop: Crop
  w: number
  h: number
}): React.JSX.Element {
  // Their original is still shown: it must not be painted over together with the bubble beside it
  const keep = page.bubbles.flatMap((bubble, i) =>
    page.translations[i]?.trim() ? [] : [bubble.box, ...bubble.erase]
  )
  const drawn = page.bubbles.flatMap((bubble, i) => {
    const text = page.translations[i]?.trim()
    // Nothing to write: the original stays as it is
    if (!text || isOutside(shownRect(bubble.box, crop, w, h), w, h)) return []
    return [{ i, bubble, laid: layOut(bubble, text, page.target, crop, w, h) }]
  })
  return (
    <>
      {/* everything is painted over before anything is written, so that no bubble hides the text of another */}
      {drawn.map(({ i, bubble, laid }) => (
        <div key={i} style={{ '--tbg': rgb(bubble.background) } as React.CSSProperties}>
          {bubble.erase.map((rect, n) => (
            <div key={n} className="terase" style={at(shownRect(rect, crop, w, h), 1)} />
          ))}
          {eraseMore(bubble, keep, page.width, page.height).map((rect, n) => (
            <div key={'more' + n} className="terase" style={at(shownRect(rect, crop, w, h))} />
          ))}
          {laid.box && <div className="terase tbox" style={at(laid.box)} />}
        </div>
      ))}
      {drawn.map(({ i, bubble, laid }) => {
        const height = laid.lines.length * laid.size * LINE_HEIGHT
        return (
          <div
            key={i}
            className="ttext"
            dir={textDirection(page.target)}
            lang={page.target}
            style={{
              // (wider than the text on both sides, so it stays in the middle and never makes new lines)
              ...at([laid.x - w, laid.y - height / 2, 2 * w, height]),
              color: rgb(bubble.colour),
              fontFamily: fontFor(page.target),
              fontSize: laid.size,
              fontWeight: WEIGHT,
              lineHeight: LINE_HEIGHT
            }}
          >
            {laid.lines.map((line, n) => (
              <div key={n}>{line}</div>
            ))}
          </div>
        )
      })}
    </>
  )
}

// ---- where the picture is ---------------------------------------------------------

interface Place {
  /** The inside of the picture's element, from the top-left corner of .pageinner. */
  left: number
  top: number
  w: number
  h: number
  near: boolean
}

/** Called when a picture changes size, or comes near the screen or leaves it. */
const watched = new Map<Element, (near?: boolean) => void>()
let sizes: ResizeObserver | undefined
/** What watches for pictures coming near, for each scrolling area. */
const nearby = new WeakMap<Element, IntersectionObserver>()

/** Pictures this many screens away are drawn already. */
const NEAR = 1

function watch(img: HTMLElement, cb: (place: Place) => void): () => void {
  const root = img.closest('.reader')
  const page = img.getBoundingClientRect()
  const screen = root?.getBoundingClientRect()
  let near =
    !screen ||
    (page.bottom > screen.top - NEAR * screen.height &&
      page.top < screen.bottom + NEAR * screen.height)
  const tell = (nowNear = near): void => {
    near = nowNear
    const { width, height } = img.getBoundingClientRect()
    const { clientLeft: left, clientTop: top } = img
    cb({ left, top, w: width - 2 * left, h: height - 2 * top, near })
  }
  watched.set(img, tell)
  sizes ??= new ResizeObserver((list) => list.forEach((e) => watched.get(e.target)?.()))
  sizes.observe(img)
  let seen: IntersectionObserver | undefined
  if (root) {
    seen = nearby.get(root)
    if (!seen) {
      seen = new IntersectionObserver(
        (list) => list.forEach((e) => watched.get(e.target)?.(e.isIntersecting)),
        { root, rootMargin: `${NEAR * 100}% 0px` }
      )
      nearby.set(root, seen)
    }
    seen.observe(img)
  }
  tell() // (at once, so it is drawn together with its picture)
  return () => {
    watched.delete(img)
    sizes?.unobserve(img)
    seen?.unobserve(img)
  }
}

interface Props {
  /** The address of the picture beside it. */
  src: string
  /** What is cut off its borders. */
  crop?: Crop | null
  /** The whole picture is shown, with bars beside it if need be (.page.fit-height). */
  contain?: boolean
}

/** The translation of a page, over its picture: goes after the picture in .pageinner. */
export default function TranslationLayer({ src, ...props }: Props): React.JSX.Element | null {
  const page = useTranslatedPage(src)
  return page && <Layer page={page} {...props} />
}

function Layer({
  page,
  crop,
  contain = false
}: Omit<Props, 'src'> & { page: TranslatedPage }): React.JSX.Element {
  const layer = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const ready = useWithLetters(page)
  useLayoutEffect(() => {
    const img = layer.current?.parentElement?.querySelector<HTMLElement>('.page')
    return img ? watch(img, setPlace) : undefined
  }, [])

  const cut = crop ?? NO_CROP
  const ratio = (page.width * (1 - cut.l - cut.r)) / (page.height * (1 - cut.t - cut.b))
  const [x, y, w, h] = pictureIn(place?.w ?? 0, place?.h ?? 0, ratio, contain)
  return (
    <div
      className="tlayer"
      ref={layer}
      aria-hidden="true"
      style={place ? at([place.left + x, place.top + y, w, h]) : { display: 'none' }}
    >
      {ready && place?.near && w > 0 && h > 0 && <Bubbles page={ready} crop={cut} w={w} h={h} />}
    </div>
  )
}

/**
 * The same for the magnifying glass, which shows the whole picture file: laid out at the size of the page and then
 * enlarged, so its lines are the same.
 */
export function TranslationInLens({
  src,
  w,
  h,
  mag,
  left,
  top
}: {
  src: string
  w: number
  h: number
  mag: number
  left: number
  top: number
}): React.JSX.Element | null {
  const page = useTranslatedPage(src)
  return (
    page && (
      <div
        className="tinlens"
        aria-hidden="true"
        style={{ ...at([left, top, w, h]), transform: `scale(${mag})` }}
      >
        <Lettered page={page} w={w} h={h} />
      </div>
    )
  )
}

function Lettered({
  page,
  w,
  h
}: {
  page: TranslatedPage
  w: number
  h: number
}): React.JSX.Element | null {
  const ready = useWithLetters(page)
  return ready && <Bubbles page={ready} crop={NO_CROP} w={w} h={h} />
}
