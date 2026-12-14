// Simulation of the complete UXP path without InDesign:
//
//   uxp-bridge queue -> panel HTTP API -> uxp-panel/web/panel.js (WebView)
//   -> postMessage bridge -> uxp-panel/shell.js (UXP host) -> mock InDesign DOM
//
// panel.js and shell.js are loaded unmodified into separate VM contexts with a
// small fake DOM. The WebView <-> UXP message bridge and the InDesign DOM are
// test doubles, so this proves the panel code parses, pairs, polls, relays and
// validates commands; it does NOT prove behaviour inside a real InDesign host.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { after, before, test } from "node:test";
import { createPanelHttpServer } from "../src/panel-http.js";
import { createUxpBridgeQueue } from "../src/uxp-bridge.js";

const panelSource = readFileSync(new URL("../uxp-panel/web/panel.js", import.meta.url), "utf8");
const shellSource = readFileSync(new URL("../uxp-panel/shell.js", import.meta.url), "utf8");
const fixtureDirectory = fileURLToPath(new URL("./fixtures/trusted-jsx/", import.meta.url));
const SHELL_ORIGIN = "http://127.0.0.1:4318"; // the WebView origin shell.js expects
const PLUGIN_ORIGIN = "org.overline.indesign-mcp.panel"; // the host origin panel.js expects

// ---------------------------------------------------------------- mock InDesign DOM
function collection(items, factory) {
  return {
    get length() { return items.length; },
    item(index) { return items[index]; },
    itemByID(id) { return items.find(entry => entry.id === id) ?? { isValid: false }; },
    add() {
      const created = factory();
      items.push(created);
      return created;
    },
  };
}

function createMockInDesign() {
  let nextId = 500;
  const style = (id, name) => ({ id, name, isValid: true });
  const bodyStyle = style(301, "Body");
  const headingStyle = style(302, "Heading");
  const textFrame = (page, id, contents, locked = false) => {
    const frame = {
      id, name: `Frame ${id}`, locked, overflows: false, isValid: true, contents, geometricBounds: null,
      appliedStyles: [],
      get characters() { return { length: String(frame.contents).length }; },
      get paragraphs() {
        const paragraphs = String(frame.contents).split("\r").map((text, index) => ({
          text,
          applyParagraphStyle(appliedStyle, clearingOverrides) {
            frame.appliedStyles.push({ index, style: appliedStyle.name, clearingOverrides });
          },
        }));
        return collection(paragraphs);
      },
    };
    page.frames.push(frame);
    return frame;
  };
  const page = { id: 201, name: "1", isValid: true, frames: [] };
  page.textFrames = collection(page.frames, () => textFrame(page, nextId++, ""));
  textFrame(page, 101, "Hello\rWorld");
  textFrame(page, 102, "Locked text", true);
  const doc = {
    id: 7, name: "Brochure.indd", saved: true, modified: false, isValid: true,
    pages: collection([page]),
    get textFrames() { return collection(page.frames); },
    links: collection([{ id: 1, name: "photo.jpg", status: 1819109747 }]),
    paragraphStyles: collection([bodyStyle]),
    paragraphStyleGroups: collection([{ name: "Titles", paragraphStyles: collection([headingStyle]), paragraphStyleGroups: collection([]) }]),
  };
  const app = { documents: collection([doc]), activeDocument: doc };
  return { app, doc, page };
}

// ---------------------------------------------------------------- fake DOM helpers
function element(id) {
  const listeners = {};
  return {
    id, textContent: "", className: "", innerHTML: "", disabled: false, checked: false, value: "", src: "",
    children: [],
    classList: { add() {}, remove() {} },
    addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
    dispatch(type, event = {}) { for (const listener of listeners[type] || []) listener(event); },
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); },
    querySelector() { return null; },
  };
}

function createContext(globals, elementIds) {
  const elements = new Map(elementIds.map(id => [id, element(id)]));
  const listeners = [];
  const timers = new Set();
  const context = {
    console,
    document: {
      body: element("body"),
      getElementById: id => elements.get(id) ?? null,
      createElement: tag => element(tag),
    },
    addEventListener(type, listener) { if (type === "message") listeners.push(listener); },
    setTimeout(callback, ms) {
      const handle = setTimeout(() => { timers.delete(handle); callback(); }, ms);
      timers.add(handle);
      return handle;
    },
    clearTimeout(handle) { timers.delete(handle); clearTimeout(handle); },
    ...globals,
  };
  context.window = context;
  context.top = context;
  context.self = context;
  return {
    context,
    elements,
    deliver(event) { setImmediate(() => { for (const listener of listeners) listener(event); }); },
    stop() { for (const handle of timers) clearTimeout(handle); timers.clear(); },
  };
}

const jsonCopy = value => JSON.parse(JSON.stringify(value));

