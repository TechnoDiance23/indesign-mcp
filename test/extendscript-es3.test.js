// ES3 gate for every script the server sends to InDesign.
//
// InDesign executes ExtendScript (ECMAScript 3). The COM simulation runs the
// generated scripts in Node.js, which would happily accept ES5+ code, so this
// test calls every COM tool with valid input through the real MCP server
// (stdio, simulated PowerShell bridge), captures each generated script, and
// parses it strictly as ES3 with acorn. It also rejects ES5+ library calls
// that ExtendScript lacks (see test/helpers/extendscript-lint.cjs).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { fakePowerShell, startMcpServer } from "./helpers/mcp-stdio.js";

const require = createRequire(import.meta.url);
const { lintExtendScript } = require("./helpers/extendscript-lint.cjs");
const skip = process.platform === "win32" ? "simulation relies on a POSIX shebang test double" : false;
const trustedDir = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));
const repoRoot = fileURLToPath(new URL("../", import.meta.url));

// Success-path input for every COM tool. A new COM tool without an entry here
// makes the coverage test fail, so its script cannot skip the ES3 gate.
const SUCCESS_INPUTS = {
  indesign_status: [{}],
  indesign_diagnose: [{}],
  indesign_create_document: [{ pages: 2, facing_pages: true }],
  indesign_open_document: [{ path: "C:\\out\\existing.indd" }],
  indesign_add_text_frame: [{ top_pt: 10, left_pt: 10, bottom_pt: 100, right_pt: 200, text: "ğüşıöç İĞÜŞÖÇ ^ \"quotes\" \\ back" }],
  indesign_save_active_document: [{}, { path: "C:\\out\\saved.indd" }],
  indesign_export_pdf: [{ path: "C:\\out\\file.pdf", document_index: 0, overwrite: true }],
  indesign_create_layout: [{
    pages: [{
      background: "#FFFFFF",
      elements: [
        { type: "text", bounds_pt: [10, 10, 60, 300], text: "Başlık", font_size_pt: 18, color: "#112233", align: "center" },
        { type: "rectangle", bounds_pt: [100, 10, 200, 100], fill: "#FF0000", stroke: "#000000", stroke_width_pt: 1 },
        { type: "ellipse", bounds_pt: [100, 120, 200, 220], fill: "#00FF00" },
        { type: "image", bounds_pt: [220, 10, 400, 200], path: "C:\\out\\photo.png" },
      ],
    }],
    output_indd: "C:\\out\\layout.indd",
    output_pdf: "C:\\out\\layout.pdf",
  }],
  indesign_place_image: [{ path: "C:\\out\\photo.png", top_pt: 0, left_pt: 0, bottom_pt: 100, right_pt: 100 }],
  indesign_export_page_images: [
    { folder: "C:\\out", prefix: "es3png" },
    { folder: "C:\\out", prefix: "es3jpg", format: "jpeg", pages: "1-2", jpeg_quality: "low" },
  ],
  indesign_apply_paragraph_style: [{ frame_id: 7, style: "Group/Body" }, { frame_id: 7, style: "[Basic Paragraph]" }],
  indesign_run_trusted_script: [{ script_path: "sample.jsx", confirm: true }],
  indesign_get_document_info: [{}, { document_index: 0 }],
  indesign_find_replace_text: [
    { find: "ğüş^" },
    { find: "a\tb\nc", replace: "x^y", dry_run: false, case_sensitive: true, whole_word: true, include_locked: true },
  ],
};

// Tools that must never start InDesign: they only make sense against a
// running instance, so their bridge payload must request connect-existing-only.
const CONNECT_EXISTING_ONLY = new Set([
  "indesign_status", "indesign_diagnose", "indesign_run_trusted_script", "indesign_get_document_info", "indesign_find_replace_text",
]);

let server;
let workDir;
let scriptDir;

before(async () => {
  if (skip) return;
  workDir = mkdtempSync(path.join(tmpdir(), "indesign-mcp-es3-"));
  scriptDir = path.join(workDir, "scripts");
  mkdirSync(scriptDir);
  mkdirSync(path.join(workDir, "C:\\out"));
  for (const name of ["photo.png", "existing.indd"]) writeFileSync(path.join(workDir, "C:\\out\\" + name), "x");
  server = await startMcpServer({
    cwd: workDir,
    simulateWindows: true,
    env: {
      POWERSHELL_EXE: fakePowerShell,
      FAKE_SCRIPT_DIR: scriptDir,
      INDESIGN_TRUSTED_SCRIPT_DIR: trustedDir,
      FAKE_ACTIVE_PAGES: "3",
      INDESIGN_PANEL_HTTP_ENABLED: "false",
    },
  });
});

