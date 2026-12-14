#!/usr/bin/env node
// Real-environment smoke test: `npm run smoke` on Windows with InDesign open.
//
// It starts the MCP server (src/index.js) and talks to it over stdio with
// JSON-RPC, exactly like an MCP client, then exercises the COM tools against
// the running InDesign. Everything it writes goes into a new temporary folder,
// %TEMP%\indesign-mcp-smoke-<timestamp>, together with smoke-report.json and
// smoke-report.md. Before every step that acts on "the active document" it
// checks that the active document is its own; it never edits, saves or closes
// your other documents, and at the end it closes only the documents it
// created, without saving.
//
// Options:
//   --launch                    start InDesign if it is not running (default: require it to be open)
//   --style-script <file.jsx>   also run this trusted script (relative to INDESIGN_TRUSTED_SCRIPT_DIR)
//                               to create the "MCP Smoke/Smoke Heading" paragraph style; passing it is
//                               your approval to run that script. See scripts/smoke/create-smoke-style.jsx.
// Exit code: 0 when every step passed, 1 when a step failed, 2 when the test could not start.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  closeSmokeDocumentsScript,
  FIND_TEXT,
  makeTestPng,
  parseSmokeOptions,
  renderMarkdownReport,
  REPLACE_TEXT,
  sanitizeForReport,
  SMOKE_MARKER,
  smokePaths,
  smokeToolArguments,
  startStdioClient,
  STYLE_GROUP_PATH,
  timestampForFolder,
  TURKISH_SAMPLE,
  verifyOutputFile,
} from "./smoke-lib.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ENTRY_POINT = path.join(ROOT, "src", "index.js");

if (process.platform !== "win32") {
  console.error("The smoke test drives a real Adobe InDesign through Windows COM, so it runs on Windows only.");
  console.error("Run it on a Windows PC with InDesign open: npm ci && npm run smoke");
  process.exit(2);
}

