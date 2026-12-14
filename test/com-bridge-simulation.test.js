// End-to-end MCP tests for the COM tools against a simulated PowerShell bridge.
//
// These tests speak real MCP JSON-RPC over stdio to src/index.js. The
// PowerShell process is replaced by test/fixtures/com-sim/fake-powershell.cjs,
// which decodes the payload and executes the generated ExtendScript against a
// mock InDesign DOM. They therefore cover protocol handling, input validation,
// payload transport and script generation, but NOT real InDesign behaviour.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const entryPoint = fileURLToPath(new URL("../src/index.js", import.meta.url));
const preload = fileURLToPath(new URL("./fixtures/com-sim/force-win32.cjs", import.meta.url));
const fakePowerShell = fileURLToPath(new URL("./fixtures/com-sim/fake-powershell.cjs", import.meta.url));
const skip = process.platform === "win32" ? "simulation relies on a POSIX shebang test double" : false;

let child;
let workDir;
let logFile;
let lastScriptFile;
let nextId = 0;
const waiters = new Map();

function rpc(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 15000);
    waiters.set(id, message => { clearTimeout(timer); resolve(message); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function callTool(name, args) {
  const response = await rpc("tools/call", { name, arguments: args });
  assert.ok(response.result, `no result for ${name}: ${JSON.stringify(response.error)}`);
  const text = response.result.content?.[0]?.text ?? "";
  return { isError: Boolean(response.result.isError), text, json: response.result.isError ? null : JSON.parse(text) };
}

before(async () => {
  if (skip) return;
  // On POSIX, "C:\out" is just a directory name relative to the server's cwd,
  // which lets the Windows path checks run unchanged.
  workDir = mkdtempSync(path.join(tmpdir(), "indesign-mcp-sim-"));
  mkdirSync(path.join(workDir, "C:\\out"));
  // On POSIX these are files named literally "C:\out\...", which is what the
  // server's path checks stat when given those Windows paths.
  for (const name of ["photo.png", "logo.SVG", "notes.txt", "taken_002.png"]) {
    writeFileSync(path.join(workDir, "C:\\out\\" + name), "x");
  }
  logFile = path.join(workDir, "bridge.log");
  lastScriptFile = path.join(workDir, "last-script.jsx");
  child = spawn(process.execPath, ["--require", preload, entryPoint], {
    cwd: workDir,
    env: {
      ...process.env,
      POWERSHELL_EXE: fakePowerShell,
      FAKE_LOG: logFile,
      FAKE_LAST_SCRIPT: lastScriptFile,
      // The mock DOM treats these lookups as missing and gives the active document 6 pages.
      FAKE_MISSING: "__missing__,424242",
      FAKE_ACTIVE_PAGES: "6",
      INDESIGN_PANEL_HTTP_ENABLED: "false",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      waiters.get(message.id)?.(message);
    }
  });
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sim", version: "0" } });
  assert.equal(init.result.serverInfo.name, "indesign-mcp");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
});

after(() => {
  child?.stdin.end();
  child?.kill();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test("lists every COM and UXP tool with an input schema", { skip }, async () => {
  const { result } = await rpc("tools/list", {});
  const names = result.tools.map(tool => tool.name).sort();
  for (const expected of [
    "indesign_add_text_frame", "indesign_create_document", "indesign_create_layout", "indesign_export_pdf",
    "indesign_open_document", "indesign_run_trusted_script", "indesign_save_active_document", "indesign_status",
    "indesign_uxp_status", "indesign_place_image", "indesign_export_page_images", "indesign_apply_paragraph_style",
    "indesign_diagnose", "indesign_get_document_info", "indesign_find_replace_text",
  ]) assert.ok(names.includes(expected), `missing tool ${expected}`);
  for (const tool of result.tools) {
    assert.equal(tool.inputSchema.type, "object", `${tool.name} has no object schema`);
    assert.doesNotMatch(tool.description, /[ğüşıöçĞÜŞİÖÇ]/u, `${tool.name} description is not English`);
  }
});

test("status and document creation run through the bridge", { skip }, async () => {
  const status = await callTool("indesign_status", {});
  assert.equal(status.isError, false);
  const created = await callTool("indesign_create_document", { pages: 3 });
  assert.equal(created.isError, false, created.text);
  assert.equal(created.json.pages, 3);
});

test("the full 8,000-character text limit works with non-ASCII text (stdin transport)", { skip }, async () => {
  const text = "ğüşıöçĞÜŞİÖÇ".repeat(666) + "ab";
  assert.equal(text.length, 7994);
  const result = await callTool("indesign_add_text_frame", { top_pt: 10, left_pt: 10, bottom_pt: 100, right_pt: 200, text });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.json.textLength, text.length);
});

test("a 20-page layout within the schema limits is accepted", { skip }, async () => {
  // 20 pages x 6 elements = the 120-element maximum; text stays under the 5,000-character total.
  const page = {
    background: "#112233",
    elements: [
      ...Array.from({ length: 5 }, (_, k) => ({
        type: "text", bounds_pt: [10 + k * 50, 10, 50 + k * 50, 300], text: "Section heading " + k + ": caption text here ok",
        font_size_pt: 14, color: "#AABBCC", align: "center",
      })),
      { type: "ellipse", bounds_pt: [300, 20, 400, 200], fill: "#336699", stroke: "#000000", stroke_width_pt: 2 },
    ],
  };
  const result = await callTool("indesign_create_layout", { pages: Array(20).fill(page), output_indd: "C:\\out\\large.indd" });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.json.pages, 20);
  const lastCall = JSON.parse(readFileSync(logFile, "utf8").trim().split("\n").at(-1));
  assert.ok(lastCall.len > 32767, "payload should exceed the Windows command-line limit to prove stdin transport");
});

test("layout with PDF export and validation errors", { skip }, async () => {
  const ok = await callTool("indesign_create_layout", {
    pages: [{ elements: [{ type: "rectangle", bounds_pt: [0, 0, 100, 100], fill: "#FF0000" }] }],
    output_indd: "C:\\out\\poster.indd", output_pdf: "C:\\out\\poster.pdf",
  });
  assert.equal(ok.isError, false, ok.text);
  assert.ok(ok.json.pdfPath);

  const outside = await callTool("indesign_create_layout", {
    pages: [{ elements: [{ type: "rectangle", bounds_pt: [0, 0, 900, 100], fill: "#FF0000" }] }],
    output_indd: "C:\\out\\bad.indd",
  });
  assert.equal(outside.isError, true);
  assert.match(outside.text, /beyond the page/);

  const wrongExtension = await callTool("indesign_create_layout", {
    pages: [{ elements: [] }], output_indd: "C:\\out\\bad.pdf",
  });
  assert.match(wrongExtension.text, /must end with \.indd/);

  const missingImage = await callTool("indesign_create_layout", {
    pages: [{ elements: [{ type: "image", bounds_pt: [0, 0, 100, 100], path: "C:\\out\\missing.png" }] }],
    output_indd: "C:\\out\\img.indd",
  });
  assert.match(missingImage.text, /Image was not found/);

  const missingFolder = await callTool("indesign_create_layout", {
    pages: [{ elements: [] }], output_indd: "C:\\missing\\new.indd", output_pdf: "C:\\out\\new.pdf",
  });
  assert.equal(missingFolder.isError, true);
  assert.match(missingFolder.text, /The folder for the INDD path was not found/);
  const missingPdfFolder = await callTool("indesign_create_layout", {
    pages: [{ elements: [] }], output_indd: "C:\\out\\new.indd", output_pdf: "C:\\missing\\new.pdf",
  });
  assert.match(missingPdfFolder.text, /The folder for the PDF path was not found/);
  for (const message of [missingFolder.text, missingPdfFolder.text]) {
    assert.doesNotMatch(message, /yolu/u, "error messages must be English");
  }
});

test("save and export reject relative paths and wrong extensions", { skip }, async () => {
  const relative = await callTool("indesign_save_active_document", { path: "out\\file.indd" });
  assert.match(relative.text, /absolute Windows path/);
  const pdf = await callTool("indesign_export_pdf", { path: "C:\\out\\file.txt" });
  assert.match(pdf.text, /must end with \.pdf/);
  const exported = await callTool("indesign_export_pdf", { path: "C:\\out\\file.pdf" });
  assert.equal(exported.isError, false, exported.text);
});

test("trusted script execution requires explicit approval", { skip }, async () => {
  const denied = await callTool("indesign_run_trusted_script", { script_path: "sample.jsx", confirm: false });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /Explicit approval/);
});

function lastScript() {
  return readFileSync(lastScriptFile, "utf8");
}

function bridgeCallCount() {
  return readFileSync(logFile, "utf8").trim().split("\n").length;
}

test("new COM tools declare accurate annotations and strict schemas", { skip }, async () => {
  const { result } = await rpc("tools/list", {});
  const byName = Object.fromEntries(result.tools.map(tool => [tool.name, tool]));
  const place = byName.indesign_place_image;
  assert.equal(place.annotations.readOnlyHint, false);
  assert.equal(place.annotations.destructiveHint, false);
  assert.deepEqual(place.inputSchema.required.sort(), ["bottom_pt", "left_pt", "path", "right_pt", "top_pt"]);
  assert.deepEqual(place.inputSchema.properties.fit.enum, ["proportional_center", "fill_proportional", "none"]);
  const exporter = byName.indesign_export_page_images;
  assert.equal(exporter.annotations.destructiveHint, true);
  assert.equal(exporter.inputSchema.properties.resolution_ppi.minimum, 72);
  assert.equal(exporter.inputSchema.properties.resolution_ppi.maximum, 600);
  assert.equal(exporter.inputSchema.properties.overwrite.default, false);
  assert.deepEqual(exporter.inputSchema.properties.jpeg_quality.enum, ["low", "medium", "high", "maximum"]);
  const style = byName.indesign_apply_paragraph_style;
  assert.equal(style.annotations.readOnlyHint, false);
  assert.equal(style.annotations.idempotentHint, true);
  assert.deepEqual(style.inputSchema.required.sort(), ["frame_id", "style"]);
  for (const tool of [place, exporter, style]) assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
});

test("indesign_place_image places an image and validates its input", { skip }, async () => {
  const placed = await callTool("indesign_place_image", {
    path: "C:\\out\\photo.png", page_index: 2, top_pt: 10, left_pt: 20, bottom_pt: 210, right_pt: 320,
  });
  assert.equal(placed.isError, false, placed.text);
  assert.equal(placed.json.pageIndex, 2);
  assert.deepEqual(placed.json.boundsPt, [10, 20, 210, 320]);
  assert.equal(placed.json.fit, "proportional_center");
  assert.equal(typeof placed.json.frameId, "number");
  assert.match(lastScript(), /measurementUnit = previousUnit/);

  const filled = await callTool("indesign_place_image", {
    path: "C:\\out\\logo.SVG", document_index: 0, top_pt: 0, left_pt: 0, bottom_pt: 50, right_pt: 50, fit: "fill_proportional",
  });
  assert.equal(filled.isError, false, filled.text);
  assert.equal(filled.json.fit, "fill_proportional");

  const before = bridgeCallCount();
  const missing = await callTool("indesign_place_image", { path: "C:\\out\\none.png", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(missing.text, /Image was not found/);
  const wrongType = await callTool("indesign_place_image", { path: "C:\\out\\notes.txt", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(wrongType.text, /Unsupported image type '\.txt'/);
  const relative = await callTool("indesign_place_image", { path: "out\\photo.png", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(relative.text, /absolute Windows path/);
  const inverted = await callTool("indesign_place_image", { path: "C:\\out\\photo.png", top_pt: 50, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(inverted.text, /bottom must be greater than its top/);
  const badFit = await callTool("indesign_place_image", { path: "C:\\out\\photo.png", top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10, fit: "stretch" });
  assert.equal(badFit.isError, true);
  assert.equal(bridgeCallCount(), before, "invalid input must not reach InDesign");

  const beyondPage = await callTool("indesign_place_image", { path: "C:\\out\\photo.png", top_pt: 0, left_pt: 0, bottom_pt: 900, right_pt: 10 });
  assert.match(beyondPage.text, /extends beyond the page/);
  const noPage = await callTool("indesign_place_image", { path: "C:\\out\\photo.png", page_index: 6, top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(noPage.text, /page_index 6 does not exist/);
  const noDocument = await callTool("indesign_place_image", { path: "C:\\out\\photo.png", document_index: 3, top_pt: 0, left_pt: 0, bottom_pt: 10, right_pt: 10 });
  assert.match(noDocument.text, /no document with index 3/);
});

test("indesign_export_page_images writes numbered files and refuses overwrites", { skip }, async () => {
  const all = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "brochure" });
  assert.equal(all.isError, false, all.text);
  assert.deepEqual(all.json.pages, [1, 2, 3, 4, 5, 6]);
  assert.equal(all.json.files.length, 6);
  assert.equal(all.json.files[0], "C:\\out\\brochure_001.png");
  assert.equal(all.json.resolutionPpi, 150);
  assert.equal(all.json.preferencesRestored, true);
  assert.match(lastScript(), /exportingSpread = saved\.spread/);

  const range = await callTool("indesign_export_page_images", {
    folder: "C:\\out\\", prefix: "proof", format: "jpeg", pages: "5, 1-2", resolution_ppi: 300, jpeg_quality: "maximum",
  });
  assert.equal(range.isError, false, range.text);
  assert.deepEqual(range.json.pages, [1, 2, 5]);
  assert.deepEqual(range.json.files, ["C:\\out\\proof_001.jpg", "C:\\out\\proof_002.jpg", "C:\\out\\proof_005.jpg"]);

  const before = bridgeCallCount();
  const taken = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "taken", pages: "1-3" });
  assert.match(taken.text, /taken_002\.png already exists\. Pass overwrite=true/);
  const badRange = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "x", pages: "3-1" });
  assert.match(badRange.text, /runs backwards/);
  const badPrefix = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "a/b" });
  assert.match(badPrefix.text, /prefix cannot contain/);
  const missingFolder = await callTool("indesign_export_page_images", { folder: "C:\\missing", prefix: "x" });
  assert.match(missingFolder.text, /Output folder was not found/);
  const fileAsFolder = await callTool("indesign_export_page_images", { folder: "C:\\out\\notes.txt", prefix: "x" });
  assert.match(fileAsFolder.text, /Output folder must be a folder/);
  const pngQuality = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "x", jpeg_quality: "low" });
  assert.match(pngQuality.text, /jpeg_quality can only be used with format jpeg/);
  const lowResolution = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "x", resolution_ppi: 50 });
  assert.equal(lowResolution.isError, true);
  assert.equal(bridgeCallCount(), before, "invalid input must not reach InDesign");

  const replaced = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "taken", pages: "2", overwrite: true });
  assert.equal(replaced.isError, false, replaced.text);
  assert.deepEqual(replaced.json.files, ["C:\\out\\taken_002.png"]);
  // The mock reports any File whose path contains "__exists__" as existing, so
  // this exercises the in-InDesign check that guards "all".
  const existsInHost = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "__exists__" });
  assert.match(existsInHost.text, /6 target file\(s\) already exist/);
  const pageTooHigh = await callTool("indesign_export_page_images", { folder: "C:\\out", prefix: "x", pages: "7" });
  assert.match(pageTooHigh.text, /Page 7 does not exist; the document has 6 page/);
});

