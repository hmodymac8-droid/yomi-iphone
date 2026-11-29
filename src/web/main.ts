/*
 * The web version's starting point: the app's own screens (src/renderer), with window.api answered in the browser
 * (api.ts) instead of by the Windows app.
 */
import { chapterReader, newsReader, webApi, webImage } from './api'
import { anySaved, coverKey, startDownloads } from './downloads'
import { startUpdates } from './updates'
import { installApi, startInstall } from './install'
import { accountApi, startAccount } from './account'

const w = window as unknown as {
  api: unknown
  yomiWebImage: typeof webImage
  yomiAccount: typeof accountApi
  yomiInstall: typeof installApi
  yomiSaved: { any: typeof anySaved; cover: typeof coverKey }
}
w.api = webApi
w.yomiWebImage = webImage
w.yomiAccount = accountApi
w.yomiInstall = installApi
w.yomiSaved = { any: anySaved, cover: coverKey }
startInstall()
// (the theme is applied before the screens draw, as the app's own page does)
try {
  document.documentElement.classList.add(
    localStorage.getItem('yomi-theme') === 'light' ? 'light' : 'dark'
  )
} catch {
  document.documentElement.classList.add('dark')
}
document.documentElement.classList.add('web')

startAccount()
startUpdates(newsReader)
startDownloads(chapterReader)
void import('../renderer/src/main')
