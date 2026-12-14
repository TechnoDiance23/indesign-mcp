// Exercises bridge/indesign.ps1 with every real PowerShell that is available:
// pwsh (PowerShell 7, preinstalled on GitHub's Ubuntu and Windows runners) and,
// on Windows, powershell.exe (Windows PowerShell 5.1, which the server uses by
// default). There is no InDesign on CI, so these tests only cover payload
// transport (stdin and the legacy -PayloadBase64 argument) and error encoding.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const bridge = fileURLToPath(new URL("../bridge/indesign.ps1", import.meta.url));
const candidates = [...new Set([
  process.env.POWERSHELL_TEST_EXE,
  "pwsh",
  process.platform === "win32" ? "powershell.exe" : null,
].filter(Boolean))];
const available = candidates.filter(exe => spawnSync(exe, ["-NoProfile", "-Command", "exit 0"]).status === 0);

function runBridge(powershell, { stdin, argument }) {
  // Same switches as src/index.js uses in production.
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", bridge];
  if (argument !== undefined) args.push("-PayloadBase64", argument);
  const result = spawnSync(powershell, args, { input: stdin ?? "", encoding: "utf8" });
  const line = result.stdout.trim();
  assert.ok(line.startsWith("MCP_ERROR:"), `expected an encoded error, got: ${line} ${result.stderr}`);
  return { status: result.status, message: Buffer.from(line.slice("MCP_ERROR:".length), "base64").toString("utf8") };
}

const encode = value => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

if (available.length === 0) {
  // CI sets REQUIRE_POWERSHELL_TESTS so a missing shell fails instead of silently skipping.
  if (process.env.REQUIRE_POWERSHELL_TESTS === "true") {
    test("PowerShell bridge transport", () => {
      assert.fail(`REQUIRE_POWERSHELL_TESTS is set but none of ${candidates.join(", ")} could be started.`);
    });
  } else {
    test("PowerShell bridge transport", { skip: "PowerShell is not installed" }, () => {});
  }
}

for (const powershell of available) {
  test(`${powershell}: an empty stdin payload is rejected with an encoded error`, () => {
    const { status, message } = runBridge(powershell, { stdin: "" });
    assert.equal(status, 1);
    assert.match(message, /did not receive a payload/);
  });

  test(`${powershell}: a stdin payload without a script is decoded and rejected`, () => {
    const { message } = runBridge(powershell, { stdin: encode({ connectExistingOnly: true }) + "\n" });
    assert.match(message, /did not receive a valid script/);
  });

  test(`${powershell}: a large non-ASCII stdin payload is decoded intact`, () => {
    // Larger than the 32,767-character Windows command-line limit.
    const { message } = runBridge(powershell, { stdin: encode({ connectExistingOnly: true, note: "ğüşİ€".repeat(8000) }) + "\n" });
    assert.match(message, /did not receive a valid script/);
  });

  test(`${powershell}: the legacy -PayloadBase64 argument is still accepted`, () => {
    const { message } = runBridge(powershell, { argument: encode({ connectExistingOnly: true }) });
    assert.match(message, /did not receive a valid script/);
  });
}

const diagnoseProbe = fileURLToPath(new URL("../bridge/diagnose.ps1", import.meta.url));

for (const powershell of available) {
  test(`${powershell}: the read-only diagnose probe reports PowerShell, COM ProgIDs and process count`, () => {
    // Same switches as src/com-bridge.js (pwsh supports -STA only on Windows); the probe takes no input.
    const sta = process.platform === "win32" ? ["-STA"] : [];
    const result = spawnSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", ...sta, "-ExecutionPolicy", "Bypass", "-File", diagnoseProbe], {
      input: "ignored input",
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const line = result.stdout.trim();
    assert.ok(line.startsWith("MCP_DIAGNOSE:"), line);
    const report = JSON.parse(Buffer.from(line.slice("MCP_DIAGNOSE:".length), "base64").toString("utf8"));
    assert.match(report.psVersion, /^\d+\.\d+/);
    assert.equal(typeof report.is64BitProcess, "boolean");
    assert.equal(typeof report.indesignProcessCount, "number");
    // Windows PowerShell 5.1 may collapse a one-element array; the server accepts both shapes.
    assert.ok(Array.isArray(report.progIds) || typeof report.progIds === "string");
    assert.equal(report.registryAvailable, process.platform === "win32");
    for (const progId of [].concat(report.progIds)) assert.match(progId, /^InDesign\.Application(\.\d{4})?$/);
  });
}
