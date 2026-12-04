import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveTrustedJsxPath } from "../src/trusted-script-path.js";

const fixtureDirectory = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));

test("trusted folder unset disables JSX execution", async () => {
  await assert.rejects(
    resolveTrustedJsxPath(undefined, "sample.jsx"),
    /INDESIGN_TRUSTED_SCRIPT_DIR/,
  );
});

test("resolves a fixture JSX file beneath the trusted folder", async () => {
  const resolved = await resolveTrustedJsxPath(fixtureDirectory, "sample.jsx");
  assert.equal(resolved, await realpath(path.join(fixtureDirectory, "sample.jsx")));
});

test("rejects absolute paths and traversal before filesystem access", async () => {
  await assert.rejects(resolveTrustedJsxPath(fixtureDirectory, path.resolve(fixtureDirectory, "sample.jsx")), /Absolute/);
  await assert.rejects(resolveTrustedJsxPath(fixtureDirectory, "../sample.jsx"), /traversal/);
  await assert.rejects(resolveTrustedJsxPath(fixtureDirectory, "nested/../../sample.jsx"), /traversal/);
  await assert.rejects(resolveTrustedJsxPath(fixtureDirectory, "C:sample.jsx"), /traversal/);
});

test("accepts nested JSX paths but rejects other extensions and missing files", async t => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "indesign-mcp-trusted-"));
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }));
  const trustedDirectory = path.join(temporaryDirectory, "trusted");
  await mkdir(path.join(trustedDirectory, "nested"), { recursive: true });
  await writeFile(path.join(trustedDirectory, "nested", "layout.JSX"), "// Test fixture only.\n", "utf8");
  await writeFile(path.join(trustedDirectory, "script.js"), "// Not JSX.\n", "utf8");

  assert.equal(
    await resolveTrustedJsxPath(trustedDirectory, "nested/layout.JSX"),
    await realpath(path.join(trustedDirectory, "nested", "layout.JSX")),
  );
  await assert.rejects(resolveTrustedJsxPath(trustedDirectory, "script.js"), /Only \.jsx/);
  await assert.rejects(resolveTrustedJsxPath(trustedDirectory, "missing.jsx"), /not found/);
});

test("rejects symlinks whose target is outside the trusted folder", async t => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "indesign-mcp-symlink-"));
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }));
  const trustedDirectory = path.join(temporaryDirectory, "trusted");
  const outsideDirectory = path.join(temporaryDirectory, "outside");
  await Promise.all([mkdir(trustedDirectory), mkdir(outsideDirectory)]);
  const outsideFile = path.join(outsideDirectory, "outside.jsx");
  await writeFile(outsideFile, "// Test fixture only.\n", "utf8");

  try {
    await symlink(outsideFile, path.join(trustedDirectory, "linked.jsx"), "file");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) {
      t.skip("This Windows account cannot create symbolic links.");
      return;
    }
    throw error;
  }

  await assert.rejects(resolveTrustedJsxPath(trustedDirectory, "linked.jsx"), /outside/);
});
