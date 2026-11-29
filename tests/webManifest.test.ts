import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

test('the website can be installed: every icon it names is there, in the size it says', () => {
  const m = JSON.parse(readFileSync('src/web/public/manifest.webmanifest', 'utf8')) as {
    icons: { src: string; sizes: string; purpose?: string }[]
    display: string
    start_url: string
    scope: string
  }
  assert.deepEqual([m.display, m.start_url, m.scope], ['standalone', '/', '/'])
  const icons = [...m.icons, { src: '/apple-touch-icon.png', sizes: '180x180' }]
  for (const icon of icons) {
    const png = readFileSync('src/web/public' + icon.src)
    assert.equal(png.toString('latin1', 1, 4), 'PNG', icon.src)
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, icon.src)
  }
  for (const size of ['192x192', '512x512'])
    assert.ok(
      m.icons.some((i) => i.sizes === size && !i.purpose),
      size
    )
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'))
  const html = readFileSync('src/web/index.html', 'utf8')
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/)
})