test("indesign_apply_paragraph_style applies existing styles only", { skip }, async () => {
  const grouped = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "Headings/Title" });
  assert.equal(grouped.isError, false, grouped.text);
  assert.equal(grouped.json.frameId, 7);
  assert.equal(grouped.json.stylePath, "Headings/Title");
  assert.equal(grouped.json.clearedOverrides, false);
  assert.match(lastScript(), /applyParagraphStyle/);

  const plain = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "[Basic Paragraph]", clear_overrides: true });
  assert.equal(plain.isError, false, plain.text);
  assert.equal(plain.json.clearedOverrides, true);

  const missingStyle = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "__missing__" });
  assert.match(missingStyle.text, /Paragraph style "__missing__" was not found in the active document\. This tool never creates styles/);
  const missingGroup = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "__missing__/Body" });
  assert.match(missingGroup.text, /Paragraph style group "__missing__" was not found/);
  const missingNested = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "Headings/__missing__" });
  assert.match(missingNested.text, /Paragraph style "Headings\/__missing__" was not found/);
  const missingFrame = await callTool("indesign_apply_paragraph_style", { frame_id: 424242, style: "Body" });
  assert.match(missingFrame.text, /No text frame with id 424242 was found/);

  const before = bridgeCallCount();
  const emptySegment = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "Headings//Title" });
  assert.match(emptySegment.text, /style path has an empty part/);
  const badId = await callTool("indesign_apply_paragraph_style", { frame_id: 0, style: "Body" });
  assert.equal(badId.isError, true);
  const extraField = await callTool("indesign_apply_paragraph_style", { frame_id: 7, style: "Body", create: true });
  assert.equal(extraField.isError, true);
  assert.equal(bridgeCallCount(), before, "invalid input must not reach InDesign");
});

