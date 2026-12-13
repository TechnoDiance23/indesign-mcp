#!/usr/bin/env node
// Test double for bridge/indesign.ps1. It decodes the payload exactly like the
// real bridge (stdin, or the legacy -PayloadBase64 argument) and runs the
// generated ExtendScript against a permissive mock of the InDesign DOM. It
// proves the generated scripts are valid ES3-style JavaScript that run end to
// end; it does not prove InDesign accepts them.
const vm = require('node:vm');
const fs = require('node:fs');
const i = process.argv.indexOf('-PayloadBase64');
const raw = i >= 0 ? process.argv[i + 1] : fs.readFileSync(0, 'ascii').trim();
const payload = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
fs.appendFileSync(process.env.FAKE_LOG || require('node:os').devNull,
  JSON.stringify({ pid: process.pid, len: raw.length, argv: process.argv.length, tail: payload.script.slice(-200) }) + '\n');
// FAKE_HANG_FILE simulates a COM call that never returns (for example InDesign
// waiting on a modal dialog): the first invocation that finds the marker file
// deletes it and then never exits on its own.
if (process.env.FAKE_HANG_FILE && fs.existsSync(process.env.FAKE_HANG_FILE)) {
  fs.rmSync(process.env.FAKE_HANG_FILE);
  setInterval(() => {}, 60_000);
  return;
}
const counts = {};
function mock(name) {
  const fn = function () {};
  return new Proxy(fn, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return (hint) => hint === 'number' ? 1 : name;
      if (k === 'length') return counts[name] ?? 1;
      if (k === 'exists') return false;
      if (k === 'isValid') return true;
      if (k === 'saved') return true;
      if (k === 'bounds') return [0, 0, 842, 595];
      if (k === 'toString') return () => name;
      return mock(name + '.' + String(k));
    },
    apply() {
      const m = /^(.*)\.add$/.exec(name); if (m) counts[m[1]] = (counts[m[1]] ?? 1) + 1;
      const r = /^(.*)\.item\(\)\.remove$/.exec(name); if (r) counts[r[1]] = (counts[r[1]] ?? 1) - 1;
      return mock(name + '()'); },
    construct() { return mock('new ' + name); },
    set() { return true; },
  });
}
const ctx = { app: mock('app'), File: function (p) { return mock('File(' + p + ')'); }, $: mock('$'),
  MeasurementUnits: mock('MU'), RulerOrigin: mock('RO'), ColorModel: mock('CM'), ColorSpace: mock('CS'),
  Justification: mock('J'), FitOptions: mock('FO'), SaveOptions: mock('SO'), ExportFormat: mock('EF') };
try {
  // ExtendScript is ES3: reject obviously newer syntax first.
  if (/=>|\blet\s|\bconst\s|`/.test(payload.script)) throw new Error('non-ES3 syntax in generated script');
  const out = String(vm.runInNewContext(payload.script, ctx, { timeout: 2000 }));
  process.stdout.write(Buffer.from(out).toString('base64') + '\n');
  process.exit(0);
} catch (e) {
  process.stdout.write('MCP_ERROR:' + Buffer.from(String(e.message)).toString('base64') + '\n');
  process.exit(1);
}
