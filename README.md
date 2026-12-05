# step3 CAD

<p><img src="docs/step3-cad.svg" alt="step3 CAD logo" width="159" height="58"></p>

[![License: MPL 2.0](https://img.shields.io/badge/License-MPL--2.0-426799)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/wayri/step1)](https://github.com/wayri/step1/releases/latest)
[![Chrome Web Store](https://img.shields.io/badge/Chrome-Web%20Store-426799?logo=googlechrome)](https://chromewebstore.google.com/detail/step1-cad-viewer-preview/cpbagpgkkonncpljllbpcboimhcjechj)
[![WebView guide](https://img.shields.io/badge/step3c-WebView-426799)](https://step1-cad-viewer.yawarore720.chatgpt.site/webview.html)

[Product site](https://step1-cad-viewer.yawarore720.chatgpt.site/) · [Wayri project page](https://wayri.github.io/step3-cad/) · [GitHub Pages](https://wayri.github.io/step1/) · [WebView documentation](https://step1-cad-viewer.yawarore720.chatgpt.site/webview.html) · [Releases](https://github.com/wayri/step1/releases/latest)

step3 CAD is a loopback CAD inspection, modeling and drawing workspace. The browser
can view STEP meshes and drawings. Native solid modeling and exact geometric
queries use a separate local FreeCAD runtime. Review engineering results before
using them in design or manufacturing decisions.

## What you can do

- Inspect STEP assemblies with component isolation, cross sections, annotations, and measurements.
- Open engineering drawings, including PDF, SVG, and supported ASCII DXF files.
- Save a portable `.step3` inspection project with its source and view settings. Legacy `.step1` projects still open.
- Use the local native workspace for exact geometry queries and experimental editing with FreeCAD.

## step3c WebView

The development SDK `@wayri/step3c-webview` embeds a local viewer and exposes commands to open files, fit the viewport and move a model section. A scoped, read-only HTTP API and one MCP tool share a discoverable catalog for project metadata, native jobs and existing static gap results. The SDK is available as a local development package. [Read setup, examples and current coverage](https://step1-cad-viewer.yawarore720.chatgpt.site/webview.html).

## Use with an AI assistant

Use the [step3 CAD skill](.agents/skills/step3-cad/SKILL.md) for model and drawing inspection, saved views, and WebView integration. Open the repository in Codex, Gemini CLI, or GitHub Copilot to use the shared workspace skill. Claude Code can use the [project entry](.claude/skills/step3-cad/SKILL.md) with `/step3-cad`.

For assistants that accept files or URLs, provide [SKILL.md](https://raw.githubusercontent.com/wayri/step1/main/.agents/skills/step3-cad/SKILL.md) or the [public assistant resource index](https://wayri.github.io/step1/llms.txt). WebView and MCP commands depend on the installed build and sources shared with the session.

## Start locally

Use Python 3.10 or later and a current WebGL-capable browser. Clone the source
repository or extract an archive to a writable directory. Set up the runtime
as described below, then run this command from the application directory.

```text
python -B server.py
```

Open http://localhost:8769/. Use `--port PORT` to change the port. The server
listens on IPv4 loopback. Keep it local. Uploaded inputs and generated files can
be written into the local workspace. GitHub imports contact GitHub when requested.

The offline archive includes its browser dependencies. For a Git clone or the
source-only ZIP, first run:

```text
npm install --prefix .runtime --no-save --ignore-scripts --omit=optional three@0.171.0 pdfjs-dist@6.4.299
python -B setup_runtime.py
```

Use Node.js 22 or newer for the bootstrap and optional JavaScript tests. This
installs browser assets on demand. Native FreeCAD can import STEP immediately.
To enable browser-only STEP import, also build and stage the pinned OpenCascade
WebAssembly pair as documented in [THIRD-PARTY.md](THIRD-PARTY.md), or extract
the complete offline ZIP instead.

For native modeling and geometric measurements, use a FreeCAD Python executable
with FreeCAD, Part and Mesh modules available. Pass the executable explicitly
if automatic detection does not find it:

```text
python -B server.py --freecad-python "PATH/TO/FREECAD/PYTHON"
```

PDF generation uses ReportLab in the Python runtime performing the generation,
with Pillow for image-backed sheets. Blender is optional for Cycles rendering.
STEP1 uses the installed KiCad Python environment for PCB operations. Set
`STEP1_KICAD_PYTHON` to the Python executable that can import `pcbnew` when
the Windows KiCad 10 default path does not apply. A KiCad 10.0.6 Windows STEP
export crash has been observed on several boards. The optional external ECAD
review renderer is separately installed. Open a synthetic sample to explore
without an external account. The bundled synthetic gearbox is an inspection
model.

## Move, rotate, and set units

**Editing in mech Step is experimental.** Work on a copy and verify geometry
and placement before using edited models in production.

In mech Step, select a body to show the move handles. Choose **Rotate** to show
the rotation rings. Drag an axis or ring. While dragging, press **Tab** or
start typing to enter an exact distance or angle. Use **Enter** to apply or
**Escape** to cancel. The viewport retains its framing when the model rebuilds.

Use **Settings** to select millimetres, centimetres, metres, or inches, and
degrees or radians. Choose the decimal precision, trailing zeroes and
decimal separator. Geometry and inspection JSON retain millimetres and degrees.

## Annotate an inspection view

Use **Annotate view** in the 3D toolbar to draw pen strokes, point with arrows,
or place text. Select **Done** to navigate normally. Use **Annotate view** again
to return to the marked camera. Portable STEP1 projects preserve the markup,
and PNG exports include visible marks.

## Development

The browser app loads native ES modules directly. There is no application
bundling step for this distribution. Use browser dev tools and run the focused
tests below after setting up the runtime.

```text
node --test test_mech_sketch.mjs test_mechanism.mjs test_step1_archive.mjs test_units.mjs
```

Run `python -B -m unittest test_ecad_geometry test_ecad_mechanical` with
FreeCAD Python for the native checks.

New inspection projects use `.step3`. Legacy `.step1` projects remain readable. See [the project format](STEP1-FORMAT.md) for the project archive format and
[THIRD-PARTY.md](THIRD-PARTY.md) for dependency notices and the WebAssembly
build. The top-level [LICENSE](LICENSE) applies to the STEP1 application source
listed in [MPL-FILES.txt](MPL-FILES.txt). Separately identified components and
samples retain their stated terms.
