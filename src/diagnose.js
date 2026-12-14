// Read-only environment checks behind the indesign_diagnose MCP tool and the
// `npm run doctor` command. Nothing here launches InDesign, writes files or
// changes settings: the PowerShell side is the fixed probe bridge/diagnose.ps1
// and the only COM call is a connect-existing-only status script.
//
// Every dependency that touches the machine is injected, so the checks can be
// unit tested on any platform; createDefaultDiagnosticDeps() wires the real
// implementations.
import { access, readdir, stat } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  BRIDGE_SCRIPT,
  callInDesign,
  comCallsInFlight,
  DEFAULT_BRIDGE_TIMEOUT_MS,
  DIAGNOSE_SCRIPT,
  documentStatusScript,
  MAX_BRIDGE_TIMEOUT_MS,
  MIN_BRIDGE_TIMEOUT_MS,
  parseBridgeTimeout,
  powershellExecutable,
  runDiagnoseProbe,
} from "./com-bridge.js";
import { PANEL_HTTP_HOST, PANEL_HTTP_PORT } from "./panel-http.js";
import { VERSION } from "./version.js";

export const MIN_NODE_MAJOR = 22;
// InDesign 2023 (18.5) is the oldest version the UXP panel supports; SVG
// placement needs InDesign 2020 (15.0).
export const MIN_INDESIGN_VERSION = [18, 5];
export const DEFAULT_STATUS_TIMEOUT_MS = 20_000;

const STATUSES = ["pass", "warn", "fail", "skip"];