test("indesign_status connects only to a running InDesign", { skip }, async () => {
  const status = await callTool("indesign_status", {});
  assert.equal(status.isError, false, status.text);
  assert.equal(status.json.version, "20.0.1.50");
  assert.ok("activeDocumentName" in status.json);
  const lastCall = JSON.parse(readFileSync(logFile, "utf8").trim().split("\n").at(-1));
  assert.ok(lastCall.tail.includes("activeDocumentName"));
});

test("indesign_get_document_info and indesign_find_replace_text declare accurate annotations", { skip }, async () => {
  const { result } = await rpc("tools/list", {});
  const byName = Object.fromEntries(result.tools.map(tool => [tool.name, tool]));
  const info = byName.indesign_get_document_info;
  assert.equal(info.annotations.readOnlyHint, true);
  assert.equal(info.annotations.idempotentHint, true);
  assert.equal(info.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(info.inputSchema.properties), ["document_index"]);
  const findReplace = byName.indesign_find_replace_text;
  assert.equal(findReplace.annotations.readOnlyHint, false);
  assert.equal(findReplace.annotations.destructiveHint, true);
  assert.equal(findReplace.annotations.idempotentHint, false);
  assert.equal(findReplace.inputSchema.additionalProperties, false);
  assert.deepEqual(findReplace.inputSchema.required, ["find"]);
  assert.equal(findReplace.inputSchema.properties.dry_run.default, true);
  assert.equal(findReplace.inputSchema.properties.include_locked.default, false);
  assert.equal(findReplace.inputSchema.properties.find.maxLength, 255);
});

