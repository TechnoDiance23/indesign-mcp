import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, request as httpRequest } from "node:http";
import { afterEach, test } from "node:test";
import { createPanelHttpServer, PANEL_HTTP_HOST, PANEL_HTTP_PORT, startOptionalPanelHttpServer, startPanelHttpServer } from "../src/panel-http.js";
import { createUxpBridgeQueue } from "../src/uxp-bridge.js";

const fixtureDirectory = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));
const activeServers = new Set();

afterEach(async () => {
  await Promise.all([...activeServers].map(server => new Promise(resolve => server.close(resolve))));
  activeServers.clear();
});

// File permissions cannot make a file unreadable for root, and Windows ignores POSIX modes.
const cannotRevokeRead = process.platform === "win32" || process.getuid?.() === 0
  ? "file permissions cannot revoke read access for this account"
  : false;

async function openPanel({ webRoot, uxpBridgeQueue } = {}) {
  let host = "";
  let origin = "";
  const calls = [];
  const server = createPanelHttpServer({
    ...(webRoot ? { webRoot } : {}),
    uxpBridgeQueue,
    trustedScriptDirectory: fixtureDirectory,
    expectedHost: () => host,
    expectedOrigin: () => origin,
    getStatus: async () => ({ version: "2027", documentCount: 1, activeDocument: { name: "QA document", pages: 2, saved: true } }),
    runScript: async (filePath, relativePath) => {
      calls.push({ filePath, relativePath });
      return { ok: true };
    },
  });
  activeServers.add(server);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  host = `127.0.0.1:${address.port}`;
  origin = `http://${host}`;
  return { base: origin, host, origin, calls, server };
}

