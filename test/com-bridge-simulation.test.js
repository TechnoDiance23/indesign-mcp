// End-to-end MCP tests for the COM tools against a simulated PowerShell bridge.
//
// These tests speak real MCP JSON-RPC over stdio to src/index.js. The
// PowerShell process is replaced by test/fixtures/com-sim/fake-powershell.cjs,
// which decodes the payload and executes the generated ExtendScript against a
// mock InDesign DOM. They therefore cover protocol handling, input validation,
// payload transport and script generation, but NOT real InDesign behaviour.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  logFile = path.join(workDir, "bridge.log");
  child = spawn(process.execPath, ["--require", preload, entryPoint], {
    cwd: workDir,
    env: { ...process.env, POWERSHELL_EXE: fakePowerShell, FAKE_LOG: logFile, INDESIGN_PANEL_HTTP_ENABLED: "false" },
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
    "indesign_uxp_status",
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
