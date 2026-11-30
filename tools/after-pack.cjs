/*
 * electron-builder runs this on each version of the app, before the installer is made. The build fails when something
 * the page translation needs is missing, or when anything is inside that isn't part of Yomi (private files above all).
 */
const { existsSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const asar = require('@electron/asar')

/** All that may be at the top of the app. */
const PARTS = ['node_modules', 'out', 'package.json', 'resources']
const ARCH = { 1: 'x64', 3: 'arm64' }

function check(resources, arch) {
  const wrong = []
  const { files } = asar.getRawHeader(join(resources, 'app.asar')).header
  for (const name of Object.keys(files))
    if (!PARTS.includes(name)) wrong.push(`${name} must not be in the app`)
  if (files.resources?.files['translation-models'])
    wrong.push('the models must not be in the app: they are downloaded')

  const native = join(resources, 'app.asar.unpacked/node_modules')
  const runtime = join(native, 'onnxruntime-node/bin/napi-v6')
  const needed = [
    join(runtime, `win32/${arch}/onnxruntime.dll`),
    join(runtime, `win32/${arch}/onnxruntime_binding.node`),
    join(native, `@img/sharp-win32-${arch}/lib/libvips-42.dll`),
    join(resources, 'translation-notices/LICENSE-KIT.md'),
    join(resources, 'translation-notices/THIRD-PARTY.md'),
    join(resources, 'translation-notices/licences/onnxruntime-ThirdPartyNotices.txt')
  ]
  for (const file of needed) if (!existsSync(file)) wrong.push(`${file} is missing`)
  const list = (folder) => (existsSync(folder) ? readdirSync(folder) : [])
  if (!list(join(native, `@img/sharp-win32-${arch}/lib`)).some((f) => f.endsWith('.node')))
    wrong.push(`sharp for ${arch} is missing (npm run native:arm64 adds the one for ARM)`)

  // only what this kind of computer uses
  const others = [
    ...list(runtime).filter((f) => f !== 'win32'),
    ...list(join(runtime, 'win32')).filter((f) => f !== arch),
    ...list(join(native, '@img')).filter(
      (f) => f.startsWith('sharp-') && f !== `sharp-win32-${arch}`
    )
  ]
  for (const name of others) wrong.push(`${name} is for another kind of computer`)
  return wrong
}

module.exports = async ({ electronPlatformName, appOutDir, arch }) => {
  if (electronPlatformName !== 'win32') return
  const wrong = check(join(appOutDir, 'resources'), ARCH[arch])
  if (wrong.length > 0)
    throw new Error(`This build of Yomi (${ARCH[arch]}) is wrong:\n- ${wrong.join('\n- ')}`)
  console.log(`  • checked what is in the app  arch=${ARCH[arch]}`)
}
