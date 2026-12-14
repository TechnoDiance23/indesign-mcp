// Helpers for scripts/smoke-test.mjs that do not need Windows or InDesign, so
// they can be unit tested anywhere (test/smoke-lib.test.js).
import { spawn } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { makeScript } from "../src/com-bridge.js";

export const SMOKE_MARKER = "InDesign MCP smoke test";
export const TURKISH_SAMPLE = "ğüşıöç İĞÜŞÖÇ";
export const FIND_TEXT = "ğüşıöç";
export const REPLACE_TEXT = "ĞÜŞIÖÇ";
export const STYLE_GROUP_PATH = "MCP Smoke/Smoke Heading";
export const BASIC_PARAGRAPH = "[Basic Paragraph]";
export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Every InDesign document starts with this database GUID (0606EDF5-D81D-46E5-BD31-EFE7FE74B71D).
export const INDD_SIGNATURE = Buffer.from([0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5, 0xbd, 0x31, 0xef, 0xe7, 0xfe, 0x74, 0xb7, 0x1d]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A small, valid 8-bit RGB PNG (a colour gradient) built without any download or dependency. */
export function makeTestPng(width = 96, height = 64) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3); // filter byte 0 (None) + pixels
    for (let x = 0; x < width; x++) {
      row[1 + x * 3] = Math.round((x / (width - 1)) * 255);
      row[2 + x * 3] = Math.round((y / (height - 1)) * 255);
      row[3 + x * 3] = 0x88;
    }
    rows.push(row);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function readHead(filePath, length) {
  const handle = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(handle, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(handle);
  }
}

/**
 * Check one output file. kind is "pdf", "png" or "indd". PDF and PNG must
 * carry their signature; the INDD signature is recorded but not required.
 */
export function verifyOutputFile(filePath, kind) {
  const result = { name: path.win32.basename(filePath), kind, exists: false, sizeBytes: 0, signature: "not checked", ok: false };
  let info;
  try {
    info = statSync(filePath);
  } catch {
    return result;
  }
  result.exists = info.isFile();
  result.sizeBytes = info.size;
  if (!result.exists || info.size === 0) return result;
  const head = readHead(filePath, 16);
  if (kind === "pdf") {
    result.signature = head.subarray(0, 5).toString("latin1") === "%PDF-" ? "%PDF- header" : "missing %PDF- header";
    result.ok = result.signature === "%PDF- header";
  } else if (kind === "png") {
    result.signature = head.subarray(0, 8).equals(PNG_SIGNATURE) ? "PNG signature" : "missing PNG signature";
    result.ok = result.signature === "PNG signature";
  } else {
    result.signature = head.equals(INDD_SIGNATURE) ? "InDesign document header" : "unrecognised header (not required)";
    result.ok = true;
  }
  return result;
}

/** Replace the user's profile folder with %USERPROFILE% in every string of a report. */
export function sanitizeForReport(value, homeDirectory) {
  if (!homeDirectory || homeDirectory.length < 3) return value;
  const escaped = homeDirectory.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(escaped, "giu");
  const visit = item => {
    if (typeof item === "string") return item.replace(pattern, "%USERPROFILE%");
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, visit(entry)]));
    return item;
  };
  return visit(value);
}

export function timestampForFolder(date = new Date()) {
  const pad = number => String(number).padStart(2, "0");
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + "-" + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

export function parseSmokeOptions(argv) {
  const options = { launch: false, styleScript: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === "--launch") options.launch = true;
    else if (value === "--help" || value === "-h") options.help = true;
    else if (value === "--style-script") {
      const scriptPath = argv[++index];
      if (!scriptPath || scriptPath.startsWith("--")) throw new Error("--style-script needs a .jsx path relative to INDESIGN_TRUSTED_SCRIPT_DIR.");
      options.styleScript = scriptPath;
    } else throw new Error("Unknown option " + value + ". Use --launch, --style-script <relative .jsx path> or --help.");
  }
  return options;
}

/** File names the smoke test writes inside its own temporary folder. */
export function smokePaths(folder) {
  const join = name => path.win32.join(folder, name);
  return {
    folder,
    image: join("smoke-image.png"),
    indd: join("smoke-document.indd"),
    pdf: join("smoke-document.pdf"),
    pagePrefix: "smoke-page",
    pageImages: [join("smoke-page_001.png"), join("smoke-page_002.png")],
    layoutIndd: join("smoke-layout.indd"),
    layoutPdf: join("smoke-layout.pdf"),
    reportJson: join("smoke-report.json"),
    reportMarkdown: join("smoke-report.md"),
  };
}