test("indesign_get_document_info returns the summary shape and restores script units", { skip }, async () => {
  const info = await callTool("indesign_get_document_info", {});
  assert.equal(info.isError, false, info.text);
  for (const key of ["documentName", "isActive", "saved", "modified", "path", "pageCount", "pageSizePt", "facingPages",
    "textFrames", "graphics", "paragraphStyles", "characterStyles", "fonts"]) assert.ok(key in info.json, "missing " + key);
  for (const key of ["textFrames", "graphics", "fonts"]) {
    assert.equal(typeof info.json[key].total, "number");
    assert.equal(typeof info.json[key].truncated, "boolean");
    assert.ok(Array.isArray(info.json[key].items));
  }
  assert.ok(Array.isArray(info.json.paragraphStyles.names));
  const script = lastScript();
  assert.match(script, /app\.scriptPreferences\.measurementUnit = MeasurementUnits\.POINTS/);
  assert.match(script, /finally \{\s*app\.scriptPreferences\.measurementUnit = previousUnit;/);
  assert.doesNotMatch(script, /viewPreferences/, "the document's own ruler units must not change");
  assert.match(script, /"textPreviewChars":80/);

  const indexed = await callTool("indesign_get_document_info", { document_index: 0 });
  assert.equal(indexed.isError, false, indexed.text);
  const before = bridgeCallCount();
  const extra = await callTool("indesign_get_document_info", { document_index: 0, verbose: true });
  assert.equal(extra.isError, true);
  const negative = await callTool("indesign_get_document_info", { document_index: -1 });
  assert.equal(negative.isError, true);
  assert.equal(bridgeCallCount(), before, "invalid input must not reach InDesign");
  const noDocument = await callTool("indesign_get_document_info", { document_index: 3 });
  assert.match(noDocument.text, /no document with index 3/);
});

test("indesign_find_replace_text counts by default and replaces only when asked", { skip }, async () => {
  const dry = await callTool("indesign_find_replace_text", { find: "ğüşıöç" });
  assert.equal(dry.isError, false, dry.text);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.find, "ğüşıöç");
  assert.equal(typeof dry.json.matchCount, "number");
  assert.equal(dry.json.changedCount, 0);
  assert.deepEqual(dry.json.options, { caseSensitive: false, wholeWord: false, includeLocked: false });
  assert.equal(dry.json.preferencesRestored, true);
  let script = lastScript();
  assert.match(script, /"replace":null/);
  assert.match(script, /"dryRun":true/);
  // Find/Change preferences are cleared before and after, and options are restored.
  assert.equal((script.match(/app\.findTextPreferences = NothingEnum\.NOTHING/g) || []).length, 2);
  assert.equal((script.match(/app\.changeTextPreferences = NothingEnum\.NOTHING/g) || []).length, 2);
  assert.match(script, /options\[optionNames\[r\]\] = savedOptions\[optionNames\[r\]\]/);
  assert.match(script, /"includeLocked":false/);

  const replaced = await callTool("indesign_find_replace_text", {
    find: "1^2", replace: "a\tb", dry_run: false, case_sensitive: true, whole_word: true, include_locked: true,
  });
  assert.equal(replaced.isError, false, replaced.text);
  assert.equal(replaced.json.dryRun, false);
  assert.equal(replaced.json.replace, "a\tb");
  assert.equal(replaced.json.changedCount, replaced.json.matchCount);
  script = lastScript();
  // Carets are escaped and tabs become ^t so the text matches literally.
  assert.match(script, /"find":"1\^\^2"/);
  assert.match(script, /"replace":"a\^tb"/);

  const before = bridgeCallCount();
  const empty = await callTool("indesign_find_replace_text", { find: "" });
  assert.equal(empty.isError, true);
  const noReplace = await callTool("indesign_find_replace_text", { find: "x", dry_run: false });
  assert.match(noReplace.text, /Pass replace/);
  const tooLong = await callTool("indesign_find_replace_text", { find: "x".repeat(256) });
  assert.equal(tooLong.isError, true);
  const control = await callTool("indesign_find_replace_text", { find: "a\u0007" });
  assert.match(control.text, /control characters/);
  const grep = await callTool("indesign_find_replace_text", { find: "x", grep: true });
  assert.equal(grep.isError, true);
  assert.equal(bridgeCallCount(), before, "invalid input must not reach InDesign");
});
