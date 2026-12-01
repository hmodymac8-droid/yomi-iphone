import { useEffect, useState } from 'react'
import { useRowFit } from '../useRowFit'
import type { SearchHit } from '../../../preload/index.d'
import { coverSrc, fallbackCover, type OpenSeries } from '../lib'
import { num, t } from '../i18n'

/** One title card (the same card as Discover). `note` replaces the site line (e.g. a MyAnimeList score). */
export function HitCard({
  h,
  onOpen,
  note
}: {
  h: SearchHit
  onOpen: (s: OpenSeries) => void
  note?: string
}): React.JSX.Element {
  return (
    <button className="card small" onClick={() => onOpen(h)}>
      <div className="cover" data-letter={h.title.trim().slice(0, 1).toUpperCase()}>
        {h.cover ? (
          <img
            loading="lazy"
            decoding="async"
            src={coverSrc(h.cover, h.coverReferer)}
            onError={(e) => fallbackCover(e, h.coverFallback, h.coverReferer)}
          />
        ) : (
          <div className="ph">{h.title.trim().slice(0, 1).toUpperCase()}</div>
        )}
      </div>
      <div className="name" title={h.title}>
        {h.title}
      </div>
      <div className="from">
        {note ??
          (h.entries.length > 1
            ? t('{n} sites', { n: num(h.entries.length) })
            : h.entries[0]?.sourceName)}
      </div>
    </button>
  )
}

/** One row of title cards (the same cards as Discover), for "Similar" and "Because you read". */
export function HitStrip({
  label,
  hits,
  onOpen
}: {
  label: React.ReactNode
  hits: SearchHit[]
  onOpen: (s: OpenSeries) => void
}): React.JSX.Element | null {
  // one row that fits the window; "Show all" opens the rest as a grid
  const [all, setAll] = useState(false)
  const [rowRef, cols] = useRowFit()
  if (hits.length === 0) return null
  return (
    <section className="continue similar">
      <div className="meta fithead">
        <span>{label}</span>
        {(all || hits.length > cols) && (
          <button className="mini fitmore" onClick={() => setAll(!all)}>
            {all ? t('Show fewer') : t('Show all {n}', { n: num(hits.length) })}
          </button>
        )}
      </div>
      <div ref={rowRef} className={all ? 'fitgrid' : 'fitrow'}>
        {hits.map((h) => (
          <HitCard key={h.key} h={h} onOpen={onOpen} />
        ))}
      </div>
    </section>
  )
}

/** How many similar titles show before "Show all". */
const SIMILAR_FIRST = 6

/** "Similar on your sites" for a series page: AniList's recommendations that you can open. */
export function SimilarRow({
  title,
  seriesUrl,
  onOpen
}: {
  title: string
  seriesUrl: string
  onOpen: (s: OpenSeries) => void
}): React.JSX.Element | null {
  // the answer remembers which title it is for, so a new title never shows the previous one's row
  const [got, setGot] = useState<{ for: string; hits: SearchHit[] }>({ for: '', hits: [] })
  const want = `${title}|${seriesUrl}`
  useEffect(() => {
    let cancelled = false
    if (!title) return
    void window.api
      .recsSimilar(title, seriesUrl)
      .then((h) => !cancelled && setGot({ for: want, hits: h }))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [title, seriesUrl, want])
  const hits = got.for === want ? got.hits : []
  // folded by default (remembered), and a handful at first: "Show all" opens the rest
  const [open, setOpen] = useState(() => localStorage.getItem('similar.open') === '1')
  // "Show all" belongs to this title only: another series opens with a handful again
  const [allFor, setAllFor] = useState('')
  const all = allFor === want
  if (hits.length === 0) return null
  const shown = all ? hits : hits.slice(0, SIMILAR_FIRST)
  return (
    <section className="similar fold">
      <button
        className="foldhead"
        aria-expanded={open}
        onClick={() => {
          localStorage.setItem('similar.open', open ? '0' : '1')
          setOpen(!open)
        }}
      >
        <span className={`chev${open ? ' on' : ''}`} aria-hidden="true">
          ▸
        </span>
        {t('Similar on your sites')} <small>{num(hits.length)}</small>
      </button>
      {open && (
        <div className={all ? 'simgrid' : 'simrow'}>
          {shown.map((h) => (
            <HitCard key={h.key} h={h} onOpen={onOpen} />
          ))}
          {hits.length > SIMILAR_FIRST && (
            <button className="simmore" onClick={() => setAllFor(all ? '' : want)}>
              {all ? t('Show fewer') : t('Show all {n}', { n: num(hits.length) })}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** "Because you read X" rows for Discover. */
export function BecauseYouRead({
  onOpen
}: {
  onOpen: (s: OpenSeries) => void
}): React.JSX.Element | null {
  const [rows, setRows] = useState<{ title: string; hits: SearchHit[] }[]>([])
  useEffect(() => {
    let cancelled = false
    let fresh = false
    // the rows shown last time first, while today's are worked out
    void window.api
      .recsBecause(true)
      .then((r) => !cancelled && !fresh && setRows(r))
      .catch(() => undefined)
    void window.api
      .recsBecause()
      .then((r) => {
        fresh = true
        if (!cancelled) setRows(r)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <>
      {rows.map((r) => (
        <HitStrip
          key={r.title}
          label={
            <>
              {t('Because you read')} <em>{r.title}</em>
            </>
          }
          hits={r.hits}
          onOpen={onOpen}
        />
      ))}
    </>
  )
}
