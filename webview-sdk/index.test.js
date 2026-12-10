import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { createClient, mountViewer, WebViewError } from "@wayri/step3c-webview";

const protocol = "step3c-webview/1";
const baseUrl = "http://127.0.0.1:8769";

test("Node client reaches only the authenticated loopback API and decodes results", async (t) => {
  const requests = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    const { operation, args } = JSON.parse(body);
    response.setHeader("Content-Type", "application/json");
    if (operation === "catalog.list") response.end(JSON.stringify({ result: { limit: args.limit } }));
    else {
      response.writeHead(403);
      response.end(JSON.stringify({ error: { code: "OUT_OF_SCOPE", message: "Source is not shared" } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const client = createClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: "local-test-token" });
  let result;
  try {
    result = await client.call("catalog.list", { limit: 5 });
  } catch (error) {
    if (!["EACCES", "EPERM"].includes(error.cause?.code)) throw error;
    t.skip("Environment blocked connecting to the loopback listener");
    return;
  }
  assert.deepEqual(result, { limit: 5 });
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].url, "/api/webview/v1");
  assert.equal(requests[0].headers.authorization, "Bearer local-test-token");
  assert.equal(requests[0].headers["content-type"], "application/json");
  assert.equal(requests[0].headers.cookie, undefined);
  assert.deepEqual(JSON.parse(requests[0].body), { operation: "catalog.list", args: { limit: 5 } });
  await assert.rejects(client.call("scope.list"), (error) => (
    error instanceof WebViewError && error.code === "OUT_OF_SCOPE" && error.status === 403
  ));
  assert.deepEqual(JSON.parse(requests[1].body), { operation: "scope.list", args: {} });
});

test("Node client validates configuration and the request and response contracts", async () => {
  for (const url of [
    "https://127.0.0.1:8769", "http://localhost.example.com", "http://user@localhost:8769",
    "http://localhost:8769/path", "http://localhost:8769/?token=x", "http://localhost:8769/#x",
  ]) {
    assert.throws(() => createClient({ baseUrl: url, token: "test" }), /loopback HTTP origin/);
  }
  assert.throws(() => createClient({ baseUrl, token: "bad\r\nHeader: value" }), /bearer token/);
  let response = () => new Response('{"result":{"items":[]}}');
  const signal = new AbortController().signal;
  const client = createClient({
    baseUrl,
    token: "test",
    fetch: async (url, options) => {
      assert.equal(url, `${baseUrl}/api/webview/v1`);
      assert.equal(options.signal, signal);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.method, "POST");
      assert.deepEqual(options.headers, { Authorization: "Bearer test", "Content-Type": "application/json" });
      assert.deepEqual(JSON.parse(options.body), { operation: "catalog.list", args: {} });
      return response();
    },
  });
  await assert.rejects(client.call(" padded"), /command name/);
  await assert.rejects(client.call("catalog.list", []), /args must be an object/);
  await assert.rejects(client.call("catalog.list", {}, { timeoutMs: 0 }), /timeoutMs/);
  assert.deepEqual(await client.call("catalog.list", {}, { signal }), { items: [] });
  response = () => new Response('{"error":{"code":"OUT_OF_SCOPE","message":"Source is not shared"}}', { status: 403 });
  await assert.rejects(client.call("catalog.list", {}, { signal }), { code: "OUT_OF_SCOPE", status: 403 });
  response = () => new Response('{"error":"Source is not shared"}', { status: 403 });
  await assert.rejects(client.call("catalog.list", {}, { signal }), {
    code: "HTTP_ERROR", message: "Source is not shared", status: 403,
  });
  response = () => new Response('{"items":[]}', { status: 200 });
  await assert.rejects(client.call("catalog.list", {}, { signal }), { code: "INVALID_RESPONSE", status: 200 });
  response = () => new Response("Bad gateway", { status: 502 });
  await assert.rejects(client.call("catalog.list", {}, { signal }), { code: "HTTP_ERROR", status: 502 });
});

test("Node client combines a request timeout with cancellation", async () => {
  let requestSignal;
  const source = new AbortController();
  const client = createClient({
    baseUrl,
    token: "test",
    fetch: async (_, { signal }) => {
      requestSignal = signal;
      return new Response('{"result":null}');
    },
  });
  await client.call("scope.list", {}, { signal: source.signal, timeoutMs: 1_000 });
  assert.notEqual(requestSignal, source.signal);
  assert.equal(requestSignal.aborted, false);
  source.abort(new Error("cancelled"));
  assert.equal(requestSignal.reason, source.signal.reason);
});

function makeHost(parentUrl = "https://design.example:8443/review") {
  const listeners = new Set();
  const messages = [];
  const target = {
    postMessage(data, targetOrigin) {
      messages.push({ data: structuredClone(data), targetOrigin });
    },
  };
  const iframe = {
    contentWindow: target,
    setAttribute(name, value) { this[name] = value; },
    remove() { container.child = undefined; this.removed = true; },
  };
  class HostElement {
    append(child) { this.child = child; }
  }
  const container = new HostElement();
  const location = new URL(parentUrl);
  container.ownerDocument = {
    defaultView: {
      Element: HostElement,
      location,
      origin: location.origin,
      setTimeout,
      clearTimeout,
      addEventListener(type, listener) { assert.equal(type, "message"); listeners.add(listener); },
      removeEventListener(type, listener) { assert.equal(type, "message"); listeners.delete(listener); },
    },
    createElement(type) { assert.equal(type, "iframe"); return iframe; },
  };

  return {
    container, iframe, messages, listeners,
    receive(data, { source = target, origin = baseUrl } = {}) {
      for (const listener of listeners) listener({ data, source, origin });
    },
  };
}