after(async () => {
  await server?.stop();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

function takeCapturedPayloads() {
  const files = readdirSync(scriptDir).sort();
  const payloads = files.map(file => JSON.parse(readFileSync(path.join(scriptDir, file), "utf8")));
  for (const file of files) rmSync(path.join(scriptDir, file));
  return payloads;
}

test("the ES3 linter rejects ES5+ syntax and library calls", () => {
  const bad = {
    "let x = 1;": /syntax/,
    "var f = function () {}; var g = () => 1;": /syntax/,
    "var s = `x`;": /syntax/,
    "var o = {a: 1,};": /syntax/,
    "var o = {get a() { return 1; }};": /syntax/,
    "x.default = 1;": /syntax/,
    "[1].forEach(function () {});": /forEach/,
    "[1].map(function (v) { return v; });": /map/,
    "[1].filter(function () { return true; });": /filter/,
    "[1].reduce(function (a, b) { return a + b; });": /reduce/,
    "var items = [1]; items.indexOf(1);": /explicit string/,
    "' a '.trim();": /trim/,
    "JSON.stringify({});": /JSON/,
    "Object.keys({});": /Object\.keys/,
    "Array.isArray([]);": /Array\.isArray/,
    "Date.now();": /Date\.now/,
    "var bound = function () {}.bind(this);": /bind/,
  };
  for (const [source, pattern] of Object.entries(bad)) {
    const problems = lintExtendScript(source);
    assert.ok(problems.length > 0, "expected a problem for: " + source);
    assert.match(problems.join("\n"), pattern, source);
  }
  for (const source of [
    "var a = [1, 2]; for (var i = 0; i < a.length; i++) {}",
    "String('abc').indexOf('b'); 'abc'.lastIndexOf('c');",
    "var o = {JSON: 1}; o.JSON = 2;",
    "doc.pages.everyItem().remove(); app.findTextPreferences = NothingEnum.NOTHING;",
    "try { x(); } catch (e) {} finally {}",
    "var map = {}; map['k'] = 1; if (map.hasOwnProperty('k')) {}",
  ]) assert.deepEqual(lintExtendScript(source), [], source);
});

test("bundled and fixture .jsx files are valid ES3", () => {
  const files = [
    path.join(trustedDir, "sample.jsx"),
    ...readdirSync(path.join(repoRoot, "scripts", "smoke")).filter(name => name.endsWith(".jsx"))
      .map(name => path.join(repoRoot, "scripts", "smoke", name)),
  ];
  assert.ok(files.length >= 2);
  for (const file of files) assert.deepEqual(lintExtendScript(readFileSync(file, "utf8")), [], file);
});

test("every COM tool generates ES3-only ExtendScript", { skip }, async () => {
  const { result } = await server.request("tools/list", {}).response;
  const comTools = result.tools.map(tool => tool.name).filter(name => !name.startsWith("indesign_uxp_")).sort();
  assert.deepEqual(comTools, Object.keys(SUCCESS_INPUTS).sort(), "every COM tool needs a success-path input in SUCCESS_INPUTS");
  takeCapturedPayloads();
  let scriptCount = 0;
  for (const [tool, inputs] of Object.entries(SUCCESS_INPUTS)) {
    for (const input of inputs) {
      const response = await server.callTool(tool, input);
      assert.equal(response.isError, false, `${tool} failed in the simulation: ${response.text}`);
      const payloads = takeCapturedPayloads();
      assert.ok(payloads.length >= 1, `${tool} sent no script to the bridge`);
      for (const payload of payloads) {
        const problems = lintExtendScript(payload.script);
        assert.deepEqual(problems, [], `${tool} generated non-ES3 ExtendScript:\n${problems.join("\n")}`);
        if (CONNECT_EXISTING_ONLY.has(tool)) {
          assert.equal(payload.connectExistingOnly, true, `${tool} must never start InDesign`);
        }
        scriptCount++;
      }
    }
  }
  assert.ok(scriptCount >= Object.keys(SUCCESS_INPUTS).length);
});
