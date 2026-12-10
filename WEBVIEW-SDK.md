# step3c WebView

The [npm SDK](webview-sdk/README.md) lives alongside the viewer and local
service. It includes the browser embed and the Node client. Keep the package
and the viewer service together when testing changes to the embed protocol.

## Embed a local viewer

Start the viewer with the embedding page's exact origin:

```text
python -B server.py --webview-origin http://127.0.0.1:5173
```

Use the [SDK example](webview-sdk/README.md#browser-embed) to mount the viewer
from that origin. The host can pass a local browser File, get a document
summary, fit the view, and control a model cross section. The embed handles
STEP and STL as display meshes and supports portable inspection archives and
the viewer's drawing formats. For HTTPS-to-loopback deployments, browser
local-network permissions can apply.

## Call the local service

Set `STEP3C_WEBVIEW_TOKEN` to a randomly generated base64url secret of 32–128
characters in the service and trusted client environments. Start the service:

```text
python -B server.py --webview-api --webview-project inspection=review.step3
```

Call `POST /api/webview/v1` with `Content-Type: application/json`,
`Authorization: Bearer <token>`, and a body such as
`{"operation":"catalog.list","args":{"limit":5}}`. A successful response wraps
the compact result in `{"result":…}`. Call `catalog.describe` with the operation
name for its schema and availability. Use `--webview-document ID` or
`--webview-job ID` to share explicit native sources. The API does not accept
browser CORS requests. Use the browser embed for host-page actions and keep
the bearer in a trusted local process.

The [MCP coverage table](WEBVIEW-MCP.md#current-coverage) also applies to this
HTTP API. It covers read-only inspection of shared projects, saved modeling
documents, native job status, and existing static gap results. The browser
embed has its own viewport controls.

## Build the npm package

Run from this directory with Node.js 22 or later:

```text
npm --prefix webview-sdk test
npm pack ./webview-sdk
```

The package is dependency-free and includes TypeScript declarations. Install
the resulting tarball in a consuming project to try it locally.

## Verify the integration

With the browser runtime assets staged, run `node webview-qa/browser.mjs`.
Set `WEBVIEW_QA_CHROME` if Chrome lives outside its default Windows install
path. The test uses two loopback origins and a fresh browser profile. It
checks the live API, origin restrictions, STEP import and section controls,
DXF viewing, and malformed-file recovery.
