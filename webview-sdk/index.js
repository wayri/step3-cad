/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const protocol = "step3c-webview/1";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const defaultTimeoutMs = 30_000;
const maximumTimeoutMs = 300_000;

function loopbackOrigin(baseUrl) {
  if (typeof baseUrl !== "string") {
    throw new TypeError("baseUrl must be a loopback HTTP origin");
  }
  const url = new URL(baseUrl);
  if (url.protocol !== "http:" || !loopbackHosts.has(url.hostname) || url.href !== `${url.origin}/`) {
    throw new TypeError("baseUrl must be a loopback HTTP origin with no credentials, path, query or fragment");
  }
  return url.origin;
}

function validateTimeout(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maximumTimeoutMs) {
    throw new RangeError(`timeoutMs must be an integer between 1 and ${maximumTimeoutMs}`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class WebViewError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "WebViewError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

function readError(value, status) {
  if (isRecord(value) && typeof value.code === "string" && typeof value.message === "string") {
    return new WebViewError(value.code, value.message, status);
  }
  return undefined;
}

export function createClient({ baseUrl, token, fetch: fetchRequest = globalThis.fetch }) {
  const endpoint = `${loopbackOrigin(baseUrl)}/api/webview/v1`;
  if (typeof token !== "string" || token !== token.trim() || !/^[A-Za-z0-9._~+\/-]+=*$/u.test(token)) {
    throw new TypeError("A valid WebView bearer token is required");
  }
  if (typeof fetchRequest !== "function") throw new TypeError("A fetch implementation is required");

  return {
    async call(operation, args = {}, { signal, timeoutMs } = {}) {
      if (typeof operation !== "string" || !operation || operation !== operation.trim()) {
        throw new TypeError("operation must be a non-empty command name");
      }
      if (!isRecord(args)) throw new TypeError("args must be an object");
      if (timeoutMs !== undefined) {
        validateTimeout(timeoutMs);
        const timeout = AbortSignal.timeout(timeoutMs);
        signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      }

      const response = await fetchRequest(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ operation, args }),
        credentials: "omit",
        redirect: "error",
        signal,
      });
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      const error = isRecord(payload) ? readError(payload.error, response.status) : undefined;
      if (error) throw error;
      if (isRecord(payload) && typeof payload.error === "string") {
        throw new WebViewError(response.ok ? "API_ERROR" : "HTTP_ERROR", payload.error, response.status);
      }
      if (!response.ok) {
        throw new WebViewError("HTTP_ERROR", `WebView returned HTTP ${response.status}`, response.status);
      }
      if (!isRecord(payload) || Object.hasOwn(payload, "error") || !Object.hasOwn(payload, "result")) {
        throw new WebViewError("INVALID_RESPONSE", "WebView returned an invalid API response", response.status);
      }
      return payload.result;
    },
  };
}

