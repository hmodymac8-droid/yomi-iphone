/* The Windows app's ready-made sites (how each is read, worked out by hand), shared with the iPhone app. */
import type { SourceDef } from '../preload/index.d'

export const BUILTIN_SOURCES: SourceDef[] = [
  {
    id: 'manhwatop',
    name: 'ManhwaTop',
    baseUrl: 'https://manhwatop.com/',
    listTemplate: 'https://manhwatop.com/manga/page/{n}/',
    seriesRe: '^https://manhwatop\\.com/manga/[^/?#]+/?$',
    chapterRe: '/manga/[^/]+/chapter-[^/]+/?$',
    maxPages: 1200
  },
  {
    id: 'mangafreak',
    name: 'MangaFreak',
    baseUrl: 'https://ww3.mangafreak.me/',
    listTemplate: 'https://ww3.mangafreak.me/Mangalist/All/{n}',
    seriesRe: '^https://ww3\\.mangafreak\\.me/Manga/[^/?#]+$',
    chapterRe: '/Read1_',
    maxPages: 400
  },
  {
    id: 'baetoon',
    name: 'BaeToon',
    baseUrl: 'https://baetoon.com/',
    listTemplate: 'https://baetoon.com/advanced-search?page={n}',
    seriesRe: '^https://baetoon\\.com/title-detail/[^/?#]+$',
    chapterRe: '/chapter-detail/',
    maxPages: 600
  },
  {
    // Arabic and English sections side by side; chapters are named …/fsl-99/ rather than …/chapter-99/
    id: 'fastestmanga',
    name: 'Fastest Manga',
    baseUrl: 'https://www.fastestmanga.com/',
    listTemplate: 'https://www.fastestmanga.com/ar/page/{n}/',
    listTemplates: [
      'https://www.fastestmanga.com/ar/page/{n}/',
      'https://www.fastestmanga.com/en/page/{n}/'
    ],
    seriesRe: '^https://www\\.fastestmanga\\.com/(?:ar|en)/manga/[^/?#]+/?$',
    chapterRe: '/manga/[^/]+/(?:fsl|chapter)-[^/]+/?$',
    maxPages: 100
  },
  {
    // series live under /read-1/<slug>/ and chapters are …/<slug>-chap-12/
    id: 'mangaowl-io',
    name: 'MangaOwl',
    baseUrl: 'https://mangaowl.io/',
    listTemplate: 'https://mangaowl.io/manga-list/page/{n}/',
    seriesRe: '^https://mangaowl\\.io/read-1/[^/?#]+/?$',
    chapterRe: '/read-1/[^/]+/[^/]+-chap-[^/]+/?$',
    maxPages: 60
  }
]
