// Tests for the read-only environment checks behind indesign_diagnose and
// `npm run doctor`. Unit tests inject fake machine state; the MCP tests run
// the real server over stdio, on this platform and with a simulated Windows
// bridge. None of this reaches a real InDesign.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { formatDiagnostics, inDesignReleaseYear, parseInDesignVersion, runDiagnostics } from "../src/diagnose.js";
import { fakePowerShell, startMcpServer } from "./helpers/mcp-stdio.js";

const simulationSkip = process.platform === "win32" ? "simulation relies on a POSIX shebang test double" : false;
const doctorCli = fileURLToPath(new URL("../src/doctor-cli.js", import.meta.url));

function windowsDeps(overrides = {}) {
  return {
    platform: "win32",
    nodeVersion: "22.12.0",
    osDescription: () => "Windows 11 Pro (10.0.22631, x64)",
    env: {},
    powershell: "powershell.exe",
    bridgeScripts: ["C:\\mcp\\bridge\\indesign.ps1", "C:\\mcp\\bridge\\diagnose.ps1"],
    fileExists: async () => true,
    probeEnvironment: async () => ({
      psVersion: "5.1.22621.4391", psEdition: "Desktop", is64BitProcess: true, is64BitOperatingSystem: true,
      registryAvailable: true, progIds: ["InDesign.Application", "InDesign.Application.2025"], indesignProcessCount: 1,
    }),
    comBusy: () => false,
    queryStatus: async () => ({ application: "Adobe InDesign 2025", version: "20.0.1.50", documentCount: 2 }),
    inspectTrustedDir: async () => ({ jsxCount: 3 }),
    panelState: async () => ({ apiEnabled: false, apiListening: false, pollerConnected: false }),
    probePort: async () => false,
    ...overrides,
  };
}

const byId = result => Object.fromEntries(result.checks.map(item => [item.id, item]));
const EXPECTED_IDS = [
  "os", "node", "powershell", "bridge_script", "com_registration", "indesign_running", "indesign_version",
  "trusted_script_dir", "panel_api", "bridge_timeout", "launch_setting",
];

test("version helpers parse InDesign version text", () => {
  assert.deepEqual(parseInDesignVersion("20.0.1.50"), [20, 0]);
  assert.deepEqual(parseInDesignVersion(" 18.5 "), [18, 5]);
  assert.equal(parseInDesignVersion("app.version"), null);
  assert.equal(inDesignReleaseYear(20), 2025);
  assert.equal(inDesignReleaseYear(14), null);
});

test("a healthy Windows machine passes every check in a fixed order", async () => {
  let statusTimeout;
  const result = await runDiagnostics(windowsDeps({
    queryStatus: async ({ timeoutMs }) => {
      statusTimeout = timeoutMs;
      return { application: "Adobe InDesign 2025", version: "20.0.1.50", documentCount: 2 };
    },
  }), { context: "mcp", statusTimeoutMs: 5000 });
  assert.equal(statusTimeout, 5000, "the status probe uses the short diagnose timeout");
  assert.deepEqual(result.checks.map(item => item.id), EXPECTED_IDS);
  assert.equal(result.overall, "pass", formatDiagnostics(result));
  assert.deepEqual(result.summary, { pass: 11, warn: 0, fail: 0, skip: 0 });
  assert.deepEqual(result.indesign, { application: "Adobe InDesign 2025", version: "20.0.1.50", documentCount: 2 });
  const checks = byId(result);
  assert.match(checks.indesign_version.detail, /InDesign 2025/);
  assert.match(checks.com_registration.detail, /InDesign\.Application\.2025/);
  for (const item of result.checks) {
    assert.ok(["pass", "warn", "fail", "skip"].includes(item.status));
    assert.equal(item.fix, null, item.id + " passes and needs no fix");
    assert.doesNotMatch(item.detail + (item.fix ?? ""), /[ğüşıöçĞÜŞİÖÇ]/u, "messages are English");
  }
});

