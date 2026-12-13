import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listTrustedJsxScripts, resolveTrustedJsxPath } from "../src/trusted-script-path.js";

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

test("listing skips links that leave the trusted folder", async t => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "indesign-mcp-list-"));
  t.after(() => rm(temporaryDirectory, { recursive: true, force: true }));
  const trustedDirectory = path.join(temporaryDirectory, "trusted");
  await mkdir(path.join(trustedDirectory, "nested"), { recursive: true });
  await writeFile(path.join(trustedDirectory, "b.jsx"), "// b\n");
  await writeFile(path.join(trustedDirectory, "nested", "a.jsx"), "// a\n");
  await writeFile(path.join(trustedDirectory, "notes.txt"), "not a script\n");
  await writeFile(path.join(temporaryDirectory, "outside.jsx"), "// outside\n");
  try {
    await symlink(path.join(temporaryDirectory, "outside.jsx"), path.join(trustedDirectory, "linked.jsx"), "file");
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
  }
  assert.deepEqual(await listTrustedJsxScripts(trustedDirectory), ["b.jsx", "nested/a.jsx"]);
});

test("an unreadable subfolder does not hide the other trusted scripts", {
  skip: process.platform === "win32" || process.getuid?.() === 0
    ? "file permissions cannot revoke read access for this account"
    : false,
}, async t => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "indesign-mcp-locked-"));
  const lockedDirectory = path.join(temporaryDirectory, "locked");
  t.after(async () => {
    await chmod(lockedDirectory, 0o700).catch(() => {});
    await rm(temporaryDirectory, { recursive: true, force: true });
  });
  await mkdir(lockedDirectory);
  await writeFile(path.join(temporaryDirectory, "visible.jsx"), "// visible\n");
  await writeFile(path.join(lockedDirectory, "hidden.jsx"), "// hidden\n");
  await chmod(lockedDirectory, 0o000);

  assert.deepEqual(await listTrustedJsxScripts(temporaryDirectory), ["visible.jsx"]);
});