function check(id, title, status, detail, fix = null) {
  if (!STATUSES.includes(status)) throw new Error("Unknown check status " + status);
  return { id, title, status, detail, fix: status === "pass" || status === "skip" ? fix : fix ?? "See the detail." };
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Parse "20.0.1.50" into [20, 0]; null when the text is not a version. */
export function parseInDesignVersion(text) {
  const match = /^(\d+)\.(\d+)/u.exec(String(text ?? "").trim());
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** Marketing year for an InDesign major version (20 -> 2025), or null. */
export function inDesignReleaseYear(major) {
  return major >= 15 ? major + 2005 : null;
}

async function defaultInspectTrustedDir(directory) {
  const info = await stat(directory);
  if (!info.isDirectory()) throw new Error("not a folder");
  const entries = await readdir(directory, { withFileTypes: true });
  return { jsxCount: entries.filter(entry => entry.isFile() && /\.jsx$/iu.test(entry.name)).length };
}

function defaultProbePort(host, port, timeoutMs = 1500) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = listening => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Real implementations. `panelState` is supplied by the MCP server, which
 * knows whether its own panel API listens and a panel poller is connected; the
 * doctor command leaves it out and probes the loopback port instead.
 */
export function createDefaultDiagnosticDeps({ panelState } = {}) {
  return {
    platform: process.platform,
    nodeVersion: process.versions.node,
    osDescription: () => {
      try {
        return os.version() + " (" + os.release() + ", " + os.arch() + ")";
      } catch {
        return os.release();
      }
    },
    env: process.env,
    powershell: powershellExecutable(),
    bridgeScripts: [BRIDGE_SCRIPT, DIAGNOSE_SCRIPT],
    fileExists: async file => {
      try {
        await access(file);
        return true;
      } catch {
        return false;
      }
    },
    probeEnvironment: () => runDiagnoseProbe(),
    comBusy: () => comCallsInFlight() > 0,
    queryStatus: ({ timeoutMs }) => callInDesign(documentStatusScript(), { connectExistingOnly: true, timeoutMs }),
    inspectTrustedDir: defaultInspectTrustedDir,
    panelState: panelState ?? null,
    probePort: defaultProbePort,
  };
}

function nodeCheck(nodeVersion) {
  const major = Number(String(nodeVersion).split(".")[0]);
  if (major >= MIN_NODE_MAJOR) return check("node", "Node.js version", "pass", "Node.js " + nodeVersion + ".");
  return check("node", "Node.js version", "fail", "Node.js " + nodeVersion + " is older than the required " + MIN_NODE_MAJOR + ".",
    "Install Node.js " + MIN_NODE_MAJOR + " LTS or newer from https://nodejs.org and restart your MCP client.");
}

function bridgeTimeoutCheck(env) {
  const parsed = parseBridgeTimeout(env.INDESIGN_BRIDGE_TIMEOUT_MS);
  const title = "COM bridge timeout (INDESIGN_BRIDGE_TIMEOUT_MS)";
  if (parsed.ignoredValue !== null) {
    return check("bridge_timeout", title, "warn",
      "The value \"" + parsed.ignoredValue + "\" is not a whole number of milliseconds between " + MIN_BRIDGE_TIMEOUT_MS + " and " +
      MAX_BRIDGE_TIMEOUT_MS + " and is ignored; the default of " + DEFAULT_BRIDGE_TIMEOUT_MS + " ms (10 minutes) applies.",
      "Set INDESIGN_BRIDGE_TIMEOUT_MS to a whole number of milliseconds, for example 600000, or remove it.");
  }
  return check("bridge_timeout", title, "pass", parsed.source === "default"
    ? "Not set; COM calls are stopped after the default " + DEFAULT_BRIDGE_TIMEOUT_MS + " ms (10 minutes)."
    : "COM calls are stopped after " + parsed.timeoutMs + " ms.");
}

function launchCheck(env) {
  const launch = env.INDESIGN_LAUNCH_IF_NEEDED === "true";
  const progId = env.INDESIGN_PROGID ? " INDESIGN_PROGID is set to " + env.INDESIGN_PROGID + "." : "";
  return check("launch_setting", "Start InDesign when needed (INDESIGN_LAUNCH_IF_NEEDED)", "pass",
    (launch
      ? "Enabled: create and open tools may start InDesign when it is not running. Read-only tools never start it."
      : "Disabled: tools only connect to an InDesign instance that is already running.") + progId);
}

async function trustedDirCheck(env, inspect) {
  const title = "Trusted script folder (INDESIGN_TRUSTED_SCRIPT_DIR)";
  const value = env.INDESIGN_TRUSTED_SCRIPT_DIR;
  if (!value || !value.trim()) {
    return check("trusted_script_dir", title, "pass", "Not configured; indesign_run_trusted_script stays disabled. This is optional.");
  }
  const directory = value.trim();
  if (!path.win32.isAbsolute(directory)) {
    return check("trusted_script_dir", title, "fail", "The configured value is not an absolute Windows path.",
      "Set INDESIGN_TRUSTED_SCRIPT_DIR to an absolute folder such as C:\\InDesignScripts, or remove it.");
  }
  try {
    const { jsxCount } = await inspect(directory);
    if (jsxCount === 0) {
      return check("trusted_script_dir", title, "warn", "The folder exists but contains no .jsx files at its top level.",
        "Copy the .jsx scripts you approve into the folder (subfolders are also searched by the panel).");
    }
    return check("trusted_script_dir", title, "pass", "The folder exists and contains " + jsxCount + " .jsx file(s) at its top level.");
  } catch (error) {
    return check("trusted_script_dir", title, "fail", "The configured folder cannot be used: " + errorText(error) + ".",
      "Create the folder or correct INDESIGN_TRUSTED_SCRIPT_DIR, then restart the MCP client.");
  }
}

async function panelCheck(context, env, deps) {
  const title = "UXP panel API (INDESIGN_PANEL_HTTP_ENABLED)";
  const address = PANEL_HTTP_HOST + ":" + PANEL_HTTP_PORT;
  if (context === "mcp" && deps.panelState) {
    const state = await deps.panelState();
    if (!state.apiEnabled) return check("panel_api", title, "pass", "Disabled; the indesign_uxp_* tools are off. This is optional.");
    if (!state.apiListening) {
      return check("panel_api", title, "fail", "Enabled, but the panel API is not listening on " + address + ".",
        "Another program probably uses port " + PANEL_HTTP_PORT + " (for example a second copy of this server). Close it and restart the MCP client.");
    }
    if (!state.pollerConnected) {
      return check("panel_api", title, "warn", "Enabled and listening on " + address + ", but no InDesign UXP panel is connected.",
        "Load the InDesign MCP panel in InDesign (see docs/uxp-bridge.md) and keep it open.");
    }
    return check("panel_api", title, "pass", "Enabled, listening on " + address + ", and the InDesign panel is connected.");
  }
  // The doctor command runs in its own process: it can only see its own
  // environment and whether something listens on the panel port.
  const enabled = env.INDESIGN_PANEL_HTTP_ENABLED === "true";
  const listening = await deps.probePort(PANEL_HTTP_HOST, PANEL_HTTP_PORT);
  const note = " This command reads its own shell environment, which can differ from your MCP client's settings; run the indesign_diagnose tool from the client to see whether a panel is connected.";
  if (listening) {
    return check("panel_api", title, "pass", "A process is listening on " + address + ", probably the MCP server started by your client." + note);
  }
  if (enabled) {
    return check("panel_api", title, "warn", "INDESIGN_PANEL_HTTP_ENABLED=true here, but nothing listens on " + address + "." + note,
      "Start your MCP client (it starts the server and the panel API), or remove the setting if you do not use the panel.");
  }
  return check("panel_api", title, "pass", "Disabled in this shell and nothing listens on " + address + "; the panel is optional." + note);
}

function overallStatus(checks) {
  if (checks.some(item => item.status === "fail")) return "fail";
  if (checks.some(item => item.status === "warn")) return "warn";
  return "pass";
}

/**
 * Run every check. `context` is "mcp" for the indesign_diagnose tool and
 * "cli" for `npm run doctor`.
 */
export async function runDiagnostics(deps, { context = "mcp", statusTimeoutMs = DEFAULT_STATUS_TIMEOUT_MS } = {}) {
  const checks = [];
  const env = deps.env ?? {};
  const windows = deps.platform === "win32";
  checks.push(windows
    ? check("os", "Operating system", "pass", "Windows " + deps.osDescription() + ".")
    : check("os", "Operating system", "fail", "This is " + deps.platform + ", not Windows. The server drives desktop InDesign through Windows COM.",
      "Run the server and this check on Windows 10 or 11 with Adobe InDesign installed."));
  checks.push(nodeCheck(deps.nodeVersion));

  if (!windows) {
    for (const [id, title] of [
      ["powershell", "PowerShell"], ["bridge_script", "Bridge scripts"], ["com_registration", "InDesign COM registration"],
      ["indesign_running", "InDesign running and reachable"], ["indesign_version", "InDesign version"],
      ["trusted_script_dir", "Trusted script folder (INDESIGN_TRUSTED_SCRIPT_DIR)"], ["panel_api", "UXP panel API (INDESIGN_PANEL_HTTP_ENABLED)"],
      ["bridge_timeout", "COM bridge timeout (INDESIGN_BRIDGE_TIMEOUT_MS)"], ["launch_setting", "Start InDesign when needed (INDESIGN_LAUNCH_IF_NEEDED)"],
    ]) checks.push(check(id, title, "skip", "Skipped: Windows only."));
    return report(context, checks, null);
  }

  let probe = null;
  try {
    probe = await deps.probeEnvironment();
    const bitness = probe.is64BitProcess === false && probe.is64BitOperatingSystem === true;
    checks.push(check("powershell", "PowerShell", bitness ? "warn" : "pass",
      deps.powershell + ": PowerShell " + probe.psVersion + " (" + (probe.psEdition || "unknown edition") + ", " +
      (probe.is64BitProcess ? "64-bit" : "32-bit") + ")." + (bitness ? " A 32-bit PowerShell may not see 64-bit InDesign's COM registration." : ""),
      bitness ? "Use 64-bit Windows PowerShell (C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe), or unset POWERSHELL_EXE." : null));
  } catch (error) {
    checks.push(check("powershell", "PowerShell", "fail", "Could not run " + deps.powershell + ": " + errorText(error),
      "Windows PowerShell 5.1 ships with Windows 10 and 11. Make sure powershell.exe is on PATH, that policy allows it to run, or set POWERSHELL_EXE to its full path."));
  }

  const missingScripts = [];
  for (const script of deps.bridgeScripts) if (!(await deps.fileExists(script))) missingScripts.push(path.basename(script));
  checks.push(missingScripts.length === 0
    ? check("bridge_script", "Bridge scripts", "pass", "bridge/indesign.ps1 and bridge/diagnose.ps1 are present.")
    : check("bridge_script", "Bridge scripts", "fail", "Missing: " + missingScripts.join(", ") + ".",
      "Reinstall the server (npm ci, or reinstall the MCPB bundle); an antivirus may also have quarantined the file."));

  if (!probe) {
    checks.push(check("com_registration", "InDesign COM registration", "skip", "Skipped because PowerShell could not run."));
  } else if (probe.registryAvailable === false) {
    checks.push(check("com_registration", "InDesign COM registration", "fail", "The Windows registry could not be read from PowerShell.",
      "Run the check as your normal Windows user in Windows PowerShell 5.1."));
  } else {
    // Windows PowerShell 5.1 can serialise a one-element array as a plain string.
    const progIds = Array.isArray(probe.progIds) ? probe.progIds : (typeof probe.progIds === "string" ? [probe.progIds] : []);
    if (progIds.length === 0) {
      checks.push(check("com_registration", "InDesign COM registration", "fail", "No InDesign.Application COM ProgID is registered.",
        "Install Adobe InDesign for Windows through Creative Cloud, start it once, and run this check again. If it is installed, repair it from the Creative Cloud app."));
    } else if (env.INDESIGN_PROGID && !progIds.includes(env.INDESIGN_PROGID)) {
      checks.push(check("com_registration", "InDesign COM registration", "warn",
        "INDESIGN_PROGID=" + env.INDESIGN_PROGID + " is not registered. Registered: " + progIds.join(", ") + ".",
        "Remove INDESIGN_PROGID to pick the newest version automatically, or set it to one of the registered ProgIDs."));
    } else {
      checks.push(check("com_registration", "InDesign COM registration", "pass", "Registered: " + progIds.join(", ") + "."));
    }
  }

  let status = null;
  const runningTitle = "InDesign running and reachable";
  if (probe && probe.indesignProcessCount === 0) {
    checks.push(check("indesign_running", runningTitle, "warn", "InDesign is not running. This check never starts it.",
      "Open InDesign, wait until it has finished starting, close any dialog, and run the check again."));
  } else if (deps.comBusy()) {
    checks.push(check("indesign_running", runningTitle, "warn", "Skipped the COM call because another InDesign call from this server is still running.",
      "Wait for the running call to finish and run the check again."));
  } else {
    try {
      status = await deps.queryStatus({ timeoutMs: statusTimeoutMs });
      checks.push(check("indesign_running", runningTitle, "pass",
        "Connected through COM to the running InDesign; " + status.documentCount + " document(s) open."));
    } catch (error) {
      const message = errorText(error);
      const notRunning = /No running InDesign COM session/u.test(message);
      checks.push(check("indesign_running", runningTitle, notRunning && !probe ? "warn" : "fail",
        "The connect-only status call failed: " + message,
        notRunning
          ? "Open InDesign and make sure it and your MCP client run as the same Windows user, with neither started with \"Run as administrator\"."
          : "Close any open dialog in InDesign, make sure InDesign and the MCP client run as the same Windows user without \"Run as administrator\", and run the check again."));
    }
  }

  const versionTitle = "InDesign version";
  if (!status) {
    checks.push(check("indesign_version", versionTitle, "skip", "Skipped because InDesign could not be reached."));
  } else {
    const parsed = parseInDesignVersion(status.version);
    const label = String(status.application || "InDesign") + " " + String(status.version);
    if (!parsed) {
      checks.push(check("indesign_version", versionTitle, "warn", "Unrecognised version text: " + label + ".", "Report this output in an issue."));
    } else if (parsed[0] < MIN_INDESIGN_VERSION[0] || (parsed[0] === MIN_INDESIGN_VERSION[0] && parsed[1] < MIN_INDESIGN_VERSION[1])) {
      checks.push(check("indesign_version", versionTitle, "warn",
        label + " is older than 18.5 (InDesign 2023). COM tools may work, but the UXP panel needs 18.5 and SVG placement needs 15.0.",
        "Update InDesign through the Creative Cloud app."));
    } else {
      checks.push(check("indesign_version", versionTitle, "pass", label + " (InDesign " + inDesignReleaseYear(parsed[0]) + ")."));
    }
  }

  checks.push(await trustedDirCheck(env, deps.inspectTrustedDir));
  checks.push(await panelCheck(context, env, deps));
  checks.push(bridgeTimeoutCheck(env));
  checks.push(launchCheck(env));
  return report(context, checks, status);
}

function report(context, checks, status) {
  const summary = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const item of checks) summary[item.status]++;
  return {
    serverVersion: VERSION,
    context: context === "cli" ? "doctor command" : "MCP server",
    overall: overallStatus(checks),
    summary,
    indesign: status ? { application: String(status.application), version: String(status.version), documentCount: status.documentCount } : null,
    checks,
  };
}

/** Plain-text rendering used by `npm run doctor`. */
export function formatDiagnostics(result) {
  const marks = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };
  const lines = ["InDesign MCP " + result.serverVersion + " - environment check (" + result.context + ")", ""];
  for (const item of result.checks) {
    lines.push("[" + marks[item.status] + "] " + item.title);
    lines.push("       " + item.detail);
    if (item.fix && (item.status === "warn" || item.status === "fail")) lines.push("       Fix: " + item.fix);
  }
  lines.push("");
  lines.push("Overall: " + result.overall.toUpperCase() + " (" + result.summary.pass + " pass, " + result.summary.warn + " warn, " +
    result.summary.fail + " fail, " + result.summary.skip + " skipped)");
  return lines.join("\n");
}
