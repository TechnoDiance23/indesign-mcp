// End-to-end test of the UXP command queue through the real MCP stdio server
// and the opt-in panel API on 127.0.0.1:4318. The UXP panel is played by this
// test over HTTP; no InDesign or UXP host is involved.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { delay, startMcpServer } from "./helpers/mcp-stdio.js";

const base = "http://127.0.0.1:4318";
const origin = base;
let server;
let token;
let skipReason = false;

async function waitForPanel() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.stderr().includes("Local InDesign panel API listening")) return true;
    if (/Local panel API is unavailable:.*EADDRINUSE/u.test(server.stderr())) return false;
    await delay(50);
  }
  throw new Error(`panel API did not start: ${server.stderr()}`);
}

const nextCommand = () => fetch(`${base}/api/uxp/bridge/commands/next`, { headers: { Authorization: `Bearer ${token}` } });

before(async () => {
  server = await startMcpServer({ env: { INDESIGN_PANEL_HTTP_ENABLED: "true" } });
  if (!(await waitForPanel())) {
    skipReason = "The panel test port is already occupied by another local process.";
    return;
  }
  const paired = await fetch(`${base}/api/v1/pair`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(paired.status, 200);
  token = (await paired.json()).token;
  // One poll marks the simulated panel as connected.
  assert.equal((await nextCommand()).status, 204);
});

after(async () => {
  await server?.stop();
});

test("a delivered UXP command round-trips to the MCP tool result", async t => {
  if (skipReason) return t.skip(skipReason);
  const pending = server.callTool("indesign_uxp_read_text_frame", { document_id: 7, text_frame_id: 42 });
  let command;
  for (let attempt = 0; attempt < 40 && !command; attempt++) {
    const response = await nextCommand();
    if (response.status === 200) command = await response.json();
    else await delay(25);
  }
  assert.ok(command, "the command should be queued for the panel");
  assert.equal(command.action, "read_text_frame");
  assert.deepEqual(command.input, { documentId: 7, textFrameId: 42 });

  const posted = await fetch(`${base}/api/uxp/bridge/commands/${command.id}/result`, {
    method: "POST",
    headers: { Origin: origin, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ok: true, result: { text: "Hello", truncated: false } }),
  });
  assert.equal(posted.status, 200);
  const result = await pending;
  assert.equal(result.isError, false, result.text);
  assert.deepEqual(result.json, { text: "Hello", truncated: false });
});

test("a UXP write cancelled by the MCP client is withdrawn before the panel can run it", async t => {
  if (skipReason) return t.skip(skipReason);
  const queued = server.request("tools/call", {
    name: "indesign_uxp_set_text_frame",
    arguments: { document_id: 1, text_frame_id: 2, text: "must not be written" },
  }, { timeoutMs: 0 });
  await delay(150);
  server.cancel(queued.id);
  await delay(150);

  const response = await nextCommand();
  assert.equal(response.status, 204, `cancelled command was still delivered: ${await response.text()}`);
});