test("iframe uses exact origins, validates messages and correlates out-of-order results", async (t) => {
  const host = makeHost();
  const viewer = mountViewer(host.container, { baseUrl, title: "Assembly review" });
  t.after(viewer.destroy);
  const childUrl = new URL(host.iframe.src);
  assert.equal(childUrl.origin, baseUrl);
  assert.equal(childUrl.pathname, "/webview");
  assert.deepEqual([...childUrl.searchParams], [["parentOrigin", "https://design.example:8443"]]);
  assert.equal(host.iframe.title, "Assembly review");
  assert.equal(host.iframe.referrerPolicy, "no-referrer");
  assert.equal(host.iframe.sandbox, "allow-scripts allow-same-origin allow-downloads");

  const description = viewer.describe();
  host.receive({ protocol, event: "ready" }, { source: {} });
  host.receive({ protocol, event: "ready" }, { origin: "http://localhost:8769" });
  host.receive({ protocol: "foreign/1", event: "ready" });
  await nextTurn();
  assert.deepEqual(host.messages, []);

  host.receive({ protocol, event: "ready" });
  await viewer.ready;
  const fit = viewer.fit();
  await nextTurn();
  const [describeMessage, fitMessage] = host.messages;
  assert.deepEqual(describeMessage, {
    data: { protocol, id: describeMessage.data.id, operation: "document.describe", args: {} }, targetOrigin: baseUrl,
  });
  assert.notEqual(fitMessage.data.id, describeMessage.data.id);
  assert.equal(fitMessage.data.operation, "view.fit");
  const drawing = { kind: "drawing", name: "sample.dxf" };
  const model = {
    kind: "model", name: "sample.step", components: 1, triangles: 12, units: "mm", fidelity: "display mesh",
    section: { enabled: false, axis: "z", fraction: 0, flip: false },
  };
  host.receive({ protocol, id: fitMessage.data.id, result: "forged" }, { source: {} });
  host.receive({ protocol, id: fitMessage.data.id, result: "wrong origin" }, { origin: "https://design.example" });
  host.receive({ protocol, id: fitMessage.data.id, result: "ambiguous", error: { code: "BAD", message: "Bad" } });
  host.receive({ protocol, id: fitMessage.data.id, result: drawing });
  host.receive({ protocol, id: describeMessage.data.id, result: { kind: "empty" } });
  assert.deepEqual(await fit, drawing);
  assert.deepEqual(await description, { kind: "empty" });

  const open = viewer.open(new File(["sample"], "sample.step"));
  const section = viewer.section({ enabled: false, axis: "z", fraction: 0, flip: false });
  const sectionError = assert.rejects(section, { code: "NO_MODEL", message: "Open a model first" });
  await nextTurn();
  const [, , fileMessage, sectionMessage] = host.messages;
  assert.equal(fileMessage.data.operation, "file.open");
  const file = fileMessage.data.args.file;
  assert.equal(file.name, "sample.step");
  assert.equal(await file.text(), "sample");
  assert.equal(sectionMessage.data.operation, "view.section");
  assert.deepEqual(sectionMessage.data.args, { enabled: false, axis: "z", fraction: 0, flip: false });
  host.receive({ protocol, id: fileMessage.data.id, result: model });
  host.receive({ protocol, id: sectionMessage.data.id, error: { code: "NO_MODEL", message: "Open a model first" } });
  assert.deepEqual(await open, model);
  await sectionError;
});

test("iframe rejects unsafe input and cleans up after timeouts and destroy", async () => {
  for (const url of ["http://design.example/", "file:///outside.html", baseUrl]) {
    assert.throws(() => mountViewer(makeHost(url).container, { baseUrl }), /origin/);
  }
  const opaque = makeHost();
  opaque.container.ownerDocument.defaultView.origin = "null";
  assert.throws(() => mountViewer(opaque.container, { baseUrl }), /origin/);
  const pendingHost = makeHost("http://127.0.0.1:8844");
  const unready = mountViewer(pendingHost.container, { baseUrl, timeoutMs: 15 });
  await assert.rejects(unready.ready, { code: "TIMEOUT" });
  assert.equal(pendingHost.iframe.removed, true);
  assert.equal(pendingHost.listeners.size, 0);

  const host = makeHost();
  const viewer = mountViewer(host.container, { baseUrl, timeoutMs: 15 });
  host.receive({ protocol, event: "ready" });
  await assert.rejects(viewer.open("sample.step"), /browser File/);
  await assert.rejects(viewer.section({ enabled: true, fraction: 1.1 }), /between 0 and 1/);
  await assert.rejects(viewer.fit(), { code: "TIMEOUT" });
  const pending = assert.rejects(viewer.describe(), { code: "DESTROYED" });
  viewer.destroy();
  viewer.destroy();
  await pending;
  await assert.rejects(viewer.fit(), { code: "DESTROYED" });
  assert.equal(host.iframe.removed, true);
  assert.equal(host.listeners.size, 0);
});
