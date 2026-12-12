# step3c WebView SDK

`@wayri/step3c-webview` is an ESM package with TypeScript declarations. `createClient` calls the authenticated loopback API from Node. `mountViewer` embeds the local browser viewer and sends commands to its frame.

## Node API

For step3 CAD 0.2.14, install the matching 0.3.0 release archive with npm.

```sh
npm install https://github.com/wayri/step3-cad/releases/download/v0.2.14/wayri-step3c-webview-0.3.0.tgz
```

The embedded viewer uses the STEP payload of a saved design. Open it in the standalone workspace to edit Assembly Studio placements. The embed supports inspection and selection.

Start the local viewer with WebView API access enabled and a loopback HTTP address. Keep the bearer token in an environment variable available to the Node process.

```js
import { createClient } from "@wayri/step3c-webview";

const client = createClient({
  baseUrl: "http://127.0.0.1:8769",
  token: process.env.STEP3C_WEBVIEW_TOKEN,
});

const catalog = await client.call("catalog.list", { limit: 5 }, { timeoutMs: 5_000 });
console.log(catalog);
```

Use `catalog.describe` with an operation name to retrieve the current argument schema. The running server controls available operations and which sources it shares. `call` returns the response's `result` value and throws a `WebViewError` with `code` and HTTP `status` for API errors. It also accepts an optional abort signal. Network and abort failures propagate from `fetch`.

The API accepts no browser CORS requests. Keep its token in a trusted local process and out of browser JavaScript, iframe configuration, URLs and logs. The client only accepts a loopback HTTP origin and sends the token in the `Authorization` header. It omits cookies and rejects redirects.

## Browser embed

Configure the local server to allow the embedding page's exact origin with `--webview-origin`. Host that page over HTTPS or on a separate loopback HTTP origin. A browser may require Local Network Access permission when an HTTPS page embeds a local address. Give the host container width and height, and size its iframe to fit.

```html
<style>
  #viewer { height: 32rem; }
  #viewer iframe { border: 0; width: 100%; height: 100%; }
</style>
<input id="cad-file" type="file">
<div id="viewer"></div>
<script type="module" src="./review.js"></script>
```

```js
// review.js, resolved with a bundler or import map
import { mountViewer } from "@wayri/step3c-webview";

const viewer = mountViewer(document.querySelector("#viewer"), {
  baseUrl: "http://127.0.0.1:8769",
});

await viewer.ready;
document.querySelector("#cad-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (file) {
    await viewer.open(file);
    await viewer.fit();
    console.log(await viewer.describe());
    await viewer.section({ enabled: true, axis: "z", fraction: 0.5 });
  }
});
```

`open` accepts a selected browser `File`. `section` accepts `enabled`, an optional `x`, `y` or `z` axis, an optional `fraction` between zero and one, and an optional `flip` flag. `describe` reports whether the viewer is empty or displays a drawing or model. Model descriptions include display mesh counts and section state. On success, `open`, `fit` and `section` return the updated description. `timeoutMs` applies separately to readiness and to each command and defaults to 30 seconds. A timeout stops waiting for the reply. Call `destroy()` when removing the embed to reject pending calls and clear listeners. The embed sends and accepts messages only for the configured viewer origin and its own frame. It uses no API bearer token.

For a loaded 3D model, use `components()` and `faces({part})` to find
references. Both take optional `offset` and `limit` (1–20) and return
`nextOffset`, or null when you reach the end. Use `select({part, face})`
to highlight a face on a visible part, or `select({part: null})` to clear
the selection. `watch(listener)` streams changes to the camera, section
and selection. `snapshot(maxSide)` returns a PNG with matching view state.
`extractFace({part, face})` returns a DXF Blob and editable planar profile
based on the display mesh. Re-enumerate IDs after opening a different model.
