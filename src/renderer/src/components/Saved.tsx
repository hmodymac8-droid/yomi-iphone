import { useEffect, useMemo, useState } from 'react'
import type { DownloadItem } from '../../../preload/index.d'
import { chapterNumber, localPage, savedCover, type OpenChapter, type OpenSeries } from '../lib'
import { num, t } from '../i18n'
import { Icon } from './Icon'

interface Props {
  onRead: (s: OpenSeries, c: OpenChapter) => void
  onOpen: (s: OpenSeries) => void
}

// in reading order; ones without a number keep the order they were saved in
const byChapter = (a: DownloadItem, b: DownloadItem): number => {
  const x = chapterNumber(a.chapterTitle)
  const y = chapterNumber(b.chapterTitle)
  return x !== null && y !== null && x !== y ? x - y : a.queuedAt - b.queuedAt
}

/** True while there is no internet. */
function useOffline(): boolean {
  const [offline, setOffline] = useState(navigator.onLine === false)
  useEffect(() => {
    const look = (): void => setOffline(navigator.onLine === false)
    window.addEventListener('online', look)
    window.addEventListener('offline', look)
    return () => {
      window.removeEventListener('online', look)
      window.removeEventListener('offline', look)
    }
  }, [])
  return offline
}

/** The series' saved cover, else the first saved page. */
function Cover({
  seriesUrl,
  first
}: {
  seriesUrl: string
  first: DownloadItem
}): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    void savedCover(seriesUrl).then((c) => !gone && setSrc(c))
    return () => {
      gone = true
    }
  }, [seriesUrl])
  const page = localPage(first, first.files[0])
  return (
    <span className="savedcover">
      {src && <img src={src} alt="" onError={() => src !== page && setSrc(page)} />}
    </span>
  )
}

