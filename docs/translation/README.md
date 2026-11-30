# The page translation in Yomi

Manga translation based on the method of [EchoSub Lens](https://github.com/mPhpMaster/echo-sub-lens) by Mohammad
Al-Safadi.

- [`LICENSE-KIT.md`](LICENSE-KIT.md): the terms his code is used under, **as they were proposed**, so it still calls
  itself a draft. On 29 November 2026 the owner of Yomi said that both sides had agreed to it in writing. The agreement
  itself, with their names, is kept by them and is not in this repository.
- [`THIRD-PARTY.md`](THIRD-PARTY.md) and [`licences/`](licences): the work of others, with its licences. Both, with this
  file and the terms, are installed with Yomi (Settings → Translation → Licences).

## How Yomi's version is different

- Only Google, MyMemory and DeepL can be chosen. When Google says "too many requests", Yomi waits: it does not turn to
  another of Google's services.
- **No usage data goes to Microsoft.** Its builds of onnxruntime collect it unless `ORT_DISABLE_TELEMETRY=1` is set
  before they start. Yomi always sets it, and its reading process refuses to load onnxruntime without it.
- **The models (43 MB) are not in the installer.** They are downloaded when someone asks for them in the settings, from
  `yomi-files.yomi-reader.workers.dev`, and their SHA-256 is checked. `npm run translation:files` gets them ready, then
  `npx wrangler deploy` in `web/files` puts them online. The files of a version must never change.
- A PC without Microsoft's Visual C++ runtime is told so, with a link to Microsoft's own installer.
- Two bubbles that touch, with lines at the same height, are no longer mixed up.
- **Every rule about what goes in the installer is in the main `files:` list** of `electron-builder.yml`. A list of its
  own under `win:` puts back all that the main one leaves out, private files too. `tools/after-pack.cjs` checks every
  build, and `tools/native-arm64.mjs` adds sharp's files for ARM.

## Not tried yet

ARM64, a PC without the Visual C++ runtime, and real chapters in Japanese, Korean or Chinese.
