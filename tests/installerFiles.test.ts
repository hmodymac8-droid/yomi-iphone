import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const config = readFileSync('electron-builder.yml', 'utf8').replace(/\r\n/g, '\n')

test('only the list at the top says what goes in the installer', () => {
  // electron-builder keeps a platform's own "files" apart from the list at the top. When it only has things to leave
  // out, it starts with everything, so all that the list at the top leaves out (.env files, .git…) is put in again.
  const lists = [...config.matchAll(/^( *)files:/gm)].map((m) => m[1])
  assert.deepEqual(lists, [''], 'one "files:", at the top')
})

test('what is private, or only for making Yomi, is left out of the installer', () => {
  const list = /^files:\n((?: {2}.*\n)+)/m.exec(config)?.[1] ?? ''
  for (const rule of [
    '!{.env,.env.*,.npmrc,pnpm-lock.yaml}',
    '!.claude/**',
    '!web-data/**',
    '!supabase/**',
    '!docs/**',
    '!tests/**',
    '!tools/**'
  ])
    assert.ok(list.includes(`- '${rule}'`), rule)
  const rules = list.match(/^ {2}- .*$/gm) ?? []
  assert.ok(
    rules.length > 10 && rules.every((rule) => rule.startsWith("  - '!")),
    'only what to leave out'
  )
})
