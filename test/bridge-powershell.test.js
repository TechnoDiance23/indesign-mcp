// Exercises bridge/indesign.ps1 with a real PowerShell when one is available.
// On non-Windows hosts there is no COM, so these tests only cover payload
// transport (stdin and the legacy -PayloadBase64 argument) and error encoding.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const bridge = fileURLToPath(new URL("../bridge/indesign.ps1", import.meta.url));
const candidates = [process.env.POWERSHELL_TEST_EXE, "pwsh", process.platform === "win32" ? "powershell.exe" : null].filter(Boolean);
const powershell = candidates.find(exe => spawnSync(exe, ["-NoProfile", "-Command", "exit 0"]).status === 0);
const skip = powershell ? false : "PowerShell is not installed";

function runBridge({ stdin, argument }) {
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", bridge];
  if (argument !== undefined) args.push("-PayloadBase64", argument);
  const result = spawnSync(powershell, args, { input: stdin ?? "", encoding: "utf8" });
  const line = result.stdout.trim();
  assert.ok(line.startsWith("MCP_ERROR:"), `expected an encoded error, got: ${line} ${result.stderr}`);
  return { status: result.status, message: Buffer.from(line.slice("MCP_ERROR:".length), "base64").toString("utf8") };
}

const encode = value => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

test("an empty stdin payload is rejected with an encoded error", { skip }, () => {
  const { status, message } = runBridge({ stdin: "" });
  assert.equal(status, 1);
  assert.match(message, /did not receive a payload/);
});

test("a stdin payload without a script is decoded and rejected", { skip }, () => {
  const { message } = runBridge({ stdin: encode({ connectExistingOnly: true }) + "\n" });
  assert.match(message, /did not receive a valid script/);
});

test("the legacy -PayloadBase64 argument is still accepted", { skip }, () => {
  const { message } = runBridge({ argument: encode({ connectExistingOnly: true }) });
  assert.match(message, /did not receive a valid script/);
});
