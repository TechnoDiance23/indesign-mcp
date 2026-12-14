#!/usr/bin/env node
// `npm run doctor` (or `indesign-mcp-doctor`): runs the same read-only checks
// as the indesign_diagnose MCP tool from a terminal. It never starts InDesign.
//
// Options:
//   --json             print the report as JSON instead of text
//   --timeout <ms>     wait at most this long for InDesign's status reply (default 20000)
// Exit code: 0 when no check failed, 1 when at least one failed, 2 for bad options.
import { createDefaultDiagnosticDeps, DEFAULT_STATUS_TIMEOUT_MS, formatDiagnostics, runDiagnostics } from "./diagnose.js";

function parseOptions(argv) {
  const options = { json: false, statusTimeoutMs: DEFAULT_STATUS_TIMEOUT_MS };
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (value === "--json") {
      options.json = true;
    } else if (value === "--timeout") {
      const parsed = Number(argv[++index]);
      if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 300_000) {
        throw new Error("--timeout needs a whole number of milliseconds between 1000 and 300000.");
      }
      options.statusTimeoutMs = parsed;
    } else if (value === "--help" || value === "-h") {
      options.help = true;
    } else {
      throw new Error("Unknown option " + value + ". Use --json, --timeout <ms> or --help.");
    }
  }
  return options;
}

let options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (options.help) {
  console.log("Usage: npm run doctor -- [--json] [--timeout <ms>]\nRead-only environment check for InDesign MCP. It never starts InDesign.");
  process.exit(0);
}

const result = await runDiagnostics(createDefaultDiagnosticDeps(), { context: "cli", statusTimeoutMs: options.statusTimeoutMs });
console.log(options.json ? JSON.stringify(result, null, 2) : formatDiagnostics(result));
process.exitCode = result.overall === "fail" ? 1 : 0;
