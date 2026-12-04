import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer, request as httpRequest } from "node:http";
import { afterEach, test } from "node:test";
import { createPanelHttpServer, PANEL_HTTP_HOST, PANEL_HTTP_PORT, startOptionalPanelHttpServer, startPanelHttpServer } from "../src/panel-http.js";

const fixtureDirectory = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));
const activeServers = new Set();

afterEach(async () => {
  await Promise.all([...activeServers].map(server => new Promise(resolve => server.close(resolve))));
  activeServers.clear();
});

async function openPanel() {
  let host = "";
  let origin = "";
  const calls = [];
  const server = createPanelHttpServer({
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
  return { base: origin, host, origin, calls };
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
  assert.match(await response.text(), /Güvenilen JSX/u);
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
