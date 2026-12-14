// Minimal MCP JSON-RPC client over stdio for end-to-end tests of src/index.js.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const entryPoint = fileURLToPath(new URL("../../src/index.js", import.meta.url));
export const forceWin32 = fileURLToPath(new URL("../fixtures/com-sim/force-win32.cjs", import.meta.url));
export const fakePowerShell = fileURLToPath(new URL("../fixtures/com-sim/fake-powershell.cjs", import.meta.url));

/** Start the MCP server and complete the initialize handshake. */
export async function startMcpServer({ env = {}, cwd, simulateWindows = false } = {}) {
  const args = simulateWindows ? ["--require", forceWin32, entryPoint] : [entryPoint];
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nextId = 0;
  let stderr = "";
  const waiters = new Map();
  let buffer = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      waiters.get(message.id)?.(message);
    }
  });

  function send(message) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  /** Send a request; returns { id, response } where response resolves with the JSON-RPC reply. */
  function request(method, params, { timeoutMs = 15000 } = {}) {
    const id = ++nextId;
    const response = new Promise((resolve, reject) => {
      // timeoutMs 0 is for requests that are expected to stay unanswered (cancelled requests).
      const timer = timeoutMs > 0
        ? setTimeout(() => reject(new Error(`timeout waiting for ${method}. ${stderr}`)), timeoutMs)
        : undefined;
      waiters.set(id, message => { clearTimeout(timer); waiters.delete(id); resolve(message); });
    });
    send({ id, method, params });
    return { id, response };
  }

  async function callTool(name, args, options) {
    const { response } = request("tools/call", { name, arguments: args }, options);
    const message = await response;
    assert.ok(message.result, `no result for ${name}: ${JSON.stringify(message.error)}`);
    const text = message.result.content?.[0]?.text ?? "";
    return { isError: Boolean(message.result.isError), text, json: message.result.isError ? null : JSON.parse(text) };
  }

  function cancel(requestId) {
    send({ method: "notifications/cancelled", params: { requestId, reason: "test cancellation" } });
  }

  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }

  const init = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "indesign-mcp-tests", version: "0" },
  }).response;
  assert.equal(init.result.serverInfo.name, "indesign-mcp");
  send({ method: "notifications/initialized" });

  return { child, request, callTool, cancel, stop, stderr: () => stderr };
}

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
