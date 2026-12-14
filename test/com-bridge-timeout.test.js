// Regression tests for the serialized COM bridge queue, run against the
// simulated PowerShell bridge (see com-bridge-simulation.test.js). They cover
// the server's own process handling, not real InDesign behaviour.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { delay, fakePowerShell, startMcpServer } from "./helpers/mcp-stdio.js";

const skip = process.platform === "win32" ? "simulation relies on a POSIX shebang test double" : false;
const BRIDGE_TIMEOUT_MS = 1500;

let server;
let workDir;
let logFile;
let hangFile;

const bridgeCalls = () => readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
const isRunning = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

before(async () => {
  if (skip) return;
  workDir = mkdtempSync(path.join(tmpdir(), "indesign-mcp-timeout-"));
  logFile = path.join(workDir, "bridge.log");
  hangFile = path.join(workDir, "hang-next-call");
  writeFileSync(logFile, "");
  server = await startMcpServer({
    cwd: workDir,
    simulateWindows: true,
    env: {
      POWERSHELL_EXE: fakePowerShell,
      FAKE_LOG: logFile,
      FAKE_HANG_FILE: hangFile,
      INDESIGN_BRIDGE_TIMEOUT_MS: String(BRIDGE_TIMEOUT_MS),
      INDESIGN_PANEL_HTTP_ENABLED: "false",
    },
  });
});

after(async () => {
  await server?.stop();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test("a COM call that never returns is stopped and no longer blocks later calls", { skip }, async () => {
  writeFileSync(hangFile, "");
  const started = Date.now();
  const hung = await server.callTool("indesign_status", {});
  assert.equal(hung.isError, true);
  assert.match(hung.text, new RegExp(`did not finish within ${BRIDGE_TIMEOUT_MS} ms`));
  assert.ok(Date.now() - started < BRIDGE_TIMEOUT_MS + 5000, "timeout should fire promptly");

  const hungPid = bridgeCalls().at(-1).pid;
  await delay(200);
  assert.equal(isRunning(hungPid), false, "the hung bridge process must be terminated");

  const next = await server.callTool("indesign_status", {});
  assert.equal(next.isError, false, next.text);
});

test("a COM call cancelled while queued is never sent to InDesign", { skip }, async () => {
  writeFileSync(hangFile, "");
  const callsBefore = bridgeCalls().length;
  const blocking = server.request("tools/call", { name: "indesign_status", arguments: {} });
  await delay(300);
  const marker = "cancelled-request-marker";
  const queued = server.request("tools/call", {
    name: "indesign_add_text_frame",
    arguments: { top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10, text: marker },
  }, { timeoutMs: 0 });
  server.cancel(queued.id);

  const blockingResult = await blocking.response;
  assert.equal(blockingResult.result.isError, true);
  // The server stays usable, and the cancelled request never reached the bridge.
  const after = await server.callTool("indesign_status", {});
  assert.equal(after.isError, false, after.text);
  const newCalls = bridgeCalls().slice(callsBefore);
  assert.equal(newCalls.length, 2, JSON.stringify(newCalls));
  assert.ok(newCalls.every(call => !call.tail.includes(marker)), "cancelled request must not be executed");
});
