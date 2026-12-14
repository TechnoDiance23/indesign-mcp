// Tests for the platform-independent parts of the real-InDesign smoke test
// (scripts/smoke-lib.mjs) and for its refusal to run off Windows. The smoke
// test itself needs Windows and a running InDesign and is not run here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import {
  closeSmokeDocumentsScript,
  crc32,
  INDD_SIGNATURE,
  makeTestPng,
  parseSmokeOptions,
  PNG_SIGNATURE,
  renderMarkdownReport,
  sanitizeForReport,
  smokePaths,
  smokeToolArguments,
  timestampForFolder,
  TURKISH_SAMPLE,
  verifyOutputFile,
} from "../scripts/smoke-lib.mjs";
import { startMcpServer } from "./helpers/mcp-stdio.js";

const require = createRequire(import.meta.url);
const { lintExtendScript } = require("./helpers/extendscript-lint.cjs");
const smokeScript = fileURLToPath(new URL("../scripts/smoke-test.mjs", import.meta.url));

test("the generated test PNG is a valid RGB image with correct CRCs", () => {
  const png = makeTestPng(96, 64);
  assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE));
  let offset = 8;
  const chunks = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    const data = png.subarray(offset + 8, offset + 8 + length);
    assert.equal(png.readUInt32BE(offset + 8 + length), crc32(png.subarray(offset + 4, offset + 8 + length)), type + " CRC");
    chunks.push({ type, data });
    offset += 12 + length;
  }
  assert.deepEqual(chunks.map(chunk => chunk.type), ["IHDR", "IDAT", "IEND"]);
  assert.equal(chunks[0].data.readUInt32BE(0), 96);
  assert.equal(chunks[0].data.readUInt32BE(4), 64);
  assert.equal(inflateSync(chunks[1].data).length, 64 * (1 + 96 * 3));
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926, "standard CRC-32 check value");
});

test("output files are checked for existence, size and signature", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "indesign-mcp-smoke-lib-"));
  try {
    const file = name => path.join(dir, name);
    writeFileSync(file("good.pdf"), "%PDF-1.7\n...");
    writeFileSync(file("bad.pdf"), "<html>");
    writeFileSync(file("good.png"), makeTestPng(4, 4));
    writeFileSync(file("empty.png"), "");
    writeFileSync(file("doc.indd"), Buffer.concat([INDD_SIGNATURE, Buffer.from("rest")]));
    writeFileSync(file("other.indd"), "not a real document");
    assert.equal(verifyOutputFile(file("good.pdf"), "pdf").ok, true);
    assert.equal(verifyOutputFile(file("bad.pdf"), "pdf").ok, false);
    assert.equal(verifyOutputFile(file("good.png"), "png").ok, true);
    const empty = verifyOutputFile(file("empty.png"), "png");
    assert.deepEqual([empty.exists, empty.sizeBytes, empty.ok], [true, 0, false]);
    const missing = verifyOutputFile(file("missing.pdf"), "pdf");
    assert.deepEqual([missing.exists, missing.ok], [false, false]);
    assert.equal(verifyOutputFile(file("doc.indd"), "indd").signature, "InDesign document header");
    const other = verifyOutputFile(file("other.indd"), "indd");
    assert.equal(other.ok, true, "the INDD header is informational only");
    assert.match(other.signature, /unrecognised/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports replace the profile folder with %USERPROFILE% everywhere", () => {
  const report = sanitizeForReport({
    outputFolder: "C:\\Users\\Ayşe Yılmaz\\AppData\\Local\\Temp\\indesign-mcp-smoke-1",
    steps: [{ detail: "Saved c:\\users\\ayşe yılmaz\\AppData\\x.indd", count: 3, ok: true, nothing: null }],
  }, "C:\\Users\\Ayşe Yılmaz");
  assert.equal(report.outputFolder, "%USERPROFILE%\\AppData\\Local\\Temp\\indesign-mcp-smoke-1");
  assert.equal(report.steps[0].detail, "Saved %USERPROFILE%\\AppData\\x.indd");
  assert.deepEqual([report.steps[0].count, report.steps[0].ok, report.steps[0].nothing], [3, true, null]);
  assert.doesNotMatch(JSON.stringify(report), /Yılmaz/iu);
});

