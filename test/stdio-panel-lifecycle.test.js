import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const entryPoint = fileURLToPath(new URL("../src/index.js", import.meta.url));
const trustedScriptDirectory = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));
const panelUrl = "http://127.0.0.1:4318/ui";

test("panel HTTP stays open for the stdio connection and closes at EOF", async t => {
  const child = spawn(process.execPath, [entryPoint], {
    cwd: projectRoot,
    env: {
      ...process.env,
      INDESIGN_PANEL_HTTP_ENABLED: "true",
      INDESIGN_TRUSTED_SCRIPT_DIR: trustedScriptDirectory,
    },
    stdio: ["pipe", "ignore", "pipe"],
  });

  let stderr = "";
  let exited = false;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  const processExited = new Promise(resolve => {
    child.once("exit", (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
  });
  const waitForExit = (timeoutMs = 5000) => {
    if (exited) return processExited;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP process exit. ${stderr}`)), timeoutMs);
      processExited.then(result => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  };

  try {
    const panelStarted = await new Promise((resolve, reject) => {
      const finish = value => {
        clearTimeout(timer);
        child.stderr.removeListener("data", onData);
        child.removeListener("exit", onExit);
        resolve(value);
      };
      const onData = () => {
        if (stderr.includes("Local InDesign panel API listening")) finish(true);
        else if (/Local panel API is unavailable:.*EADDRINUSE/u.test(stderr)) finish(false);
      };
      const onExit = (code, signal) => {
        clearTimeout(timer);
        child.stderr.removeListener("data", onData);
        reject(new Error(`MCP process exited before panel startup (${code ?? signal}). ${stderr}`));
      };
      const timer = setTimeout(() => {
        child.stderr.removeListener("data", onData);
        child.removeListener("exit", onExit);
        reject(new Error(`Timed out waiting for panel startup. ${stderr}`));
      }, 5000);

      child.stderr.on("data", onData);
      child.once("exit", onExit);
      onData();
    });

    if (!panelStarted) {
      child.stdin.end();
      await waitForExit();
      t.skip("The panel test port is already occupied by another local process.");
      return;
    }

    await new Promise(resolve => setTimeout(resolve, 50));
    const response = await fetch(panelUrl);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Güvenilen JSX/u);

    child.stdin.end();
    const { code, signal } = await waitForExit();
    assert.equal(signal, null);
    assert.equal(code, 0);
    await assert.rejects(fetch(panelUrl));
  } finally {
    if (!exited) {
      child.kill("SIGTERM");
      try {
        await waitForExit(2000);
      } catch {
        child.kill("SIGKILL");
        await waitForExit(2000).catch(() => {});
      }
    }
  }
});
