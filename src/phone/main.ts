/*
 * The iPhone app's starting point: the web version's screens (src/renderer) with window.api answered on the phone
 * (api.ts). Built with `npm run build:phone` into dist-phone/, which the iPhone project (ios/) carries.
 */
import { chapterReader, newsReader, phoneApi } from './api'
import { phoneImage } from './native'
import { phoneShelf } from './shelf'
import { startScans } from './catalog'
import { DIRECTORY_SKIP } from './filter'
import { anySaved, coverKey, startDownloads } from '../web/downloads'
import { startUpdates } from '../web/updates'
import { accountApi, startAccount } from '../web/account'

const w = window as unknown as {
  api: unknown
  yomiWebImage: typeof phoneImage
  yomiAccount: typeof accountApi
  yomiSaved: { any: typeof anySaved; cover: typeof coverKey; page: typeof phoneShelf.url }
}
w.api = phoneApi
w.yomiWebImage = phoneImage
w.yomiAccount = accountApi
w.yomiSaved = { any: anySaved, cover: coverKey, page: phoneShelf.url }
;(window as unknown as { yomiDirectorySkip: Set<string> }).yomiDirectorySkip = DIRECTORY_SKIP

// (the screen reaches under the notch and the home bar; main.css keeps the content clear of them)
document
  .querySelector('meta[name=viewport]')
  ?.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover')
try {
  document.documentElement.classList.add(
    localStorage.getItem('yomi-theme') === 'light' ? 'light' : 'dark'
  )
} catch {
  document.documentElement.classList.add('dark')
}
document.documentElement.classList.add('web', 'phone')

startAccount()
startUpdates(newsReader)
startDownloads(chapterReader, phoneShelf)
startScans()
void import('../renderer/src/main')