async function waitFor(predicate, message, timeoutMs = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// ---------------------------------------------------------------- harness
let httpServer;
let queue;
let indesign;
let panel;
let shell;
const scriptRuns = [];

before(async () => {
  queue = createUxpBridgeQueue();
  indesign = createMockInDesign();
  let host = "";
  httpServer = createPanelHttpServer({
    trustedScriptDirectory: fixtureDirectory,
    uxpBridgeQueue: queue,
    expectedHost: () => host,
    expectedOrigin: () => `http://${host}`,
    getStatus: async () => ({}),
    runScript: async (filePath, relativePath) => {
      scriptRuns.push(relativePath);
      return { executed: true };
    },
  });
  await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
  host = `127.0.0.1:${httpServer.address().port}`;
  const base = `http://${host}`;

  // Browsers send Origin on same-origin POST requests but not on GET.
  const browserFetch = (path, options = {}) => fetch(base + path, {
    ...options,
    headers: { ...(options.headers || {}), ...(options.method === "POST" ? { Origin: base } : {}) },
  });

  const webview = element("panelView");
  panel = createContext({
    fetch: browserFetch,
    uxpHost: {
      postMessage(data) { shell.deliver({ origin: SHELL_ORIGIN, source: webview, data: jsonCopy(data) }); },
    },
  }, ["refreshButton", "connectionStatus", "statusDot", "documentCard", "documentCount", "bridgeInfo",
    "commandStatus", "scriptSelect", "scriptCount", "scriptsMessage", "approvalCheck", "runButton", "runStatus"]);

  webview.postMessage = (data, targetOrigin) => {
    assert.equal(targetOrigin, SHELL_ORIGIN);
    panel.deliver({ origin: PLUGIN_ORIGIN, data: jsonCopy(data) });
  };
  shell = createContext({
    require(name) {
      if (name === "uxp") return { entrypoints: { setup() {} } };
      if (name === "indesign") return { app: indesign.app };
      throw new Error(`unexpected module ${name}`);
    },
  }, ["fallback", "retryButton"]);
  shell.elements.set("panelView", webview);

  vm.runInNewContext(shellSource, shell.context, { filename: "uxp-panel/shell.js" });
  vm.runInNewContext(panelSource, panel.context, { filename: "uxp-panel/web/panel.js" });
});

after(async () => {
  panel?.stop();
  shell?.stop();
  httpServer?.closeAllConnections();
  await new Promise(resolve => httpServer?.close(resolve));
});

test("panel.js and shell.js parse as scripts", () => {
  assert.doesNotThrow(() => new vm.Script(panelSource, { filename: "panel.js" }));
  assert.doesNotThrow(() => new vm.Script(shellSource, { filename: "shell.js" }));
});

test("the panel pairs, completes the UXP handshake and lists trusted scripts", async () => {
  const status = panel.elements.get("connectionStatus");
  await waitFor(() => status.textContent === "InDesign UXP bridge ready", `panel status: ${status.textContent}`);
  assert.match(panel.elements.get("documentCard").innerHTML, /Brochure\.indd/);
  assert.equal(panel.elements.get("documentCount").textContent, "1 open");
  assert.deepEqual(panel.elements.get("scriptSelect").children.map(option => option.value), ["", "sample.jsx"]);
  await waitFor(() => queue.getStatus().pollerConnected, "panel should poll the command queue");
});

test("queued read commands are executed by the UXP shell and returned", async () => {
  const inspected = await queue.enqueueAndWait("inspect_document", {}, { timeoutMs: 5000 });
  assert.equal(inspected.document.name, "Brochure.indd");
  assert.deepEqual(inspected.textFrames.map(frame => frame.id), [101, 102]);
  assert.equal(inspected.linkSummary.missing, 1);

  const read = await queue.enqueueAndWait("read_text_frame", { documentId: 7, textFrameId: 101 }, { timeoutMs: 5000 });
  assert.equal(read.text, "Hello\rWorld");

  const styles = await queue.enqueueAndWait("list_paragraph_styles", { documentId: 7 }, { timeoutMs: 5000 });
  assert.deepEqual(styles.paragraphStyles.map(style => [style.id, style.groupPath.join("/")]), [[301, ""], [302, "Titles"]]);
});

test("queued write commands change the mock document and enforce shell validation", async () => {
  const written = await queue.enqueueAndWait("set_text_frame", { documentId: 7, textFrameId: 101, text: "New copy" }, { timeoutMs: 5000 });
  assert.equal(written.characterCount, 8);
  assert.equal(indesign.page.frames[0].contents, "New copy");

  await assert.rejects(
    queue.enqueueAndWait("set_text_frame", { documentId: 7, textFrameId: 102, text: "x" }, { timeoutMs: 5000 }),
    /locked/,
  );
  assert.equal(indesign.page.frames[1].contents, "Locked text");

  await assert.rejects(
    queue.enqueueAndWait("read_text_frame", { documentId: 7, textFrameId: 101, extra: true }, { timeoutMs: 5000 }),
    /Unsupported input field: extra/,
  );

  const created = await queue.enqueueAndWait("create_text_frame", {
    documentId: 7, pageId: 201, boundsPt: [10, 20, 110, 220], text: "Caption",
  }, { timeoutMs: 5000 });
  const frame = indesign.page.frames.find(entry => entry.id === created.textFrameId);
  assert.deepEqual(frame.geometricBounds, ["10 pt", "20 pt", "110 pt", "220 pt"]);
  assert.equal(frame.contents, "Caption");

  const applied = await queue.enqueueAndWait("apply_paragraph_style", {
    documentId: 7, textFrameId: 101, paragraphStyleId: 302,
  }, { timeoutMs: 5000 });
  assert.equal(applied.paragraphStyleName, "Heading");
  assert.deepEqual(indesign.page.frames[0].appliedStyles, [{ index: 0, style: "Heading", clearingOverrides: false }]);
});

test("a trusted script runs only after the approval box is checked", async () => {
  const select = panel.elements.get("scriptSelect");
  const approval = panel.elements.get("approvalCheck");
  const run = panel.elements.get("runButton");
  select.value = "sample.jsx";
  select.dispatch("change");
  run.dispatch("click");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(scriptRuns, [], "unapproved script must not run");

  approval.checked = true;
  approval.dispatch("change");
  run.dispatch("click");
  const runStatus = panel.elements.get("runStatus");
  await waitFor(() => runStatus.textContent === "Finished: sample.jsx", `run status: ${runStatus.textContent}`);
  assert.deepEqual(scriptRuns, ["sample.jsx"]);
  assert.equal(approval.checked, false, "approval resets after a run");
});
