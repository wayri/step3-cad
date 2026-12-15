# step3 CAD

<p><img src="docs/step3-cad.svg" alt="step3 CAD logo" width="159" height="58"></p>

[![License: MPL 2.0](https://img.shields.io/badge/License-MPL--2.0-426799)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/wayri/step3-cad)](https://github.com/wayri/step3-cad/releases/latest)
[![Chrome Web Store](https://img.shields.io/badge/Chrome-Web%20Store-426799?logo=googlechrome)](https://chromewebstore.google.com/detail/step1-cad-viewer-preview/cpbagpgkkonncpljllbpcboimhcjechj)
[![WebView guide](https://img.shields.io/badge/step3c-WebView-426799)](https://wayri.github.io/step3-cad/webview.html)

[Product site](https://wayri.github.io/step3-cad/) · [Wayri project page](https://wayri.github.io/projects/step3-cad/) · [WebView documentation](https://wayri.github.io/step3-cad/webview.html) · [Releases](https://github.com/wayri/step3-cad/releases/latest)

step3 CAD is a loopback CAD inspection, modeling and drawing workspace. The browser
can view STEP meshes and drawings. Native solid modeling and exact geometric
queries use a separate local FreeCAD runtime. Review engineering results before
using them in design or manufacturing decisions.

## Measure a drawing

Open a drawing and press **M** or use the ruler on the right. Choose a mode in the bottom bar. Middle-drag to pan, scroll to zoom and press Esc to stop measuring.

| Mode | Pick |
| --- | --- |
| Distance and X/Y offsets | Two points |
| Edge length, radius or diameter | An edge, circle or arc as applicable |
| Annular ring | Two concentric circles for inner/outer diameters, radial width and annular area |
| Parallel width | Two parallel straight edges for perpendicular spacing between their supporting lines |
| Angle | Three points with the vertex second |
| Calibrate | Enter a known distance in mm and pick its two ends |

DXF auto snap finds centers, corners, edge projections, midpoints, arc endpoints, quadrants, nearby straight-line intersections and perpendicular feet. Use the snap menu to restrict targets or pick freely. Hidden layers, text, omitted and simplified entities are excluded. Supported DXF insertion units are converted to your display units. **du** means unscaled drawing units.

PDF, SVG and images use rendered pixels and manual picks for distance and angle. Calibrate against a known dimension on each page before estimating physical lengths. Check the scale in the region of interest. Dimensions are temporary and separate from exported annotations.

## Updates and assembly analysis

**Help → About** shows the installed build. Store installations follow the browser's update settings. Close saved viewer tabs to let a pending update finish. Local and unpacked builds can check GitHub manually or opt into daily checks while open. Those checks only read public release metadata.

For automatic installation in a clean HTTPS clone of this repository, use `python -B update_workspace.py` instead of `python -B server.py`. This opts into running the latest official release on startup. It only fast-forwards main to a stable release commit. It skips modified workspaces and flagged runtime changes. ZIP installations still require a manual download. Back up projects before upgrading.

**DFM & Review → Analyze parts** ranks components by estimated mass. Select a row to highlight it. The calculation uses assigned or imported density, falling back to the process default. An explicit density overrides all parts in scope. Open surfaces are excluded. Negative X/Y/Z margins indicate that the current orientation exceeds the process envelope. Bounding boxes only screen for possible interference.

**Quick Review → Show Bounds & COM** uses mesh tetrahedra. The marker uses a uniform density when any density is missing. Open meshes have no marker. Rerun the checks after moving parts.

## [Version 0.2.15](https://github.com/wayri/step3-cad/releases/tag/v0.2.15)

[Chrome](https://chromewebstore.google.com/detail/cpbagpgkkonncpljllbpcboimhcjechj) · [Firefox](https://addons.mozilla.org/firefox/addon/step1-cad-viewer/) · [Offline workspace](https://github.com/wayri/step3-cad/releases/download/v0.2.15/step3-cad-v0.2.15-offline.zip)

![New project templates in step3 CAD](docs/assets/new-project.png)

1. Choose **New project**, name it and start with a part, an assembly or a blank design.
2. Add a part, then use **Arrange** to rename, move, rotate or duplicate it. Copies keep their orientation.
3. Press **Ctrl+S** or choose **Download project**. Reopen the `.step3` file to continue arranging components.

Editing is experimental. New designs save positioned meshes, colors, review views and a faceted STEP copy. Sketch history, constraints and motion definitions are excluded. See [format limits](STEP3-FORMAT.md). Store versions may lag the GitHub release.

### WebView SDK 0.3.0

- Discover native parts and saved review views without knowing their IDs in advance.
- Page through a live model's components and faces, select a face in the browser embed,
  and capture it with the current view.

## Version 0.2.13

- Export planar faces to DXF, or start a new editable face-profile project.
- Use step3c WebView to watch live model state, extract planar profiles, and
  take PNG snapshots on demand.
- Read saved review evidence and page native face metadata through the
  scoped HTTP API or compact MCP tool.

## Review and modeling improvements

- Save multiple named review views with independent markup, cameras, sections
  and component visibility. Share an offline HTML report or reopen a STEP
  model with its review gallery in an interactive .step3 project.
- Cross-select between the assembly tree, Arrange panel and viewport. The
  navigation cube supports opposite views, roll and camera recall.
- Experimental browser modeling supports viewport sketches, extrusions,
  capped revolutions and numeric placement controls.

- Inspection adds source colors, browser exploded previews, and viewport
  picking improvements. Collision-checked removal and exact BRep analysis
  use the native engine.
- Assembly Studio includes browser mesh modeling, generated mechanism
  examples, KiCad board previews, and faceted STEP and GLB export. Design,
  simulation, and mesh-based clearance and DFM checks are experimental.
- Fabrication includes STL and 3MF output, print-mesh checks, and a single-bend
  sheet-metal bracket with flat DXF export.
- The WebView embed, scoped read-only HTTP/MCP tools, and SDK source are
  included. API and MCP capabilities depend on the installed build.

Browser file-size limits are input guards. Successful loading and interaction
also depend on decoded geometry, available memory, and graphics resources.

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
step3 CAD uses the installed KiCad Python environment for PCB operations. Set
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
to return to the marked camera. Portable `.step3` projects preserve the markup,
and PNG exports include visible marks.

## Use with an AI assistant

Use the [step3 CAD skill](.agents/skills/step3-cad/SKILL.md) for inspection,
saved views, and WebView integration. Codex, Gemini CLI, and GitHub Copilot
can discover the shared workspace skill. Claude Code has a
[project skill entry](.claude/skills/step3-cad/SKILL.md) for the same workflow.
For an assistant without a workspace skill loader, provide the skill file or
the [public assistant resource index](https://wayri.github.io/step3-cad/llms.txt).

## Work from a synced or network drive

In supported Chromium builds, choose **Open** and select your project in the
system picker. Google Drive for desktop, OneDrive, Dropbox, and mounted network
shares can be used where they appear in that picker.

Open a STEP file and choose **Save project** to create a `.step3` archive
in that folder. When a `.step3` archive is opened with the system picker,
**Save project** writes back to the selected file and **Save project as…**
chooses a different destination. A legacy `.step1` archive saves as a new
`.step3` file. The viewer checks for external file changes before committing
an in-place write. The desktop drive client handles syncing and version
conflicts between devices. Use **Download inspection project** in browsers
that do not expose a writable picker. A direct cloud account login is separate.

## Development

The [step3c WebView SDK](WEBVIEW-SDK.md) includes a browser embed and a Node
client for the scoped loopback API. The API and the
[single MCP tool](WEBVIEW-MCP.md) share one operation catalog.

The browser app loads native ES modules directly. There is no application
bundling step for this distribution. Use browser dev tools and run the focused
tests below after setting up the runtime.

```text
node --test test_mech_sketch.mjs test_mechanism.mjs test_step1_archive.mjs test_units.mjs
```

Run `python -B -m unittest test_ecad_geometry test_ecad_mechanical` with
FreeCAD Python for the native checks.

See [STEP3-FORMAT.md](STEP3-FORMAT.md) for the project archive format and
[THIRD-PARTY.md](THIRD-PARTY.md) for dependency notices and the WebAssembly
build. The top-level [LICENSE](LICENSE) applies to the step3 CAD application source
listed in [MPL-FILES.txt](MPL-FILES.txt). Separately identified components and
samples retain their stated terms.
