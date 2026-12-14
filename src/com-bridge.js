// The Windows COM bridge: generates ExtendScript, sends it to InDesign through
// bridge/indesign.ps1, and runs the read-only environment probe
// bridge/diagnose.ps1. Shared by the MCP server (src/index.js) and the
// `npm run doctor` command (src/doctor-cli.js).
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BRIDGE_SCRIPT = path.join(ROOT, "bridge", "indesign.ps1");
export const DIAGNOSE_SCRIPT = path.join(ROOT, "bridge", "diagnose.ps1");
// The payload travels over the PowerShell process's standard input, so it is
// no longer bound by the 32,767-character Windows command-line limit. This cap
// only guards against runaway requests.
const MAX_BRIDGE_PAYLOAD = 4 * 1024 * 1024;
// A COM call that never returns (for example because InDesign shows a modal
// dialog) would otherwise block every later COM tool call, because calls are
// serialized. The default leaves ample room for large layouts and PDF export.
export const DEFAULT_BRIDGE_TIMEOUT_MS = 10 * 60_000;
export const MIN_BRIDGE_TIMEOUT_MS = 1_000;
export const MAX_BRIDGE_TIMEOUT_MS = 60 * 60_000;

/** The PowerShell executable the bridge starts: POWERSHELL_EXE, or Windows PowerShell 5.1. */
export function powershellExecutable(env = process.env) {
  return env.POWERSHELL_EXE || "powershell.exe";
}

export function requireWindows() {
  if (process.platform !== "win32") {
    throw new Error("This server runs on Windows only and works with desktop InDesign for Windows.");
  }
}

/**
 * Interpret INDESIGN_BRIDGE_TIMEOUT_MS. Unset or empty values use the default;
 * invalid values also fall back to the default and are reported as ignored.
 */
export function parseBridgeTimeout(value) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return { timeoutMs: DEFAULT_BRIDGE_TIMEOUT_MS, source: "default", ignoredValue: null };
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_BRIDGE_TIMEOUT_MS || parsed > MAX_BRIDGE_TIMEOUT_MS) {
    return { timeoutMs: DEFAULT_BRIDGE_TIMEOUT_MS, source: "default", ignoredValue: String(value) };
  }
  return { timeoutMs: parsed, source: "environment", ignoredValue: null };
}

/** Read INDESIGN_BRIDGE_TIMEOUT_MS, falling back to the default for unset or invalid values. */
export function bridgeTimeoutMs(value = process.env.INDESIGN_BRIDGE_TIMEOUT_MS) {
  return parseBridgeTimeout(value).timeoutMs;
}

export function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function makeScript(args, body) {
  return [
    "(function(args) {",
    "  function json(value) {",
    "    if (value === null || typeof value === 'undefined') return 'null';",
    "    var type = typeof value;",
    "    if (type === 'string') {",
    "      return '\"' + String(value).replace(/[\\\\\"\\x00-\\x1f]/g, function(ch) {",
    "        var map = {'\\\\':'\\\\\\\\', '\"':'\\\\\"', '\\b':'\\\\b', '\\f':'\\\\f', '\\n':'\\\\n', '\\r':'\\\\r', '\\t':'\\\\t'};",
    "        if (map[ch]) return map[ch];",
    "        var code = ch.charCodeAt(0).toString(16);",
    "        return '\\\\u' + ('0000' + code).slice(-4);",
    "      }) + '\"';",
    "    }",
    "    if (type === 'number') return isFinite(value) ? String(value) : 'null';",
    "    if (type === 'boolean') return value ? 'true' : 'false';",
    "    if (value instanceof Array) {",
    "      var items = [];",
    "      for (var i = 0; i < value.length; i++) items.push(json(value[i]));",
    "      return '[' + items.join(',') + ']';",
    "    }",
    "    if (type === 'object') {",
    "      var pairs = [];",
    "      for (var key in value) {",
    "        if (Object.prototype.hasOwnProperty.call(value, key)) pairs.push(json(key) + ':' + json(value[key]));",
    "      }",
    "      return '{' + pairs.join(',') + '}';",
    "    }",
    "    return 'null';",
    "  }",
    "  var result = (function(args) {",
    body,
    "  })(args);",
    "  return json(result);",
    "})(" + jsLiteral(args) + ");",
  ].join("\n");
}


/**
 * Start PowerShell with the same switches in production and tests, send
 * `input` on standard input and collect the output. Never rejects for a
 * non-zero exit; the caller interprets the result.
 */