/**
 * The arguments of every tool call the smoke test makes, in order. Kept here
 * so a unit test can check them against the server's real input schemas.
 */
export function smokeToolArguments(paths, { frameId = 1, documentIndex = 0, styleScript = null } = {}) {
  return {
    status: ["indesign_status", {}],
    diagnose: ["indesign_diagnose", {}],
    createDocument: ["indesign_create_document", { width_pt: 595, height_pt: 842, pages: 2, facing_pages: false }],
    addTextFrame: ["indesign_add_text_frame", { page_index: 0, top_pt: 72, left_pt: 72, bottom_pt: 200, right_pt: 523, text: SMOKE_MARKER + ": " + TURKISH_SAMPLE }],
    placeImage: ["indesign_place_image", { path: paths.image, page_index: 0, top_pt: 220, left_pt: 72, bottom_pt: 420, right_pt: 372, fit: "proportional_center" }],
    runStyleScript: ["indesign_run_trusted_script", { script_path: styleScript ?? "create-smoke-style.jsx", confirm: true }],
    applyStyle: ["indesign_apply_paragraph_style", { frame_id: frameId, style: styleScript ? STYLE_GROUP_PATH : BASIC_PARAGRAPH }],
    save: ["indesign_save_active_document", { path: paths.indd }],
    exportPdf: ["indesign_export_pdf", { path: paths.pdf, document_index: documentIndex }],
    exportPageImages: ["indesign_export_page_images", { folder: paths.folder, prefix: paths.pagePrefix, format: "png", pages: "all", resolution_ppi: 72, document_index: documentIndex }],
    createLayout: ["indesign_create_layout", {
      width_pt: 595,
      height_pt: 842,
      pages: [{
        background: "#F4F1EA",
        elements: [
          { type: "text", bounds_pt: [60, 60, 140, 535], text: SMOKE_MARKER + " layout: " + TURKISH_SAMPLE, font_size_pt: 20, color: "#1F3A5F", align: "left" },
          { type: "rectangle", bounds_pt: [160, 60, 260, 300], fill: "#245B4A", stroke: "#000000", stroke_width_pt: 1 },
          { type: "ellipse", bounds_pt: [160, 320, 260, 535], fill: "#C8553D" },
          { type: "image", bounds_pt: [280, 60, 480, 360], path: paths.image },
        ],
      }],
      output_indd: paths.layoutIndd,
      output_pdf: paths.layoutPdf,
    }],
    openDocument: ["indesign_open_document", { path: paths.indd }],
    documentInfo: ["indesign_get_document_info", { document_index: documentIndex }],
    findDryRun: ["indesign_find_replace_text", { find: FIND_TEXT, case_sensitive: true, document_index: documentIndex }],
    findReplace: ["indesign_find_replace_text", { find: FIND_TEXT, replace: REPLACE_TEXT, case_sensitive: true, dry_run: false, document_index: documentIndex }],
  };
}

/**
 * ExtendScript that closes, without saving, only the documents the smoke test
 * created: saved documents inside its own folder, and unsaved documents with
 * one of the given untitled names. Everything else is left alone.
 */
export function closeSmokeDocumentsScript(folder, untitledNames) {
  return makeScript({ folder: folder.toLowerCase().replace(/\\?$/u, "\\"), untitledNames }, [
    "var closed = [];",
    "for (var i = app.documents.length - 1; i >= 0; i--) {",
    "  var doc = app.documents.item(i);",
    "  var docPath = null;",
    "  try { if (doc.saved) docPath = String(doc.fullName.fsName); } catch (e) {}",
    "  var ours = false;",
    "  if (docPath !== null) {",
    "    ours = String(docPath.toLowerCase()).indexOf(args.folder) === 0;",
    "  } else {",
    "    for (var n = 0; n < args.untitledNames.length; n++) {",
    "      if (String(doc.name) === args.untitledNames[n]) ours = true;",
    "    }",
    "  }",
    "  if (ours) {",
    "    var name = String(doc.name);",
    "    doc.close(SaveOptions.NO);",
    "    closed.push(name);",
    "  }",
    "}",
    "return {closed:closed, remaining:app.documents.length};",
  ].join("\n"));
}