/** The website's Downloads screen: chapters saved in this browser (src/web/downloads.ts). */
export default function Saved({ onRead, onOpen }: Props): React.JSX.Element {
  const [items, setItems] = useState<Record<string, DownloadItem> | null>(null)
  const [paused, setPaused] = useState(false)
  const [covers, setCovers] = useState<Record<string, { cover: string; referer: string }>>({})
  const [siteNames, setSiteNames] = useState<Record<string, string>>({})
  const offline = useOffline()

  useEffect(() => {
    let gone = false
    const look = (): void =>
      void window.api.downloadGetPaused().then((p) => {
        if (!gone) setPaused(p)
      })
    look()
    void window.api
      .downloadList()
      .then((l) => !gone && setItems(Object.fromEntries(l.map((i) => [i.id, i]))))
    void Promise.all([window.api.progressRecent(1000), window.api.followList()]).then(
      ([recent, follows]) =>
        !gone &&
        setCovers(
          Object.fromEntries(
            [...recent, ...follows].map((x) => [
              x.seriesUrl,
              { cover: x.cover, referer: x.coverReferer }
            ])
          )
        )
    )
    void window.api.listSources().then(
      (l) => !gone && setSiteNames(Object.fromEntries(l.map((s) => [s.id, s.name]))),
      () => undefined
    )
    const off = window.api.onDownload((i) => {
      setItems((prev) => {
        const next = { ...prev }
        if (i.status === 'removed') delete next[i.id]
        else next[i.id] = i
        return next
      })
      if (i.status === 'error') look() // (no room left: everything else is put on hold)
    })
    return () => {
      gone = true
      off()
    }
  }, [])

  const all = useMemo(
    () => Object.values(items ?? {}).sort((a, b) => a.queuedAt - b.queuedAt),
    [items]
  )
  const waiting = all.filter((i) => i.status !== 'done')
  const failed = waiting.filter((i) => i.status === 'error')
  const titles = useMemo(() => {
    const m = new Map<string, DownloadItem[]>()
    for (const i of all)
      if (i.status === 'done') m.set(i.seriesUrl, [...(m.get(i.seriesUrl) ?? []), i])
    // the one saved last comes first
    return [...m.values()].reverse().map((l) => l.sort(byChapter))
  }, [all])

  const seriesOf = (i: DownloadItem): OpenSeries => ({
    title: i.seriesTitle,
    cover: covers[i.seriesUrl]?.cover ?? '',
    coverReferer: covers[i.seriesUrl]?.referer ?? i.referer,
    entries: [
      {
        sourceId: i.sourceId,
        sourceName: siteNames[i.sourceId] ?? i.sourceId,
        url: i.seriesUrl
      }
    ]
  })
  // Next and Previous move through this title's saved chapters
  const read = (i: DownloadItem, list: DownloadItem[]): void =>
    onRead(seriesOf(i), {
      url: i.id,
      title: i.chapterTitle,
      chapters: [...list].reverse().map((x) => ({ title: x.chapterTitle, url: x.id })),
      referer: i.referer,
      seriesUrl: i.seriesUrl,
      sourceId: i.sourceId
    })
  const remove = (list: DownloadItem[], name: string): void => {
    const what = list.length === 1 ? list[0].chapterTitle : name
    const body =
      list.length === 1
        ? t('1 chapter will be removed from this device. This cannot be undone.')
        : t('{n} chapters will be removed from this device. This cannot be undone.', {
            n: num(list.length)
          })
    if (window.confirm(`${t('Delete {what}?', { what })}\n\n${body}`))
      void window.api.downloadRemoveMany(list.map((i) => i.id))
  }
  const retry = (list: DownloadItem[]): void =>
    void window.api
      .downloadEnqueue(
        list.map((i) => ({
          chapterUrl: i.id,
          alts: i.urls.slice(1),
          chapterTitle: i.chapterTitle,
          seriesUrl: i.seriesUrl,
          seriesTitle: i.seriesTitle,
          sourceId: i.sourceId,
          referer: i.referer
        }))
      )
      .then(() => window.api.downloadGetPaused())
      .then(setPaused)

  const state = (i: DownloadItem): string =>
    i.status === 'error'
      ? t(i.error ?? 'Failed')
      : i.status === 'downloading'
        ? i.total
          ? `${Math.round((i.done / i.total) * 100)}%`
          : t('Starting')
        : t('Waiting')

  return (
    <div className="series saved">
      <div className="pagehead">
        <div>
          <h1>{t('Downloads')}</h1>
          <p>{t('Chapters saved on this device. They open without the internet.')}</p>
        </div>
      </div>
      {offline && (
        <div className="savednote" role="status">
          {t("You're offline. You can read everything saved here.")}
        </div>
      )}

      {waiting.length > 0 && (
        <section className="savedqueue">
          <div className="savedhead">
            <h2>{t('Being saved')}</h2>
            {failed.length > 0 && (
              <button className="mini" disabled={offline} onClick={() => retry(failed)}>
                {t('Try again')}
              </button>
            )}
            {waiting.length > failed.length && (
              <button
                className="mini"
                onClick={() => void window.api.downloadSetPaused(!paused).then(setPaused)}
              >
                {paused ? t('Resume') : t('Pause')}
              </button>
            )}
          </div>
          <p className="sub">
            {paused
              ? t('On hold. Press Resume to go on.')
              : offline
                ? t('It goes on when the internet is back.')
                : t('Keep Yomi open until it is done.')}
          </p>
          {waiting.map((i) => (
            <div key={i.id} className="savedrow">
              <span className="savedname">
                <b dir="auto">{i.chapterTitle}</b>
                <small dir="auto">{i.seriesTitle}</small>
                {i.status === 'error' && <small className="bad">{state(i)}</small>}
              </span>
              {i.status !== 'error' && <span className="sub">{state(i)}</span>}
              <button
                className="iconbtn"
                aria-label={t('Remove')}
                title={t('Remove')}
                onClick={() => void window.api.downloadRemove(i.id)}
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
        </section>
      )}

      {items && all.length === 0 && (
        <div className="hint">
          {t('Nothing saved yet. Open a series and press ⬇ beside a chapter.')}
        </div>
      )}

      {titles.map((list) => {
        const name = list[0].seriesTitle
        return (
          <details key={list[0].seriesUrl} className="savedtitle" open={titles.length === 1}>
            <summary>
              <Cover seriesUrl={list[0].seriesUrl} first={list[0]} />
              <span className="savedname">
                <b dir="auto">{name}</b>
                <small>
                  {list.length === 1 ? t('1 chapter') : t('{n} chapters', { n: num(list.length) })}
                </small>
              </span>
              <Icon name="right" />
            </summary>
            {list.map((i) => (
              <div key={i.id} className="savedrow">
                <button className="savedname" onClick={() => read(i, list)}>
                  <b dir="auto">{i.chapterTitle}</b>
                </button>
                <button
                  className="iconbtn"
                  aria-label={t('Delete {what}?', { what: i.chapterTitle })}
                  title={t('Delete')}
                  onClick={() => remove([i], name)}
                >
                  <Icon name="x" />
                </button>
              </div>
            ))}
            <div className="savedact">
              {!offline && (
                <button className="mini" onClick={() => onOpen(seriesOf(list[0]))}>
                  {t('Open series page')}
                </button>
              )}
              <button className="mini danger" onClick={() => remove(list, name)}>
                {t('Delete this title')}
              </button>
            </div>
          </details>
        )
      })}
    </div>
  )
}