test("smoke options and file layout", () => {
  assert.deepEqual(parseSmokeOptions([]), { launch: false, styleScript: null, help: false });
  assert.deepEqual(parseSmokeOptions(["--launch", "--style-script", "smoke\\create-smoke-style.jsx"]),
    { launch: true, styleScript: "smoke\\create-smoke-style.jsx", help: false });
  assert.throws(() => parseSmokeOptions(["--style-script"]), /needs a \.jsx path/);
  assert.throws(() => parseSmokeOptions(["--force"]), /Unknown option/);
  assert.match(timestampForFolder(new Date(2026, 11, 14, 9, 5, 7)), /^20261214-090507$/);
  const paths = smokePaths("C:\\Temp\\indesign-mcp-smoke-20261214-090507");
  assert.equal(paths.indd, "C:\\Temp\\indesign-mcp-smoke-20261214-090507\\smoke-document.indd");
  assert.deepEqual(paths.pageImages.map(file => path.win32.basename(file)), ["smoke-page_001.png", "smoke-page_002.png"]);
  for (const file of Object.values(paths).flat()) {
    if (file.includes("\\")) assert.ok(file.startsWith("C:\\Temp\\indesign-mcp-smoke-20261214-090507"), "everything stays in the temp folder: " + file);
  }
});

test("the cleanup script is ES3 and only closes the smoke test's documents", () => {
  const script = closeSmokeDocumentsScript("C:\\Users\\Me\\AppData\\Local\\Temp\\indesign-mcp-smoke-1", ["Untitled-4"]);
  assert.deepEqual(lintExtendScript(script), []);
  assert.match(script, /"folder":"c:\\\\users\\\\me\\\\appdata\\\\local\\\\temp\\\\indesign-mcp-smoke-1\\\\"/);
  assert.match(script, /doc\.close\(SaveOptions\.NO\)/);
  assert.doesNotMatch(script, /SaveOptions\.YES|\.save\(/);
});

test("the Markdown report renders steps, files and cleanup", () => {
  const markdown = renderMarkdownReport({
    result: "pass",
    summary: { pass: 2, fail: 0, skip: 1 },
    durationMs: 12_345,
    startedAt: "2026-12-14T09:00:00.000Z",
    environment: { packageVersion: "0.4.0", gitCommit: "abc123", indesign: { application: "Adobe InDesign 2025", version: "20.0.1.50" },
      os: "Windows 11 Pro 10.0.22631 x64", node: "v22.12.0", options: "InDesign must already be open" },
    outputFolder: "%USERPROFILE%\\AppData\\Local\\Temp\\indesign-mcp-smoke-1",
    steps: [
      { name: "Add a text frame", tool: "indesign_add_text_frame", status: "pass", durationMs: 120, detail: "Frame 231 | " + TURKISH_SAMPLE },
      { name: "Export PDF", tool: "indesign_export_pdf", status: "skip", durationMs: null, detail: "Skipped" },
    ],
    files: [{ name: "smoke-document.pdf", sizeBytes: 1234, signature: "%PDF- header", ok: true }],
    cleanup: { closed: ["smoke-document.indd"], otherDocumentsBefore: 1, otherDocumentsAfter: 1, error: null },
  });
  assert.match(markdown, /\*\*Result: PASS\*\*/);
  assert.match(markdown, /Adobe InDesign 2025 20\.0\.1\.50/);
  assert.match(markdown, /Frame 231 \\\| ğüşıöç İĞÜŞÖÇ/, "table cells escape pipes and keep Turkish text");
  assert.match(markdown, /\| smoke-document\.pdf \| 1234 \| %PDF- header \| yes \|/);
  assert.match(markdown, /1 before, 1 after/);
});

test("npm run smoke refuses to run off Windows with a clear message", { skip: process.platform === "win32" }, () => {
  const result = spawnSync(process.execPath, [smokeScript], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /runs on Windows only/);
  assert.equal(result.stdout, "");
});

test("every smoke test tool call matches the server's real input schemas", { skip: process.platform === "win32" }, async () => {
  // On Linux every COM tool stops with "Windows only" after its input passed
  // schema validation, so any other error means the smoke test sends bad input.
  const server = await startMcpServer({ env: { INDESIGN_PANEL_HTTP_ENABLED: "false" } });
  try {
    const paths = smokePaths("C:\\Temp\\indesign-mcp-smoke-20261214-090507");
    const calls = [
      ...Object.values(smokeToolArguments(paths, { frameId: 231, documentIndex: 1 })),
      ...Object.values(smokeToolArguments(paths, { frameId: 231, documentIndex: 1, styleScript: "smoke/create-smoke-style.jsx" })),
    ];
    for (const [tool, args] of calls) {
      const response = await server.callTool(tool, args);
      if (tool === "indesign_diagnose") {
        assert.equal(response.isError, false, response.text);
      } else {
        assert.equal(response.isError, true);
        assert.match(response.text, /runs on Windows only|Trusted JSX execution is disabled/, tool + ": " + response.text);
      }
    }
  } finally {
    await server.stop();
  }
});
