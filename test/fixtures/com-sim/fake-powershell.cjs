#!/usr/bin/env node
// Test double for bridge/indesign.ps1. It decodes the payload exactly like the
// real bridge (stdin, or the legacy -PayloadBase64 argument) and runs the
// generated ExtendScript against a permissive mock of the InDesign DOM. It
// proves the generated scripts are valid ES3-style JavaScript that run end to
// end; it does not prove InDesign accepts them.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { lintExtendScript } = require('../../helpers/extendscript-lint.cjs');
// bridge/diagnose.ps1 is a fixed read-only probe that takes no payload.
// FAKE_DIAGNOSE=error makes it fail; FAKE_DIAGNOSE_JSON replaces its report.
if (process.argv.some(arg => path.basename(arg) === 'diagnose.ps1')) {
  if (process.env.FAKE_DIAGNOSE === 'error') {
    process.stdout.write('MCP_ERROR:' + Buffer.from('simulated probe failure').toString('base64') + '\n');
    process.exit(1);
  }
  const report = process.env.FAKE_DIAGNOSE_JSON || JSON.stringify({
    psVersion: '5.1.22621.4391', psEdition: 'Desktop', is64BitProcess: true, is64BitOperatingSystem: true,
    registryAvailable: true, progIds: ['InDesign.Application', 'InDesign.Application.2025'], indesignProcessCount: 1,
  });
  process.stdout.write('MCP_DIAGNOSE:' + Buffer.from(report).toString('base64') + '\n');
  process.exit(0);
}
const i = process.argv.indexOf('-PayloadBase64');
const raw = i >= 0 ? process.argv[i + 1] : fs.readFileSync(0, 'ascii').trim();
const payload = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
fs.appendFileSync(process.env.FAKE_LOG || require('node:os').devNull,
  JSON.stringify({ pid: process.pid, len: raw.length, argv: process.argv.length, tail: payload.script.slice(-200) }) + '\n');
// FAKE_LAST_SCRIPT, when set, receives the full generated script of the latest call.
if (process.env.FAKE_LAST_SCRIPT) fs.writeFileSync(process.env.FAKE_LAST_SCRIPT, payload.script);
// FAKE_SCRIPT_DIR, when set, collects every generated script with its connectExistingOnly flag.
if (process.env.FAKE_SCRIPT_DIR) {
  const name = Date.now() + '-' + process.pid + '.json';
  fs.writeFileSync(path.join(process.env.FAKE_SCRIPT_DIR, name), JSON.stringify(payload));
}
// FAKE_HANG_FILE simulates a COM call that never returns (for example InDesign
// waiting on a modal dialog): the first invocation that finds the marker file
// deletes it and then never exits on its own.
if (process.env.FAKE_HANG_FILE && fs.existsSync(process.env.FAKE_HANG_FILE)) {
  fs.rmSync(process.env.FAKE_HANG_FILE);
  setInterval(() => {}, 60_000);
  return;
}
const counts = {};
// FAKE_MISSING is a comma-separated list of itemByName/itemByID arguments the
// mock treats as absent (isValid === false), so "not found" paths in the
// generated scripts can be exercised. A File path containing "__exists__", or
// a .jsx File, reports exists === true. FAKE_ACTIVE_PAGES sets app.activeDocument.pages.length.
const missing = (process.env.FAKE_MISSING || '').split(',').filter(Boolean);
if (process.env.FAKE_ACTIVE_PAGES) counts['app.activeDocument.pages'] = Number(process.env.FAKE_ACTIVE_PAGES);
function mock(name) {
  const fn = function () {};
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return (hint) => hint === 'number' ? 1 : name;
      if (k === 'length') return counts[name] ?? 1;
      // Trusted .jsx files exist on disk in the tests, so report them as existing too.
      if (k === 'exists') return name.includes('__exists__') || /^File\(.*\.jsx\)$/.test(name);
      if (k === 'isValid') return !missing.some(token => name.includes('(' + token + ')'));
      if (k === 'saved') return true;
      if (k === 'bounds') return [0, 0, 842, 595];
      if (name === 'app' && k === 'version') return process.env.FAKE_APP_VERSION || '20.0.1.50';
      if (name === 'app' && k === 'name') return 'Adobe InDesign 2025';
      if (k === 'toString') return () => name;
      return mock(name + '.' + String(k));
    },
    apply(t, self, args) {
      // Lookups keep their argument in the mock's name so FAKE_MISSING can match it.
      if (/\.(itemByName|itemByID)$/.test(name)) return mock(name + '(' + args.map(String).join(',') + ')');
      const m = /^(.*)\.add$/.exec(name); if (m) counts[m[1]] = (counts[m[1]] ?? 1) + 1;
      const r = /^(.*)\.item\(\)\.remove$/.exec(name); if (r) counts[r[1]] = (counts[r[1]] ?? 1) - 1;
      return mock(name + '()'); },
    construct() { return mock('new ' + name); },
    set() { return true; },
  });
}
const ctx = { app: mock('app'), File: function (p) { return mock('File(' + p + ')'); }, $: mock('$'),
  MeasurementUnits: mock('MU'), RulerOrigin: mock('RO'), ColorModel: mock('CM'), ColorSpace: mock('CS'),
  Justification: mock('J'), FitOptions: mock('FO'), SaveOptions: mock('SO'), ExportFormat: mock('EF'),
  PNGExportRangeEnum: mock('PER'), ExportRangeOrAllPages: mock('ERO'), JPEGOptionsQuality: mock('JQ'),
  NothingEnum: mock('NE'), LinkStatus: mock('LS'), FontStatus: mock('FS') };
try {
  // ExtendScript is ES3: reject newer syntax and ES5+ library calls first.
  const problems = lintExtendScript(payload.script);
  if (problems.length > 0) throw new Error('non-ES3 generated script: ' + problems.join('; '));
  const out = String(vm.runInNewContext(payload.script, ctx, { timeout: 2000 }));
  process.stdout.write(Buffer.from(out).toString('base64') + '\n');
  process.exit(0);
} catch (e) {
  process.stdout.write('MCP_ERROR:' + Buffer.from(String(e.message)).toString('base64') + '\n');
  process.exit(1);
}