test("non-Windows fails the OS check and skips the rest without touching the machine", async () => {
  const touch = () => { throw new Error("must not be called"); };
  const result = await runDiagnostics({
    platform: "linux", nodeVersion: "24.1.0", env: {}, osDescription: touch, probeEnvironment: touch,
    queryStatus: touch, fileExists: touch, comBusy: touch, inspectTrustedDir: touch, probePort: touch,
  });
  const checks = byId(result);
  assert.equal(result.overall, "fail");
  assert.equal(checks.os.status, "fail");
  assert.match(checks.os.fix, /Windows 10 or 11/);
  assert.equal(checks.node.status, "pass");
  assert.deepEqual(result.checks.map(item => item.id), EXPECTED_IDS);
  for (const id of EXPECTED_IDS.slice(2)) assert.equal(checks[id].status, "skip", id);
  assert.equal(result.indesign, null);
});

test("each problem is reported with a plain-English fix", async () => {
  const oldNode = byId(await runDiagnostics(windowsDeps({ nodeVersion: "20.11.0" })));
  assert.equal(oldNode.node.status, "fail");
  assert.match(oldNode.node.fix, /Node\.js 22/);

  const noPowerShell = byId(await runDiagnostics(windowsDeps({ probeEnvironment: async () => { throw new Error("spawn ENOENT"); } })));
  assert.equal(noPowerShell.powershell.status, "fail");
  assert.match(noPowerShell.powershell.fix, /POWERSHELL_EXE/);
  assert.equal(noPowerShell.com_registration.status, "skip");

  const bitness = byId(await runDiagnostics(windowsDeps({
    probeEnvironment: async () => ({ psVersion: "5.1", psEdition: "Desktop", is64BitProcess: false, is64BitOperatingSystem: true,
      registryAvailable: true, progIds: ["InDesign.Application.2025"], indesignProcessCount: 1 }),
  })));
  assert.equal(bitness.powershell.status, "warn");

  const missingBridge = byId(await runDiagnostics(windowsDeps({ fileExists: async file => !file.endsWith("diagnose.ps1") })));
  assert.equal(missingBridge.bridge_script.status, "fail");
  assert.match(missingBridge.bridge_script.detail, /diagnose\.ps1/);

  const notInstalled = byId(await runDiagnostics(windowsDeps({
    probeEnvironment: async () => ({ psVersion: "5.1", is64BitProcess: true, registryAvailable: true, progIds: [], indesignProcessCount: 0 }),
  })));
  assert.equal(notInstalled.com_registration.status, "fail");
  assert.match(notInstalled.com_registration.fix, /Install Adobe InDesign/);

  // Windows PowerShell 5.1 may serialise a one-element array as a string.
  const single = byId(await runDiagnostics(windowsDeps({
    probeEnvironment: async () => ({ psVersion: "5.1", is64BitProcess: true, registryAvailable: true, progIds: "InDesign.Application.2024", indesignProcessCount: 1 }),
  })));
  assert.equal(single.com_registration.status, "pass");

  const wrongProgId = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_PROGID: "InDesign.Application.2019" } })));
  assert.equal(wrongProgId.com_registration.status, "warn");
});

test("InDesign that is not running is a warning and is never contacted", async () => {
  let contacted = false;
  const result = await runDiagnostics(windowsDeps({
    probeEnvironment: async () => ({ psVersion: "5.1", is64BitProcess: true, registryAvailable: true, progIds: ["InDesign.Application.2025"], indesignProcessCount: 0 }),
    queryStatus: async () => { contacted = true; return {}; },
  }));
  const checks = byId(result);
  assert.equal(contacted, false);
  assert.equal(checks.indesign_running.status, "warn");
  assert.match(checks.indesign_running.fix, /Open InDesign/);
  assert.equal(checks.indesign_version.status, "skip");
  assert.equal(result.overall, "warn");
});

