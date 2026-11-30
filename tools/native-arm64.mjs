/*
 * Adds sharp's files for Windows on ARM, which npm leaves out on other computers: the one installer has both versions
 * of Yomi. Run before electron-builder ("npm run build:win" does). The package is the one in package-lock.json: its
 * address, and its hash, which must be right.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const name = 'node_modules/@img/sharp-win32-arm64'
const { version, resolved, integrity } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  .packages[name]
const here = join(name, 'package.json')

if (existsSync(here) && JSON.parse(readFileSync(here, 'utf8')).version === version) {
  console.log(`${name} ${version} is there already`)
} else {
  if (
    !resolved?.startsWith('https://registry.npmjs.org/@img/') ||
    !integrity?.startsWith('sha512-')
  )
    throw new Error('package-lock.json does not say where it is, or its hash')
  const answer = await fetch(resolved)
  if (!answer.ok) throw new Error(`${resolved}: HTTP ${answer.status}`)
  const data = Buffer.from(await answer.arrayBuffer())
  if ('sha512-' + createHash('sha512').update(data).digest('base64') !== integrity)
    throw new Error(`${resolved} is not the right file`)
  // (unpacked beside the others, so it can be moved into place in one step)
  mkdirSync('node_modules/@img', { recursive: true })
  const folder = mkdtempSync('node_modules/.sharp-arm64-')
  try {
    writeFileSync(join(folder, 'package.tgz'), data)
    execFileSync('tar', ['-xzf', 'package.tgz'], { cwd: folder, stdio: 'inherit' })
    rmSync(name, { recursive: true, force: true })
    renameSync(join(folder, 'package'), name)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  console.log(`added ${name} ${version}`)
}