function jsonOptions(origin, body, headers = {}) {
  return {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

function requestWithRawHeaders(target, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, { method, headers }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

async function pair(base, origin) {
  const response = await fetch(`${base}/api/v1/pair`, jsonOptions(origin, {}));
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

test("panel page is served for the UXP webview with a restrictive CSP", async () => {
  const { base } = await openPanel();
  const response = await fetch(`${base}/ui`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(response.headers.get("x-frame-options"), null);
  assert.match(await response.text(), /Trusted JSX/);
});

test("pairing requires POST, exact Origin, exact Host, and JSON", async () => {
  const { base, origin } = await openPanel();

  const wrongOrigin = await fetch(`${base}/api/v1/pair`, jsonOptions("https://example.invalid", {}));
  assert.equal(wrongOrigin.status, 403);

  const missingOrigin = await fetch(`${base}/api/v1/pair`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(missingOrigin.status, 403);

  const wrongHost = await requestWithRawHeaders(`${base}/api/v1/pair`, {
    method: "POST",
    headers: { Host: "127.0.0.1:1", Origin: origin, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(wrongHost.status, 403);

  const noJson = await fetch(`${base}/api/v1/pair`, { method: "POST", headers: { Origin: origin }, body: "{}" });
  assert.equal(noJson.status, 415);

  const getPair = await fetch(`${base}/api/v1/pair`, { headers: { Origin: origin } });
  assert.equal(getPair.status, 405);

  const token = await pair(base, origin);
  assert.equal(typeof token, "string");
  assert.equal(token.length, 43);
});

test("API data requires the paired bearer and exact-origin POST", async () => {
  const { base, origin } = await openPanel();
  const token = await pair(base, origin);

  const unauthorized = await fetch(`${base}/api/v1/status`);
  assert.equal(unauthorized.status, 401);
  const unauthorizedScripts = await fetch(`${base}/api/v1/scripts`);
  assert.equal(unauthorizedScripts.status, 401);
  const unauthorizedRun = await fetch(`${base}/api/v1/scripts/run`, jsonOptions(origin, { script_path: "sample.jsx", confirm: true }));
  assert.equal(unauthorizedRun.status, 401);

  const status = await fetch(`${base}/api/v1/status`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).activeDocument.name, "QA document");

  const wrongOrigin = await fetch(`${base}/api/v1/status`, {
    headers: { Authorization: `Bearer ${token}`, Origin: "https://example.invalid" },
  });
  assert.equal(wrongOrigin.status, 403);
  const wrongHost = await requestWithRawHeaders(`${base}/api/v1/status`, {
    headers: { Authorization: `Bearer ${token}`, Host: "127.0.0.1:1" },
  });
  assert.equal(wrongHost.status, 403);

  const noOriginMutation = await fetch(`${base}/api/v1/scripts/run`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ script_path: "sample.jsx", confirm: true }),
  });
  assert.equal(noOriginMutation.status, 403);
});

test("script listing and explicit execution stay inside the trusted folder", async () => {
  const { base, origin, calls } = await openPanel();
  const token = await pair(base, origin);
  const authHeaders = { Authorization: `Bearer ${token}` };

  const listing = await fetch(`${base}/api/v1/scripts`, { headers: authHeaders });
  assert.deepEqual((await listing.json()).scripts, ["sample.jsx"]);

  const unconfirmed = await fetch(`${base}/api/v1/scripts/run`, {
    ...jsonOptions(origin, { script_path: "sample.jsx", confirm: false }),
    headers: { ...jsonOptions(origin, {}).headers, ...authHeaders },
  });
  assert.equal(unconfirmed.status, 400);

  const traversal = await fetch(`${base}/api/v1/scripts/run`, {
    ...jsonOptions(origin, { script_path: "../sample.jsx", confirm: true }),
    headers: { ...jsonOptions(origin, {}).headers, ...authHeaders },
  });
  assert.equal(traversal.status, 400);
  assert.equal(calls.length, 0);

  const success = await fetch(`${base}/api/v1/scripts/run`, {
    ...jsonOptions(origin, { script_path: "sample.jsx", confirm: true }),
    headers: { ...jsonOptions(origin, {}).headers, ...authHeaders },
  });
  assert.equal(success.status, 200);
  assert.equal((await success.json()).executed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relativePath, "sample.jsx");
  assert.equal(calls[0].filePath, fileURLToPath(new URL("./fixtures/trusted-jsx/sample.jsx", import.meta.url)));
});

test("disabled HTTP server does not require a handler or open a port", async () => {
  assert.equal(await startPanelHttpServer({ enabled: "false" }), null);
});

test("optional panel port conflicts are logged and return control to stdio startup", async t => {
  const blocker = createServer();
  try {
    await new Promise((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(PANEL_HTTP_PORT, PANEL_HTTP_HOST, resolve);
    });
  } catch (error) {
    if (error?.code === "EADDRINUSE") {
      t.skip("The optional panel port is already occupied by another local process.");
      return;
    }
    throw error;
  }
  activeServers.add(blocker);

  const errors = [];
  const result = await startOptionalPanelHttpServer({
    enabled: "true",
    trustedScriptDirectory: fixtureDirectory,
    getStatus: async () => ({}),
    runScript: async () => ({}),
  }, error => errors.push(error));

  assert.equal(result, null);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "EADDRINUSE");
  assert.equal(blocker.listening, true);
});

test("an unreadable panel asset returns 503 instead of crashing the server", { skip: cannotRevokeRead }, async t => {
  const webRoot = await mkdtemp(path.join(os.tmpdir(), "indesign-mcp-web-"));
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  const uiFile = path.join(webRoot, "ui.html");
  await writeFile(uiFile, "<!doctype html><title>test</title>");
  await writeFile(path.join(webRoot, "panel.css"), "body{}");
  await chmod(uiFile, 0o000);

  const { base } = await openPanel({ webRoot });
  const unreadable = await fetch(`${base}/ui`);
  assert.equal(unreadable.status, 503);
  // The same server keeps serving other requests.
  const css = await fetch(`${base}/panel.css`);
  assert.equal(css.status, 200);
  assert.equal(await css.text(), "body{}");
});

test("UXP bridge routes validate command state and result shape", async () => {
  const queue = createUxpBridgeQueue();
  const { base, origin } = await openPanel({ uxpBridgeQueue: queue });
  const token = await pair(base, origin);
  const auth = { Authorization: `Bearer ${token}` };
  // Always drain response bodies so keep-alive connections are released.
  const postResult = async (id, body, extra = {}) => {
    const response = await fetch(`${base}/api/uxp/bridge/commands/${id}/result`, {
      method: "POST",
      headers: { ...auth, Origin: origin, "Content-Type": "application/json", ...extra },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, json: () => JSON.parse(text) };
  };

  const unauthenticated = await fetch(`${base}/api/uxp/bridge/commands/next`);
  assert.equal(unauthenticated.status, 401);
  await unauthenticated.text();
  const empty = await fetch(`${base}/api/uxp/bridge/commands/next`, { headers: auth });
  assert.equal(empty.status, 204);
  await empty.text();

  const unknownId = "00000000-0000-4000-8000-000000000000";
  assert.equal((await postResult(unknownId, { ok: true, result: 1 })).status, 404);

  const pending = queue.enqueueAndWait("status", {}, { timeoutMs: 5000 });
  assert.equal(queue.getStatus().queuedCount, 1);
  const delivered = await fetch(`${base}/api/uxp/bridge/commands/next`, { headers: auth });
  assert.equal(delivered.status, 200);
  const queuedId = (await delivered.json()).id;

  assert.equal((await postResult(queuedId, { ok: true })).status, 400, "result field is required");
  assert.equal((await postResult(queuedId, { ok: false, error: "" })).status, 400, "error must be non-empty");
  assert.equal((await postResult(queuedId, { ok: true, result: 1, extra: 1 })).status, 400);
  assert.equal((await postResult(queuedId, "x".repeat(600 * 1024))).status, 413);
  assert.equal((await postResult(queuedId, { ok: true, result: 1 }, { Origin: "https://example.invalid" })).status, 403);

  assert.equal((await postResult(queuedId, { ok: true, result: { documentCount: 0 } })).status, 200);
  assert.deepEqual(await pending, { documentCount: 0 });
  const duplicate = await postResult(queuedId, { ok: true, result: 2 });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.json(), { accepted: true, ignored: true });

  assert.equal((await postResult("11111111-1111-4111-8111-111111111111", { ok: true, result: 1 })).status, 404);
});