test("an unreachable running InDesign fails with the elevation hint; a busy bridge is not interrupted", async () => {
  const unreachable = byId(await runDiagnostics(windowsDeps({
    queryStatus: async () => { throw new Error("No running InDesign COM session was found. This call never starts a new InDesign instance."); },
  })));
  assert.equal(unreachable.indesign_running.status, "fail");
  assert.match(unreachable.indesign_running.fix, /Run as administrator/);

  const timeout = byId(await runDiagnostics(windowsDeps({
    queryStatus: async () => { throw new Error("The InDesign bridge did not finish within 20000 ms and was stopped."); },
  })));
  assert.equal(timeout.indesign_running.status, "fail");
  assert.match(timeout.indesign_running.fix, /dialog/);

  let contacted = false;
  const busy = byId(await runDiagnostics(windowsDeps({ comBusy: () => true, queryStatus: async () => { contacted = true; } })));
  assert.equal(contacted, false);
  assert.equal(busy.indesign_running.status, "warn");
});

test("old or unknown InDesign versions are warnings", async () => {
  const old = byId(await runDiagnostics(windowsDeps({ queryStatus: async () => ({ application: "Adobe InDesign", version: "17.4.0.51", documentCount: 0 }) })));
  assert.equal(old.indesign_version.status, "warn");
  assert.match(old.indesign_version.detail, /older than 18\.5/);
  const unknown = byId(await runDiagnostics(windowsDeps({ queryStatus: async () => ({ application: "x", version: "?", documentCount: 0 }) })));
  assert.equal(unknown.indesign_version.status, "warn");
});

test("settings checks: trusted folder, bridge timeout and launch setting", async () => {
  const relative = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_TRUSTED_SCRIPT_DIR: "scripts" } })));
  assert.equal(relative.trusted_script_dir.status, "fail");
  const missing = byId(await runDiagnostics(windowsDeps({
    env: { INDESIGN_TRUSTED_SCRIPT_DIR: "C:\\Scripts" },
    inspectTrustedDir: async () => { throw new Error("ENOENT: no such file or directory"); },
  })));
  assert.equal(missing.trusted_script_dir.status, "fail");
  assert.match(missing.trusted_script_dir.fix, /Create the folder/);
  const empty = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_TRUSTED_SCRIPT_DIR: "C:\\Scripts" }, inspectTrustedDir: async () => ({ jsxCount: 0 }) })));
  assert.equal(empty.trusted_script_dir.status, "warn");
  const configured = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_TRUSTED_SCRIPT_DIR: "C:\\Scripts" } })));
  assert.equal(configured.trusted_script_dir.status, "pass");
  assert.match(configured.trusted_script_dir.detail, /3 \.jsx/);

  const badTimeout = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_BRIDGE_TIMEOUT_MS: "10s" } })));
  assert.equal(badTimeout.bridge_timeout.status, "warn");
  assert.match(badTimeout.bridge_timeout.detail, /"10s".*ignored/);
  const goodTimeout = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_BRIDGE_TIMEOUT_MS: "120000" } })));
  assert.equal(goodTimeout.bridge_timeout.status, "pass");
  assert.match(goodTimeout.bridge_timeout.detail, /120000 ms/);

  const launch = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_LAUNCH_IF_NEEDED: "true" } })));
  assert.match(launch.launch_setting.detail, /^Enabled/);
});

test("panel API states inside the server and from the doctor command", async () => {
  const state = value => windowsDeps({ panelState: async () => value });
  const notListening = byId(await runDiagnostics(state({ apiEnabled: true, apiListening: false, pollerConnected: false })));
  assert.equal(notListening.panel_api.status, "fail");
  const noPanel = byId(await runDiagnostics(state({ apiEnabled: true, apiListening: true, pollerConnected: false })));
  assert.equal(noPanel.panel_api.status, "warn");
  assert.match(noPanel.panel_api.fix, /Load the InDesign MCP panel/);
  const connected = byId(await runDiagnostics(state({ apiEnabled: true, apiListening: true, pollerConnected: true })));
  assert.equal(connected.panel_api.status, "pass");

  const cliEnabledNothing = byId(await runDiagnostics(windowsDeps({ env: { INDESIGN_PANEL_HTTP_ENABLED: "true" } }), { context: "cli" }));
  assert.equal(cliEnabledNothing.panel_api.status, "warn");
  assert.match(cliEnabledNothing.panel_api.detail, /indesign_diagnose/);
  const cliListening = byId(await runDiagnostics(windowsDeps({ probePort: async () => true }), { context: "cli" }));
  assert.equal(cliListening.panel_api.status, "pass");
});

