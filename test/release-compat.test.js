import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PANEL_HTTP_HOST, PANEL_HTTP_PORT } from "../src/panel-http.js";

const rootUrl = new URL("../", import.meta.url);
const readJson = async relative => JSON.parse(await readFile(new URL(relative, rootUrl), "utf8"));

test("all package metadata agrees on one release version", async () => {
  const [pkg, lock, manifest, uxpManifest, serverJson, versionSource, changelog] = await Promise.all([
    readJson("package.json"),
    readJson("package-lock.json"),
    readJson("manifest.json"),
    readJson("uxp-panel/manifest.json"),
    readJson("server.json"),
    readFile(new URL("../src/version.js", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
  ]);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(manifest.version, pkg.version);
  assert.equal(uxpManifest.version, pkg.version);
  assert.equal(serverJson.version, pkg.version);
  assert.equal(serverJson.name, pkg.mcpName);
  assert.equal(serverJson.packages[0].identifier, pkg.name);
  assert.equal(serverJson.packages[0].version, pkg.version);
  assert.ok(versionSource.includes(`VERSION = "${pkg.version}"`), "src/version.js must match package.json");
  assert.ok(changelog.includes(`## [${pkg.version}] - `), `CHANGELOG.md needs a "## [${pkg.version}]" section`);
  assert.equal(pkg.license, "MIT");
  assert.equal(manifest.license, "MIT");
});

test("UXP manifest scopes host and localhost permissions to InDesign", async () => {
  const manifest = await readJson("uxp-panel/manifest.json");
  assert.equal(manifest.manifestVersion, 5);
  assert.equal(manifest.host.app, "ID");
  assert.equal(manifest.host.minVersion, "18.5.0");
  assert.deepEqual(manifest.requiredPermissions.network.domains, ["http://127.0.0.1:4318"]);
  assert.deepEqual(manifest.requiredPermissions.webview.domains, ["http://127.0.0.1:4318"]);
  assert.equal(manifest.requiredPermissions.webview.allow, "yes");
  assert.equal(manifest.requiredPermissions.webview.enableMessageBridge, "localAndRemote");
  assert.ok(!JSON.stringify(manifest.requiredPermissions).includes('"all"'));
  assert.equal(PANEL_HTTP_HOST, "127.0.0.1");
  assert.equal(PANEL_HTTP_PORT, 4318);
});

test("release includes English and Turkish setup and a Turkish changelog summary", async () => {
  const [english, turkish, changelog] = await Promise.all([
    readFile(new URL("../docs/client-setup.md", import.meta.url), "utf8"),
    readFile(new URL("../docs/client-setup.tr.md", import.meta.url), "utf8"),
    readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8"),
  ]);
  assert.match(english, /UXP Developer Tool/u);
  assert.match(turkish, /UXP Developer Tool/u);
  assert.match(changelog, /Türkçe özet/u);
});