/** Minimal MCP client over stdio, the same way an MCP host talks to the server. */
export function startStdioClient(entryPoint, { env, cwd }) {
  const child = spawn(process.execPath, [entryPoint], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let nextId = 0;
  let buffer = "";
  let stderr = "";
  const waiters = new Map();
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      waiters.get(message.id)?.(message);
    }
  });
  const exited = new Promise(resolve => child.once("exit", resolve));

  function send(message) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  function request(method, params, timeoutMs) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id);
        reject(new Error("No answer to " + method + " within " + timeoutMs + " ms. Server log: " + stderr.trim()));
      }, timeoutMs);
      waiters.set(id, message => {
        clearTimeout(timer);
        waiters.delete(id);
        if (message.error) reject(new Error(method + " failed: " + message.error.message));
        else resolve(message.result);
      });
      send({ id, method, params });
    });
  }

  return {
    async initialize(timeoutMs = 30_000) {
      const result = await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "indesign-mcp-smoke-test", version: "1" },
      }, timeoutMs);
      send({ method: "notifications/initialized" });
      return result;
    },
    listTools: timeoutMs => request("tools/list", {}, timeoutMs ?? 30_000),
    async callTool(name, args, timeoutMs) {
      const result = await request("tools/call", { name, arguments: args }, timeoutMs);
      const text = result.content?.[0]?.text ?? "";
      if (result.isError) return { ok: false, error: text };
      return { ok: true, value: JSON.parse(text) };
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
}

const STATUS_LABEL = { pass: "PASS", fail: "FAIL", skip: "SKIP", warn: "WARN" };

function cell(value) {
  return String(value ?? "").replace(/\|/gu, "\\|").replace(/\r?\n/gu, " ");
}

/** Markdown summary of a finished (already sanitised) report. */
export function renderMarkdownReport(report) {
  const lines = [
    "# InDesign MCP smoke test report",
    "",
    "**Result: " + report.result.toUpperCase() + "** (" + report.summary.pass + " passed, " + report.summary.fail + " failed, " + report.summary.skip + " skipped) in " + (report.durationMs / 1000).toFixed(1) + " s",
    "",
    "| Item | Value |",
    "| --- | --- |",
    "| Package | " + cell(report.environment.packageVersion) + " |",
    "| Git commit | " + cell(report.environment.gitCommit ?? "not available") + " |",
    "| InDesign | " + cell(report.environment.indesign ? report.environment.indesign.application + " " + report.environment.indesign.version : "not reached") + " |",
    "| Windows | " + cell(report.environment.os) + " |",
    "| Node.js | " + cell(report.environment.node) + " |",
    "| Started | " + cell(report.startedAt) + " |",
    "| Options | " + cell(report.environment.options) + " |",
    "| Output folder | " + cell(report.outputFolder) + " |",
    "",
    "## Steps",
    "",
    "| # | Step | Tool | Result | Time (ms) | Detail |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  report.steps.forEach((step, index) => {
    lines.push("| " + (index + 1) + " | " + cell(step.name) + " | " + cell(step.tool ?? "") + " | " + STATUS_LABEL[step.status] + " | " +
      (step.durationMs ?? "") + " | " + cell(step.detail) + " |");
  });
  lines.push("", "## Output files", "", "| File | Size (bytes) | Check | OK |", "| --- | --- | --- | --- |");
  for (const file of report.files) {
    lines.push("| " + cell(file.name) + " | " + file.sizeBytes + " | " + cell(file.signature) + " | " + (file.ok ? "yes" : "no") + " |");
  }
  lines.push("", "## Cleanup", "");
  lines.push("- Documents closed without saving: " + (report.cleanup.closed.length ? report.cleanup.closed.map(cell).join(", ") : "none"));
  lines.push("- Your other open documents: " + report.cleanup.otherDocumentsBefore + " before, " + (report.cleanup.otherDocumentsAfter ?? "unknown") + " after");
  if (report.cleanup.error) lines.push("- Cleanup problem: " + cell(report.cleanup.error));
  lines.push("", "Share this file (smoke-report.md) in a GitHub issue or pull request. It contains no document names of yours; your profile folder is shown as %USERPROFILE%.", "");
  return lines.join("\n");
}