let options;
try {
  options = parseSmokeOptions(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (options.help) {
  console.log("Usage: npm run smoke -- [--launch] [--style-script <relative .jsx path>]");
  console.log("Open InDesign first. The test works only in a new folder under %TEMP% and closes only its own documents.");
  process.exit(0);
}
if (options.styleScript && !process.env.INDESIGN_TRUSTED_SCRIPT_DIR) {
  console.error("--style-script needs INDESIGN_TRUSTED_SCRIPT_DIR to point to the folder that contains the script.");
  process.exit(2);
}

// The bridge module is Windows-only at run time; import it after the platform check.
const { runBridge } = await import("../src/com-bridge.js");

const packageVersion = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const bridgeTimeoutMs = Number(process.env.INDESIGN_BRIDGE_TIMEOUT_MS) || 300_000;
const callTimeoutMs = bridgeTimeoutMs + 30_000;
const startedAt = new Date();
const startClock = performance.now();

function gitCommit() {
  const head = spawnSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  if (head.status !== 0) return null;
  const dirty = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  return head.stdout.trim() + (dirty.status === 0 && dirty.stdout.trim() ? " (with local changes)" : "");
}

// The temporary folder, with short 8.3 names expanded so it matches the paths InDesign reports.
const requestedFolder = path.join(os.tmpdir(), "indesign-mcp-smoke-" + timestampForFolder(startedAt));
mkdirSync(requestedFolder);
const folder = realpathSync.native(requestedFolder);
const paths = smokePaths(folder);
writeFileSync(paths.image, makeTestPng());

const report = {
  tool: "InDesign MCP smoke test",
  startedAt: startedAt.toISOString(),
  finishedAt: null,
  durationMs: 0,
  result: "fail",
  summary: { pass: 0, fail: 0, skip: 0 },
  environment: {
    packageVersion,
    gitCommit: gitCommit(),
    os: (() => { try { return os.version() + " " + os.release() + " " + os.arch(); } catch { return os.release(); } })(),
    node: process.version,
    indesign: null,
    options: (options.launch ? "--launch" : "InDesign must already be open") + (options.styleScript ? ", --style-script" : ""),
  },
  outputFolder: folder,
  steps: [],
  files: [],
  cleanup: { closed: [], otherDocumentsBefore: null, otherDocumentsAfter: null, error: null },
};

const client = startStdioClient(ENTRY_POINT, {
  cwd: ROOT,
  env: {
    ...process.env,
    // Never touch the panel port that the MCP server of your client may own.
    INDESIGN_PANEL_HTTP_ENABLED: "false",
    INDESIGN_LAUNCH_IF_NEEDED: options.launch ? "true" : "false",
    INDESIGN_BRIDGE_TIMEOUT_MS: String(bridgeTimeoutMs),
  },
});

class StepFailure extends Error {}
let ourName = null;
const untitledNames = [];
let stopRemaining = false;

function record(name, tool, status, durationMs, detail, output) {
  const step = { name, tool, status, durationMs: durationMs === null ? null : Math.round(durationMs), detail };
  if (output !== undefined) step.output = output;
  report.steps.push(step);
  report.summary[status]++;
  console.log("[" + status.toUpperCase() + "] " + name + (durationMs === null ? "" : " (" + Math.round(durationMs) + " ms)") + (detail ? ": " + detail : ""));
  return step;
}

/**
 * Run one tool call as a step; `check` validates the result and returns the
 * detail text. keepOutput=false leaves the tool's answer out of the report
 * (used for indesign_status, whose answer lists your own documents).
 */
async function step(name, [tool, args], check = () => "", { keepOutput = true } = {}) {
  if (stopRemaining) {
    record(name, tool, "skip", null, "Skipped after an earlier failure.");
    return null;
  }
  const started = performance.now();
  let response;
  try {
    response = await client.callTool(tool, args, callTimeoutMs);
  } catch (error) {
    record(name, tool, "fail", performance.now() - started, error.message);
    stopRemaining = true;
    return null;
  }
  const elapsed = performance.now() - started;
  if (!response.ok) {
    record(name, tool, "fail", elapsed, response.error);
    stopRemaining = true;
    return null;
  }
  try {
    const detail = await check(response.value);
    record(name, tool, "pass", elapsed, detail, keepOutput ? response.value : undefined);
    return response.value;
  } catch (error) {
    record(name, tool, "fail", elapsed, error.message, keepOutput ? response.value : undefined);
    stopRemaining = true;
    return null;
  }
}

function expect(condition, message) {
  if (!condition) throw new StepFailure(message);
}

function checkFiles(files) {
  const results = files.map(([file, kind]) => verifyOutputFile(file, kind));
  report.files.push(...results);
  const bad = results.filter(item => !item.ok);
  expect(bad.length === 0, "Output check failed: " + bad.map(item => item.name + " (" + (item.exists ? item.signature : "missing") + ")").join(", "));
  return results.map(item => item.name + " " + item.sizeBytes + " bytes, " + item.signature).join("; ");
}

async function currentStatus() {
  const response = await client.callTool("indesign_status", {}, callTimeoutMs);
  if (!response.ok) throw new StepFailure("indesign_status failed: " + response.error);
  return response.value;
}

function isOurs(document) {
  if (document.path) return document.path.toLowerCase().startsWith(folder.toLowerCase() + "\\");
  return !document.saved && untitledNames.includes(document.name);
}

/** Refuse to continue unless the active document is the smoke test's own document. */
async function guardActiveDocument(name) {
  if (stopRemaining) return;
  const started = performance.now();
  try {
    const status = await currentStatus();
    expect(status.activeDocumentName === ourName,
      "The active InDesign document is not the smoke test's document. The test stopped so that it cannot change your documents; leave InDesign alone while the test runs.");
  } catch (error) {
    record("Check active document before: " + name, "indesign_status", "fail", performance.now() - started, error.message);
    stopRemaining = true;
  }
}

/** Index of the smoke test's own document in indesign_status, for tools that accept document_index. */
async function ourDocumentIndex() {
  const status = await currentStatus();
  const match = status.documents.find(document => document.name === ourName && isOurs(document));
  if (!match) throw new StepFailure("The smoke test's document " + ourName + " is no longer open.");
  return match.index;
}

async function closeOurDocuments() {
  try {
    const result = await runBridge(closeSmokeDocumentsScript(folder, untitledNames), { connectExistingOnly: true, timeoutMs: 120_000 });
    report.cleanup.closed.push(...result.closed);
    return result;
  } catch (error) {
    report.cleanup.error = (report.cleanup.error ? report.cleanup.error + " " : "") + error.message;
    return null;
  }
}

async function runSteps() {
  await client.initialize();
  const { tools } = await client.listTools();
  const names = new Set(tools.map(tool => tool.name));
  const required = ["indesign_status", "indesign_diagnose", "indesign_create_document", "indesign_add_text_frame", "indesign_place_image",
    "indesign_apply_paragraph_style", "indesign_save_active_document", "indesign_export_pdf", "indesign_export_page_images",
    "indesign_create_layout", "indesign_open_document", "indesign_get_document_info", "indesign_find_replace_text"];
  const missingTools = required.filter(name => !names.has(name));
  record("List tools over MCP", "tools/list", missingTools.length ? "fail" : "pass", null,
    missingTools.length ? "Missing: " + missingTools.join(", ") : tools.length + " tools listed.");
  if (missingTools.length) return;

  let args = smokeToolArguments(paths, { styleScript: options.styleScript });
  let launched = false;
  let status = await step("InDesign status (connect only)", args.status, value => {
    report.environment.indesign = { application: value.application, version: value.version };
    report.cleanup.otherDocumentsBefore = value.documents.length;
    return value.application + " " + value.version + "; " + value.documentCount + " document(s) already open (left untouched).";
  }, { keepOutput: false });
  if (!status) {
    if (!options.launch) {
      report.steps.at(-1).detail += " Open InDesign and run the test again, or pass --launch.";
      return;
    }
    // --launch: indesign_create_document below may start InDesign.
    stopRemaining = false;
    report.steps.at(-1).status = "skip";
    report.summary.fail--;
    report.summary.skip++;
    report.steps.at(-1).detail = "InDesign was not running; --launch lets the next steps start it. " + report.steps.at(-1).detail;
    launched = true;
    report.cleanup.otherDocumentsBefore = 0;
  }

  await step("Diagnose", args.diagnose, value => {
    // Only checks that block COM automation stop the test; the others are reported.
    const blocking = ["os", "node", "powershell", "bridge_script", "com_registration", ...(launched ? [] : ["indesign_running"])];
    const failed = value.checks.filter(item => item.status === "fail" && blocking.includes(item.id));
    expect(failed.length === 0, "Failed checks: " + failed.map(item => item.id + " (" + item.detail + ")").join("; "));
    return "Overall " + value.overall + ": " + value.checks.map(item => item.id + "=" + item.status).join(", ");
  });

  const created = await step("Create a document", args.createDocument, value => {
    expect(value.pages === 2, "Expected 2 pages, got " + value.pages);
    return value.name + ", " + value.pages + " pages.";
  });
  if (created) {
    ourName = created.name;
    untitledNames.push(created.name);
  }
  if (launched && created) {
    status = await step("InDesign status after launch", args.status, value => {
      report.environment.indesign = { application: value.application, version: value.version };
      report.cleanup.otherDocumentsBefore = value.documents.filter(document => !isOurs(document)).length;
      return value.application + " " + value.version + ".";
    }, { keepOutput: false });
  }

  await guardActiveDocument("add text frame");
  const frame = await step("Add a text frame with Turkish text", args.addTextFrame, value => {
    expect(Number.isInteger(value.frameId), "No frame id returned.");
    expect(value.textLength === (SMOKE_MARKER + ": " + TURKISH_SAMPLE).length, "Unexpected text length " + value.textLength);
    return "Frame " + value.frameId + ", " + value.textLength + " characters.";
  });
  args = smokeToolArguments(paths, { styleScript: options.styleScript, frameId: frame?.frameId ?? 1 });

  await guardActiveDocument("place image");
  await step("Place the generated PNG", args.placeImage, value => {
    expect(Number.isInteger(value.frameId), "No frame id returned.");
    return "Image frame " + value.frameId + ".";
  });

  if (options.styleScript) {
    await guardActiveDocument("run the trusted style script");
    await step("Create a paragraph style (trusted script)", args.runStyleScript, value => {
      expect(value.executed === true, "The script did not report execution.");
      return "Ran " + value.scriptPath + ".";
    });
  }
  await guardActiveDocument("apply paragraph style");
  await step("Apply a paragraph style", args.applyStyle, value => {
    return "Applied " + value.stylePath + " to " + value.paragraphCount + " paragraph(s)" +
      (options.styleScript ? "." : " (built-in style; pass --style-script to also test a style created in a group).");
  });

  await guardActiveDocument("save");
  await step("Save the document", args.save, value => {
    expect(value.saved === true, "The document is not saved.");
    ourName = value.name;
    // The untitled name is gone now; never match another document by it later.
    untitledNames.length = 0;
    return "Saved; " + checkFiles([[paths.indd, "indd"]]);
  });

  let index = null;
  if (!stopRemaining) {
    try {
      index = await ourDocumentIndex();
    } catch (error) {
      record("Find the smoke document", "indesign_status", "fail", null, error.message);
      stopRemaining = true;
    }
  }
  args = smokeToolArguments(paths, { styleScript: options.styleScript, frameId: frame?.frameId ?? 1, documentIndex: index ?? 0 });

  await step("Export PDF", args.exportPdf, () => checkFiles([[paths.pdf, "pdf"]]));
  await step("Export page images (PNG)", args.exportPageImages, value => {
    expect(value.files.length === 2, "Expected 2 page images, got " + value.files.length);
    expect(value.preferencesRestored === true, "Export preferences were not restored: " + value.warning);
    return checkFiles(paths.pageImages.map(file => [file, "png"]));
  });

  // Close the saved document so that indesign_open_document really reads the file from disk.
  if (!stopRemaining) {
    const started = performance.now();
    const closed = await closeOurDocuments();
    if (closed && closed.closed.includes(ourName)) {
      record("Close the saved document (harness cleanup, not an MCP tool)", null, "pass", performance.now() - started, "Closed " + closed.closed.join(", ") + " without saving.");
    } else {
      record("Close the saved document (harness cleanup, not an MCP tool)", null, "fail", performance.now() - started, report.cleanup.error ?? "The document was not closed.");
      stopRemaining = true;
    }
  }

  await step("Create a layout with PDF", args.createLayout, value => {
    expect(value.saved === true && value.pdfPath, "The layout was not saved with a PDF.");
    return checkFiles([[paths.layoutIndd, "indd"], [paths.layoutPdf, "pdf"]]);
  });

  await step("Open the saved document", args.openDocument, value => {
    expect(value.pages === 2, "Expected 2 pages, got " + value.pages);
    ourName = value.name;
    return value.name + ", " + value.pages + " pages.";
  });
  if (!stopRemaining) {
    try {
      index = await ourDocumentIndex();
    } catch (error) {
      record("Find the reopened document", "indesign_status", "fail", null, error.message);
      stopRemaining = true;
    }
  }
  args = smokeToolArguments(paths, { styleScript: options.styleScript, frameId: frame?.frameId ?? 1, documentIndex: index ?? 0 });

  const expectedText = SMOKE_MARKER + ": " + TURKISH_SAMPLE;
  await step("Read document info", args.documentInfo, value => {
    expect(value.pageCount === 2, "Expected 2 pages, got " + value.pageCount);
    expect(Math.round(value.pageSizePt.width) === 595 && Math.round(value.pageSizePt.height) === 842,
      "Expected a 595 x 842 pt page, got " + value.pageSizePt.width + " x " + value.pageSizePt.height);
    const textFrame = value.textFrames.items.find(item => item.id === frame?.frameId);
    expect(textFrame, "The text frame " + frame?.frameId + " was not listed.");
    expect(textFrame.textPreview === expectedText, "The text did not survive the round trip: " + JSON.stringify(textFrame.textPreview));
    expect(textFrame.pageIndex === 0, "The text frame should be on page index 0.");
    const bounds = textFrame.boundsPt.map(Math.round);
    expect(bounds.join(",") === "72,72,200,523", "Unexpected text frame bounds " + bounds.join(","));
    const image = value.graphics.items.find(item => item.fileName === "smoke-image.png");
    expect(image, "The placed PNG was not listed among the graphics.");
    expect(image.linkStatus === "NORMAL", "The PNG link status is " + image.linkStatus);
    const styleName = options.styleScript ? STYLE_GROUP_PATH : "[Basic Paragraph]";
    expect(value.paragraphStyles.names.includes(styleName), "Paragraph style " + styleName + " was not listed.");
    return "Text, bounds, image link (" + image.linkStatus + "), " + value.paragraphStyles.total + " paragraph styles and " + value.fonts.total + " font(s) read back correctly.";
  });

  await step("Find text (dry run)", args.findDryRun, value => {
    expect(value.matchCount === 1 && value.changedCount === 0, "Expected 1 match and no change, got " + value.matchCount + "/" + value.changedCount);
    return "1 match for \"" + FIND_TEXT + "\", nothing changed.";
  });
  await step("Find and replace text", args.findReplace, value => {
    expect(value.matchCount === 1 && value.changedCount === 1, "Expected 1 change, got " + value.changedCount + " of " + value.matchCount);
    return "Replaced \"" + FIND_TEXT + "\" with \"" + REPLACE_TEXT + "\" once.";
  });
  await step("Read back the replaced text", args.documentInfo, value => {
    const textFrame = value.textFrames.items.find(item => item.id === frame?.frameId);
    const replaced = SMOKE_MARKER + ": " + REPLACE_TEXT + " İĞÜŞÖÇ";
    expect(textFrame && textFrame.textPreview === replaced, "Unexpected text after replacing: " + JSON.stringify(textFrame?.textPreview));
    return "The frame now reads \"" + replaced + "\" (the change is not saved).";
  });
}

let fatal = null;
try {
  await runSteps();
} catch (error) {
  fatal = error;
  record("Smoke test", null, "fail", null, error.message);
} finally {
  // Close only the smoke test's own documents, without saving.
  if (ourName || untitledNames.length) {
    const started = performance.now();
    const result = await closeOurDocuments();
    record("Close the smoke test's documents (harness cleanup, not an MCP tool)", null, result ? "pass" : "fail", performance.now() - started,
      result ? "Closed without saving: " + (result.closed.join(", ") || "none") + "." : report.cleanup.error);
  }
  try {
    const status = await currentStatus();
    report.cleanup.otherDocumentsAfter = status.documents.filter(document => !isOurs(document)).length;
    if (report.cleanup.otherDocumentsBefore !== null && report.cleanup.otherDocumentsAfter !== report.cleanup.otherDocumentsBefore) {
      record("Your other documents are unchanged in number", "indesign_status", "fail", null,
        report.cleanup.otherDocumentsBefore + " before, " + report.cleanup.otherDocumentsAfter + " after.");
    }
  } catch {
    // InDesign may be unreachable; the report then says "unknown".
  }
  await client.stop();
}

report.finishedAt = new Date().toISOString();
report.durationMs = Math.round(performance.now() - startClock);
report.result = report.summary.fail === 0 && !fatal ? "pass" : "fail";
const safeReport = sanitizeForReport(report, os.homedir());
writeFileSync(paths.reportJson, JSON.stringify(safeReport, null, 2) + "\n");
writeFileSync(paths.reportMarkdown, renderMarkdownReport(safeReport));
console.log("");
console.log("Smoke test " + report.result.toUpperCase() + ": " + report.summary.pass + " passed, " + report.summary.fail + " failed, " + report.summary.skip + " skipped.");
console.log("Report: " + paths.reportMarkdown);
console.log("Share smoke-report.md from that folder (it shows your profile folder as %USERPROFILE%).");
process.exitCode = report.result === "pass" ? 0 : 1;