export function mountViewer(container, { baseUrl, title = "step3c WebView", timeoutMs = defaultTimeoutMs }) {
  const document = container?.ownerDocument;
  const view = document?.defaultView;
  if (!view || !(container instanceof view.Element)) throw new TypeError("container must be an Element in a window");
  validateTimeout(timeoutMs);
  const viewerOrigin = loopbackOrigin(baseUrl);
  const parent = new URL(view.location.href);
  const safeParent = parent.protocol === "https:" || (parent.protocol === "http:" && loopbackHosts.has(parent.hostname));
  if (!safeParent || view.origin !== parent.origin) {
    throw new TypeError("The embedding page must have an HTTPS or loopback HTTP origin");
  }
  if (parent.origin === viewerOrigin) throw new TypeError("The embedding page must be cross-origin from the viewer");
  if (typeof title !== "string" || !title.trim()) throw new TypeError("title must be a non-empty string");

  const frame = document.createElement("iframe");
  frame.title = title;
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-downloads");
  frame.referrerPolicy = "no-referrer";
  const viewerUrl = new URL("/webview", viewerOrigin);
  viewerUrl.searchParams.set("parentOrigin", parent.origin);
  frame.src = viewerUrl.href;

  const pending = new Map();
  let stateListener;
  let nextId = 0;
  let failure;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A caller can destroy an embed without awaiting the readiness promise.
  ready.catch(() => {});
  const readyTimer = view.setTimeout(() => {
    close(new WebViewError("TIMEOUT", "Timed out waiting for the WebView to become ready"));
  }, timeoutMs);

  function close(error) {
    if (failure) return;
    failure = error;
    view.clearTimeout(readyTimer);
    view.removeEventListener("message", receive);
    frame.remove();
    rejectReady(error);
    for (const request of pending.values()) {
      view.clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
    stateListener = undefined;
  }

  function receive(event) {
    const source = frame.contentWindow;
    if (!source || event.source !== source || event.origin !== viewerOrigin) return;
    const message = event.data;
    if (!isRecord(message) || message.protocol !== protocol) return;
    if (message.event === "ready") {
      view.clearTimeout(readyTimer);
      resolveReady();
      return;
    }
    if (message.event === "view.state" && isRecord(message.state)) {
      stateListener?.(message.state);
      return;
    }

    const request = pending.get(message.id);
    if (!request) return;
    const error = readError(message.error);
    const hasError = Object.hasOwn(message, "error");
    const hasResult = Object.hasOwn(message, "result");
    if (hasError === hasResult || (hasError && !error)) return;
    view.clearTimeout(request.timer);
    pending.delete(message.id);
    if (error) request.reject(error);
    else request.resolve(message.result);
  }

  async function call(operation, args = {}) {
    await ready;
    if (failure) throw failure;
    const target = frame.contentWindow;
    if (!target) throw new WebViewError("FRAME_UNAVAILABLE", "The WebView frame is unavailable");
    const id = String(++nextId);
    return new Promise((resolve, reject) => {
      const timer = view.setTimeout(() => {
        pending.delete(id);
        reject(new WebViewError("TIMEOUT", `Timed out waiting for ${operation}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        target.postMessage({ protocol, id, operation, args }, viewerOrigin);
      } catch (error) {
        view.clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  view.addEventListener("message", receive);
  try {
    container.append(frame);
  } catch (error) {
    close(error);
    throw error;
  }

  return {
    ready,
    async open(file) {
      // Files can originate in another same-origin frame or from a file drop.
      if (Object.prototype.toString.call(file) !== "[object File]") {
        throw new TypeError("open requires a browser File");
      }
      return call("file.open", { file });
    },
    describe: () => call("document.describe"),
    state: () => call("view.state"),
    snapshot: (maxSide = 1024) => call("view.snapshot", { maxSide }),
    extractFace: ({ part, face }) => call("face.extract", { part, face }),
    components: (page = {}) => call("model.components", page),
    faces: (reference) => call("model.faces", reference),
    select: (reference) => call("view.select", reference),
    async watch(listener) {
      if (typeof listener !== "function") throw new TypeError("watch requires a listener");
      if (stateListener) throw new Error("A view watcher is already active");
      stateListener = listener;
      try {
        await call("view.stream", { enabled: true });
      } catch (error) {
        stateListener = undefined;
        throw error;
      }
      return async () => {
        if (stateListener !== listener) return;
        if (!failure) await call("view.stream", { enabled: false });
        stateListener = undefined;
      };
    },
    fit: () => call("view.fit"),
    async section({ enabled, axis, fraction, flip } = {}) {
      if (typeof enabled !== "boolean") throw new TypeError("section requires an enabled boolean");
      if (axis !== undefined && !["x", "y", "z"].includes(axis)) {
        throw new TypeError("axis must be x, y or z");
      }
      if (fraction !== undefined && (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)) {
        throw new RangeError("fraction must be between 0 and 1");
      }
      if (flip !== undefined && typeof flip !== "boolean") throw new TypeError("flip must be a boolean");
      const args = { enabled };
      if (axis !== undefined) args.axis = axis;
      if (fraction !== undefined) args.fraction = fraction;
      if (flip !== undefined) args.flip = flip;
      return call("view.section", args);
    },
    destroy: () => close(new WebViewError("DESTROYED", "The WebView was destroyed")),
  };
}
