/*
 * Gets ready what Yomi downloads to read pages: the models in resources/translation-models (not in git), checked, with
 * their licences, in web-data/files. Then:
 *   npx wrangler deploy     (from web/files)
 *
 * Yomi looks for them by version (MODELS_VERSION) and checks their SHA-256. The files of a version must never change,
 * and older versions must stay online as long as someone may use the Yomi that asks for them: this only adds to what
 * is in web-data/files, and a deploy puts online exactly what is there.
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MODEL_FILES, MODELS_VERSION } from '../src/main/translation/models.ts'

const from = 'resources/translation-models'
const site = 'web-data/files'
const to = join(site, 'translation', MODELS_VERSION)
const sha256 = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex')

for (const { name, bytes, sha256: right } of MODEL_FILES) {
  const data = readFileSync(join(from, name))
  if (data.length !== bytes || sha256(join(from, name)) !== right)
    throw new Error(`${name} is not the right file`)
}
mkdirSync(to, { recursive: true })
for (const { name, sha256: right } of MODEL_FILES) {
  const path = join(to, name)
  if (existsSync(path) && sha256(path) !== right) throw new Error(`${path} must not change`)
  copyFileSync(join(from, name), path)
}
copyFileSync('docs/translation/THIRD-PARTY.md', join(to, 'THIRD-PARTY.md'))
copyFileSync('docs/translation/licences/RapidOCR-LICENSE.txt', join(to, 'LICENSE.txt'))
copyFileSync('docs/translation/licences/RapidOCR-MODEL_LICENSES.md', join(to, 'MODEL_LICENSES.md'))
writeFileSync(
  join(site, '_headers'),
  [
    '/translation/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    "  Content-Security-Policy: default-src 'none'; sandbox",
    '  X-Content-Type-Options: nosniff',
    ''
  ].join('\n')
)
console.log(`ready: ${to}`)
