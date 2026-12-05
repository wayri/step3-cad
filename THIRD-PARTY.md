# Third-party components and samples

step3 CAD application files listed in MPL-FILES.txt are copyright © 2026 Yawar B
(wayri) and are offered under Mozilla Public License 2.0. Copies of the
third-party license texts accompany the relevant assets.

- Three.js 0.171.0 uses the MIT license. Module assets and controls in
  `vendor/three/` come from the npm package `three`.
- Mozilla PDF.js 6.4.299 uses Apache-2.0. `vendor/pdfjs/` contains the PDF.js
  worker, viewer library and display assets. Its CMaps, fonts and WASM
  subdirectories document additional rights for those components.
- `engine/occt/` contains the replaceable browser STEP importer pair, built
  from occt-import-js 0.0.23 and Open CASCADE Technology. The respective
  LGPL-2.1, Open CASCADE exception and Emscripten terms appear under
  `licenses/occt/`. Recipients can replace the JavaScript and WASM together
  and may reverse engineer them for debugging their modifications.
- The bundled synthetic samples in `fixtures/` are supplied by Yawar B (wayri)
  for application demonstration and evaluation. They are separate from the
  application source grant.
- FreeCAD, Blender, KiCad, ReportLab and Pillow are optional external
  applications or dependencies distributed separately under their own terms.

## Browser STEP importer corresponding source

The offline archive has both upstream source tarballs under `occt-source/`.
For a source-only package, download the same pinned archives and verify the
SHA-256 values below.

| File | Pinned source | SHA-256 |
| --- | --- | --- |
| importer.tar.gz | [occt-import-js](https://codeload.github.com/kovacsv/occt-import-js/tar.gz/c2148e54b456b571238d35cac037d304053d64b2) | `2bd3799b2ac56cbf3f0df6300a51c8890e137bd001462702b356f621e33ff192` |
| occt.tar.gz | [OCCT](https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/d2abb6d844231cb8f29be6894440874a4700e4a5) | `2715d89a1bc44dfd34dab88f729c445ea93f6b57d6539b0c89614a80ae144a6c` |

Unpack the importer into a source directory named `importer`. Unpack the OCCT
archive into `importer/occt`. Strip the top-level archive directory in each
case. Activate Emscripten 3.1.69 and ensure Ninja 1.13.2 is on the executable
search path. From the directory containing `importer`, run:

```text
emcmake cmake -S importer -B occt-build -G Ninja -DEMSCRIPTEN=1 -DCMAKE_BUILD_TYPE=Release -DCMAKE_NINJA_FORCE_RESPONSE_FILE=ON -DCMAKE_EXE_LINKER_FLAGS=-sDYNAMIC_EXECUTION=0
cmake --build occt-build --parallel 4
```

Copy the resulting `occt-import-js.js` and `occt-import-js.wasm` into
`engine/occt/` in the step3 CAD distribution. Set `-sDYNAMIC_EXECUTION=0` so the
worker loads under the application's Content Security Policy.
