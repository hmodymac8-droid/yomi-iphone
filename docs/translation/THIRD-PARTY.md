# The work of others in this kit

This file and the folder `licences/` stay with the code, and are installed with Yomi (Settings → Translation →
Licences).

## Included, or downloaded when translation is first turned on

### The reading models (`*.onnx`, `read.json`, `read-korean.json`): Apache-2.0

| File | Original | Source |
|---|---|---|
| `detect.onnx` | `PP-OCRv6_det_small.onnx` | RapidOCR 3.10.0 |
| `read.onnx` | `PP-OCRv6_rec_small.onnx` | RapidOCR 3.10.0 |
| `read-korean.onnx` | `korean_PP-OCRv5_rec_mobile.onnx` | RapidOCR's models (v3.10.0) |

The models come from [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) (Copyright (c) 2016 PaddlePaddle Authors.
All Rights Reserved.) and were converted to ONNX and packaged by [RapidOCR](https://github.com/RapidAI/RapidOCR):

> Converted from an official PaddleOCR model to the indicated inference format and packaged for use with RapidOCR. The
> upstream model weights are copyright Baidu and/or the applicable PaddleOCR rights holders and are licensed under the
> Apache License, Version 2.0.

Changes made here: the files were **only renamed**; their bytes are those of the originals (SHA-256 in
`src/main/translation/models.ts`, the same as in RapidOCR's own list). `read.json` and `read-korean.json` are new files: the list of characters stored inside each
reading model, copied out of it, with an empty entry added first and a space last.

RapidOCR's own notice, [`RapidOCR-MODEL_LICENSES.md`](licences/RapidOCR-MODEL_LICENSES.md), covers the two PP-OCRv6
models. **It does not list the Korean model.** The official page of that model gives its licence as Apache-2.0:
<https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec> (checked on 2026-11-29).

### Parts of `boxes.ts` and `models.ts`: Apache-2.0

The steps and numbers for preparing pictures, finding lines and reading characters in
`src/main/translation/ocr/boxes.ts` and `models.ts` follow [RapidOCR](https://github.com/RapidAI/RapidOCR)
(Copyright (c) 2021 RapidOCR Authors. All rights reserved. Copyright (c) 2021 RapidAI. All rights reserved.) and
PaddleOCR. They were **rewritten in TypeScript and changed**: they need neither OpenCV nor pyclipper, and boxes are
enlarged geometrically.

The Apache License 2.0, with RapidOCR's copyright lines: [`RapidOCR-LICENSE.txt`](licences/RapidOCR-LICENSE.txt).
Neither project had a NOTICE file on its main branch on 2026-11-29.

### A part of `google.ts`

Its last resort, Google's mobile page, uses the address and the names of the parts of that page found in
[deep-translator](https://github.com/nidhaloff/deep-translator) 1.11.4 by Nidhal Baccouri. The code was written anew.
That package gives MIT as its licence, but the licence file in it is the Apache License 2.0
([copy](licences/deep-translator-LICENSE.txt)).

## Installed with Yomi

### onnxruntime-node 1.31.1: MIT

Copyright (c) Microsoft Corporation. Its [licence](licences/onnxruntime-LICENSE.txt),
[third-party notices](licences/onnxruntime-ThirdPartyNotices.txt) and [privacy note](licences/onnxruntime-Privacy.md)
come from Microsoft's Python package of the same version, as the npm package does not contain them. Yomi turns off the
usage data the privacy note is about (`ORT_DISABLE_TELEMETRY=1`).

### sharp 0.35.5, with libvips 8.18.7: Apache-2.0 and LGPL-3.0-or-later

Copyright 2013 Lovell Fuller and others. `sharp` is under Apache-2.0 ([licence](licences/sharp-LICENSE.txt)). The
Windows package `@img/sharp-win32-x64` also contains libvips and other libraries, several under the LGPL: the list is
in [its README](licences/sharp-win32-x64-README.md), and
[that of the ARM64 package](licences/sharp-win32-arm64-README.md).

The texts of the [LGPL](licences/LGPL-3.0.txt) and the [GPL](licences/GPL-3.0.txt) are included. The source code of
these libraries, and how they are built, is at <https://github.com/lovell/sharp-libvips> (version 1.3.4). `libvips-42.dll`
is a separate file, outside `app.asar`, in `resources\app.asar.unpacked\node_modules\@img\sharp-win32-x64\lib` (or
`sharp-win32-arm64`): it can be replaced with another build of it.

### Microsoft Visual C++ runtime

onnxruntime needs it, and not every PC has it. It is not part of Yomi, which only gives the link to Microsoft's own
installer.

## Services

The translators in `src/core/translation/translators/` use services of Google, Translated (MyMemory) and
DeepL. These names and services belong to their owners, who do not endorse this code. DeepL is used
with its API and the reader's own key. Google is reached through unofficial addresses.