function spawnPowerShell(scriptPath, input, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(
      powershellExecutable(),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
      { cwd: ROOT, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdin.on("error", () => {});
    child.stdin.end(input, "ascii");
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => {
      clearTimeout(timer);
      reject(new Error("Could not start PowerShell (" + powershellExecutable() + "): " + error.message));
    });
    child.on("close", code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

function decodedBridgeError(stdout, stderr, code) {
  const errorLine = stdout.trim();
  if (errorLine.startsWith("MCP_ERROR:")) {
    const message = Buffer.from(errorLine.slice("MCP_ERROR:".length), "base64").toString("utf8");
    return new Error(message || "The InDesign operation failed.");
  }
  const detail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join("\n");
  return new Error(detail || ("The PowerShell bridge exited with code " + code + "."));
}

export async function runBridge(script, { connectExistingOnly = false, timeoutMs } = {}) {
  requireWindows();
  const payload = Buffer.from(JSON.stringify({ script, connectExistingOnly }), "utf8").toString("base64");
  if (payload.length > MAX_BRIDGE_PAYLOAD) {
    throw new Error("The request is too large. Shorten the text and try again.");
  }
  const limit = timeoutMs ?? bridgeTimeoutMs();
  const { code, stdout, stderr, timedOut } = await spawnPowerShell(BRIDGE_SCRIPT, payload + "\n", limit);
  if (timedOut) {
    throw new Error(
      "The InDesign bridge did not finish within " + limit + " ms and was stopped. " +
      "InDesign may still be busy (for example, showing a dialog) and the operation may still complete; " +
      "check InDesign before retrying. Adjust INDESIGN_BRIDGE_TIMEOUT_MS if large jobs need more time.",
    );
  }
  if (code !== 0) throw decodedBridgeError(stdout, stderr, code);
  try {
    const raw = Buffer.from(stdout.trim(), "base64").toString("utf8");
    return JSON.parse(raw);
  } catch {
    throw new Error("Could not read the InDesign response. Check the InDesign version and the COM connection.");
  }
}

function cancelledError() {
  return new Error("The request was cancelled before InDesign started processing it; nothing was sent to InDesign.");
}

let bridgeQueue = Promise.resolve();
let callsInFlight = 0;

/** Number of COM calls that are queued or running in this process. */
export function comCallsInFlight() {
  return callsInFlight;
}

/** Run a script through the bridge, one call at a time. */
export function callInDesign(script, { connectExistingOnly = false, signal, timeoutMs } = {}) {
  callsInFlight++;
  const start = () => {
    // A request cancelled by the MCP client while it waited for an earlier
    // COM call must not run later.
    if (signal?.aborted) throw cancelledError();
    return runBridge(script, { connectExistingOnly, timeoutMs });
  };
  const execution = bridgeQueue.then(start, start);
  bridgeQueue = execution.then(() => undefined, () => undefined);
  execution.then(() => { callsInFlight--; }, () => { callsInFlight--; });
  return execution;
}

/**
 * Run bridge/diagnose.ps1, a fixed read-only probe that takes no input. It
 * reports the PowerShell version, the registered InDesign COM ProgIDs and how
 * many InDesign processes run; it never connects to COM or starts InDesign.
 */
export async function runDiagnoseProbe({ timeoutMs = 20_000 } = {}) {
  requireWindows();
  const { code, stdout, stderr, timedOut } = await spawnPowerShell(DIAGNOSE_SCRIPT, "", timeoutMs);
  if (timedOut) throw new Error("The PowerShell probe did not finish within " + timeoutMs + " ms.");
  const line = stdout.trim().split(/\r?\n/).find(entry => entry.startsWith("MCP_DIAGNOSE:"));
  if (code !== 0 || !line) throw decodedBridgeError(stdout, stderr, code);
  return JSON.parse(Buffer.from(line.slice("MCP_DIAGNOSE:".length), "base64").toString("utf8"));
}

export function documentStatusScript() {
  return makeScript({}, [
    "var docs = [];",
    "var activeName = null;",
    "if (app.documents.length > 0) { try { activeName = String(app.activeDocument.name); } catch (e0) {} }",
    "for (var i = 0; i < app.documents.length; i++) {",
    "  var doc = app.documents.item(i);",
    "  var savedPath = null;",
    "  try { if (doc.saved) savedPath = String(doc.fullName.fsName); } catch (e) {}",
    "  docs.push({index:i, name:String(doc.name), saved:Boolean(doc.saved), path:savedPath, pages:doc.pages.length});",
    "}",
    "return {application:String(app.name), version:String(app.version), documentCount:app.documents.length, activeDocumentName:activeName, documents:docs};",
  ].join("\n"));
}

export function activeDocumentStatusScript() {
  return makeScript({}, [
    "var activeDocument = null;",
    "if (app.documents.length > 0) {",
    "  var doc = app.activeDocument;",
    "  activeDocument = {name:String(doc.name), saved:Boolean(doc.saved), pages:doc.pages.length};",
    "}",
    "return {application:String(app.name), version:String(app.version), documentCount:app.documents.length, activeDocument:activeDocument};",
  ].join("\n"));
}

// Shared ExtendScript prologue: resolve the active document, or the document
// at args.documentIndex (an index from indesign_status) when it is not null.
export const resolveDocumentScript = [
  "if (app.documents.length === 0) throw new Error('There is no open document. Open or create a document first.');",
  "var doc;",
  "if (args.documentIndex === null) {",
  "  doc = app.activeDocument;",
  "} else {",
  "  if (args.documentIndex >= app.documents.length) throw new Error('There is no document with index ' + args.documentIndex + '; ' + app.documents.length + ' document(s) are open. Check indesign_status.');",
  "  doc = app.documents.item(args.documentIndex);",
  "}",
  "if (!doc || !doc.isValid) throw new Error('Document not found.');",
].join("\n");
