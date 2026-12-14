// Verifies that every file carrying the release version agrees, that the MCP
// Registry metadata matches package.json, and that both MIT licence fields are
// intact. Set TAG_VERSION (without the leading "v") to also check a release tag.
// Used by .github/workflows/ci.yml and release.yml; run locally with
// `npm run check:metadata`.
import { existsSync, readFileSync } from "node:fs";

const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const packageJson = readJson("package.json");
const packageLock = readJson("package-lock.json");
const manifest = readJson("manifest.json");
const uxpManifest = readJson("uxp-panel/manifest.json");
const serverJson = readJson("server.json");
const versionSource = readFileSync("src/version.js", "utf8");
const changelog = readFileSync("CHANGELOG.md", "utf8");
const tagVersion = process.env.TAG_VERSION;

const errors = [];
// The npm package is scoped (the unscoped name "indesign-mcp" belongs to an
// unrelated project on npm); the MCPB bundle keeps the plain name.
const unscopedPackageName = packageJson.name.replace(/^@[^/]+\//, "");
if (unscopedPackageName !== manifest.name) {
  errors.push(`Package name ${packageJson.name} does not match MCPB name ${manifest.name}`);
}
const versions = {
  ...(tagVersion ? { tag: tagVersion } : {}),
  package: packageJson.version,
  lockfile: packageLock.version,
  lock: packageLock.packages?.[""]?.version,
  mcpb: manifest.version,
  uxp: uxpManifest.version,
  server: serverJson.version,
  registryPackage: serverJson.packages?.[0]?.version,
};
if (new Set(Object.values(versions)).size !== 1 || Object.values(versions).some(version => !version)) {
  errors.push(`Release versions do not agree: ${JSON.stringify(versions)}`);
}
if (serverJson.name !== packageJson.mcpName || serverJson.packages?.[0]?.identifier !== packageJson.name) {
  errors.push("MCP Registry metadata does not match package.json");
}
if (!versionSource.includes(`VERSION = "${packageJson.version}"`)) {
  errors.push("src/version.js does not match package.json version");
}
if (!new RegExp(`^## \\[${packageJson.version.replaceAll(".", "\\.")}\\]`, "mu").test(changelog)) {
  errors.push(`CHANGELOG.md has no "## [${packageJson.version}]" section`);
}
if (packageJson.license !== "MIT" || manifest.license !== "MIT") {
  errors.push("Both package.json and manifest.json must keep the MIT license");
}
if (!manifest.server?.entry_point || !existsSync(manifest.server.entry_point)) {
  errors.push(`MCPB entry point is missing: ${manifest.server?.entry_point ?? "(unset)"}`);
}

if (errors.length) {
  for (const error of errors) console.error(`error: ${error}`);
  process.exit(1);
}
console.log(`Release metadata is consistent for ${packageJson.name}@${packageJson.version}.`);