test("the text report lists fixes only for warnings and failures", async () => {
  const text = formatDiagnostics(await runDiagnostics(windowsDeps({ nodeVersion: "20.0.0" })));
  assert.match(text, /\[FAIL\] Node\.js version/);
  assert.match(text, /Fix: Install Node\.js 22/);
  assert.match(text, /\[PASS\] Operating system/);
  assert.match(text, /Overall: FAIL/);
});

test("npm run doctor refuses cleanly off Windows and supports --json", { skip: process.platform === "win32" }, () => {
  const text = spawnSync(process.execPath, [doctorCli], { encoding: "utf8" });
  assert.equal(text.status, 1);
  assert.match(text.stdout, /\[FAIL\] Operating system/);
  assert.equal(text.stderr, "");
  const json = spawnSync(process.execPath, [doctorCli, "--json"], { encoding: "utf8" });
  assert.equal(json.status, 1);
  assert.equal(JSON.parse(json.stdout).checks[0].id, "os");
  const bad = spawnSync(process.execPath, [doctorCli, "--timeout", "5"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--timeout/);
});

test("indesign_diagnose works over MCP on a non-Windows host", { skip: process.platform === "win32" }, async () => {
  const server = await startMcpServer({ env: { INDESIGN_PANEL_HTTP_ENABLED: "false" } });
  try {
    const { result } = await server.request("tools/list", {}).response;
    const tool = result.tools.find(entry => entry.name === "indesign_diagnose");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(tool.inputSchema.additionalProperties, false);
    const response = await server.callTool("indesign_diagnose", {});
    assert.equal(response.isError, false, response.text);
    assert.equal(response.json.context, "MCP server");
    assert.equal(byId(response.json).os.status, "fail");
  } finally {
    await server.stop();
  }
});

test("indesign_diagnose runs the probe and a connect-only status call through the simulated bridge", { skip: simulationSkip }, async () => {
  const workDir = mkdtempSync(path.join(tmpdir(), "indesign-mcp-diagnose-"));
  const server = await startMcpServer({
    cwd: workDir,
    simulateWindows: true,
    env: { POWERSHELL_EXE: fakePowerShell, INDESIGN_PANEL_HTTP_ENABLED: "false", INDESIGN_TRUSTED_SCRIPT_DIR: "" },
  });
  try {
    const response = await server.callTool("indesign_diagnose", {});
    assert.equal(response.isError, false, response.text);
    const checks = byId(response.json);
    assert.equal(checks.powershell.status, "pass");
    assert.match(checks.powershell.detail, /PowerShell 5\.1/);
    assert.equal(checks.bridge_script.status, "pass", checks.bridge_script.detail);
    assert.equal(checks.com_registration.status, "pass");
    assert.equal(checks.indesign_running.status, "pass", checks.indesign_running.detail);
    assert.equal(checks.indesign_version.status, "pass", checks.indesign_version.detail);
    assert.equal(checks.panel_api.status, "pass");
    assert.equal(response.json.indesign.version, "20.0.1.50");
  } finally {
    await server.stop();
    rmSync(workDir, { recursive: true, force: true });
  }

  const failing = await startMcpServer({
    cwd: tmpdir(),
    simulateWindows: true,
    env: { POWERSHELL_EXE: fakePowerShell, FAKE_DIAGNOSE: "error", INDESIGN_PANEL_HTTP_ENABLED: "false" },
  });
  try {
    const response = await failing.callTool("indesign_diagnose", {});
    assert.equal(response.isError, false);
    assert.equal(byId(response.json).powershell.status, "fail");
    assert.match(byId(response.json).powershell.detail, /simulated probe failure/);
  } finally {
    await failing.stop();
  }
});
