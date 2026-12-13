const API = "/api/v1";
const PLUGIN_ORIGIN = "org.overline.indesign-mcp.panel";
const POLL_INTERVAL_MS = 750;
const DEFAULT_COMMAND_TIMEOUT_MS = 30000;
const MAX_COMMAND_TIMEOUT_MS = 120000;
const COMMAND_TIMEOUT_GRACE_MS = 1500;
const MAX_LATE_COMMAND_IDS = 512;
const LATE_COMMAND_TTL_MS = 15 * 60 * 1000;
const LATE_COMMAND_STATUS = "The UXP command exceeded the MCP wait time; waiting for its late result.";
const MAX_RESULT_BODY_BYTES = 480 * 1024;
const SUPPORTED_ACTIONS = new Set([
  "status",
  "inspect_document",
  "read_text_frame",
  "set_text_frame",
  "create_text_frame",
  "list_paragraph_styles",
  "apply_paragraph_style",
]);

if (window.top !== window.self) {
  document.body.textContent = "Open this panel from inside InDesign.";
  throw new Error("The local panel UI cannot run inside a browser frame.");
}

const refreshButton = document.getElementById("refreshButton");
const statusText = document.getElementById("connectionStatus");
const statusDot = document.getElementById("statusDot");
const documentCard = document.getElementById("documentCard");
const documentCount = document.getElementById("documentCount");
const bridgeInfo = document.getElementById("bridgeInfo");
const commandStatus = document.getElementById("commandStatus");
const scriptSelect = document.getElementById("scriptSelect");
const scriptCount = document.getElementById("scriptCount");
const scriptsMessage = document.getElementById("scriptsMessage");
const approvalCheck = document.getElementById("approvalCheck");
const runButton = document.getElementById("runButton");
const runStatus = document.getElementById("runStatus");

let paired = false;
let connected = false;
let panelToken = "";
let polling = false;
let currentScripts = [];
let running = false;
let activeCommandId = "";
let activeCommandTimer = 0;
let pollTimer = 0;
let handshakeTimer = 0;
const lateCommandIds = new Map();

function setConnection(state, message) {
  statusText.textContent = message;
  statusDot.className = `dot${state ? ` is-${state}` : ""}`;
}

function setRunStatus(state, message) {
  runStatus.textContent = message || "";
  runStatus.className = `run-status${state ? ` is-${state}` : ""}`;
}

function setBridgeStatus(state, message) {
  commandStatus.textContent = message || "";
  commandStatus.className = `run-status${state ? ` is-${state}` : ""}`;
}

function utf8ByteLength(value) {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function updateRunButton() {
  pruneLateCommands();
  const busy = running || polling || Boolean(activeCommandId) || lateCommandIds.size > 0;
  runButton.disabled = !paired || !connected || busy || !scriptSelect.value || !approvalCheck.checked;
  approvalCheck.disabled = !connected || !scriptSelect.value || busy;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);
}

function renderDocument(data) {
  documentCount.textContent = `${Number(data.documentCount) || 0} open`;
  if (!data.activeDocument) {
    documentCard.innerHTML = '<p class="empty-copy">No InDesign document is open.</p>';
    return;
  }
  const doc = data.activeDocument;
  const pageCount = Number(doc.pageCount) || 0;
  const textFrameCount = Number(doc.textFrameCount) || 0;
  const saved = doc.modified ? "Unsaved changes" : (doc.saved ? "Saved" : "Not saved yet");
  documentCard.innerHTML = `<p class="document-name">${escapeHtml(doc.name)}</p><p class="document-meta">${pageCount} ${pageCount === 1 ? "page" : "pages"} · ${saved} · ${textFrameCount} ${textFrameCount === 1 ? "text frame" : "text frames"}</p>`;
}

function renderScripts(data) {
  currentScripts = Array.isArray(data.scripts) ? data.scripts : [];
  scriptSelect.replaceChildren();
  const prompt = document.createElement("option");
  prompt.value = "";
  prompt.textContent = data.configured
    ? (currentScripts.length ? "Choose a .jsx file" : "No JSX files in the trusted folder")
    : "Trusted folder is not configured";
  scriptSelect.appendChild(prompt);
  for (const script of currentScripts) {
    const option = document.createElement("option");
    option.value = script;
    option.textContent = script;
    scriptSelect.appendChild(option);
  }
  scriptSelect.disabled = !paired || currentScripts.length === 0;
  approvalCheck.checked = false;
  approvalCheck.disabled = true;
  scriptCount.textContent = String(currentScripts.length);
  if (!data.configured) scriptsMessage.textContent = "Script execution is disabled until INDESIGN_TRUSTED_SCRIPT_DIR is set.";
  else if (data.error) scriptsMessage.textContent = data.error;
  else if (currentScripts.length === 0) scriptsMessage.textContent = "No runnable .jsx files were found in this folder.";
  else scriptsMessage.textContent = "Only the file you select from this list and explicitly approve can run.";
  updateRunButton();
}

async function loadScripts() {
  try {
    renderScripts(await apiRequest("/scripts"));
  } catch (error) {
    renderScripts({ configured: false, scripts: [], error: error.message });
  }
}

async function apiRequest(path, options = {}) {
  if (!panelToken) throw new Error("Pair this panel with the local MCP API first.");
  const requestPath = path.startsWith("/api/") ? path : `${API}${path}`;
  const response = await fetch(requestPath, {
    ...options,
    headers: {
      Authorization: `Bearer ${panelToken}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  if (response.status === 204) return undefined;
  let body;
  try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) {
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function clearActiveCommand() {
  if (activeCommandTimer) clearTimeout(activeCommandTimer);
  activeCommandTimer = 0;
  activeCommandId = "";
}

function getCommandWatchdogMs(command) {
  if (command.timeoutMsRemaining === undefined) return DEFAULT_COMMAND_TIMEOUT_MS + COMMAND_TIMEOUT_GRACE_MS;
  const remaining = command.timeoutMsRemaining;
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > MAX_COMMAND_TIMEOUT_MS) {
    throw new Error("The UXP queue returned an invalid timeoutMsRemaining value.");
  }
  return remaining + COMMAND_TIMEOUT_GRACE_MS;
}

function rememberLateCommand(id) {
  pruneLateCommands();
  lateCommandIds.set(id, Date.now() + LATE_COMMAND_TTL_MS);
  while (lateCommandIds.size > MAX_LATE_COMMAND_IDS) {
    lateCommandIds.delete(lateCommandIds.keys().next().value);
  }
  setBridgeStatus("pending", LATE_COMMAND_STATUS);
}

function pruneLateCommands(now = Date.now()) {
  const hadLateCommands = lateCommandIds.size > 0;
  for (const [id, expiresAt] of lateCommandIds) {
    if (expiresAt <= now) lateCommandIds.delete(id);
  }
  if (hadLateCommands && lateCommandIds.size === 0 && commandStatus.textContent === LATE_COMMAND_STATUS) {
    setBridgeStatus("", "");
  }
}

function hasLateCommand(id) {
  pruneLateCommands();
  return lateCommandIds.has(id);
}

function expireActiveCommand(id) {
  if (activeCommandId !== id) return;
  activeCommandId = "";
  activeCommandTimer = 0;
  rememberLateCommand(id);
  updateRunButton();
  schedulePoll();
}

function schedulePoll(delay = POLL_INTERVAL_MS) {
  if (pollTimer) clearTimeout(pollTimer);
  if (!paired || !connected || running || activeCommandId) return;
  pollTimer = setTimeout(pollBridgeQueue, delay);
}

async function postCommandResult(id, payload) {
  let body = JSON.stringify(payload);
  const sizeBytes = utf8ByteLength(body);
  if (sizeBytes > MAX_RESULT_BODY_BYTES) {
    body = JSON.stringify({
      ok: false,
      error: `UXP result is ${sizeBytes} UTF-8 bytes; upload limit is ${MAX_RESULT_BODY_BYTES}. Reduce document scope and retry.`,
    });
  }
  const path = `/api/uxp/bridge/commands/${encodeURIComponent(id)}/result`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await apiRequest(path, { method: "POST", body });
    } catch (error) {
      if ((error.status && error.status < 500) || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
  }
}

async function acknowledgeLateCommand(id, payload) {
  if (!hasLateCommand(id)) return;
  try {
    await postCommandResult(id, payload);
    lateCommandIds.delete(id);
    updateRunButton();
    if (lateCommandIds.size === 0) setBridgeStatus("", "");
  } catch (error) {
    setBridgeStatus("error", `Could not deliver a late UXP result to MCP: ${error.message}. The UXP connection is still open.`);
  }
}

async function finishCommand(id, payload) {
  if (!id || activeCommandId !== id) return;
  clearActiveCommand();
  updateRunButton();
  try {
    await postCommandResult(id, payload);
    if (lateCommandIds.size === 0) setBridgeStatus("", "");
  } catch (error) {
    setBridgeStatus("error", `Could not deliver the UXP command result to MCP: ${error.message}. The UXP connection is still open; the MCP request may time out.`);
  } finally {
    schedulePoll();
  }
}

async function pollBridgeQueue() {
  if (!paired || !connected || running || polling || activeCommandId) return;
  polling = true;
  try {
    const command = await apiRequest("/api/uxp/bridge/commands/next");
    if (lateCommandIds.size === 0) setBridgeStatus("", "");
    if (!command) return;
    if (typeof command.id !== "string" || command.id.length < 1 || command.id.length > 128) {
      throw new Error("The UXP command queue returned an invalid command ID.");
    }
    let watchdogMs;
    try {
      watchdogMs = getCommandWatchdogMs(command);
    } catch (error) {
      activeCommandId = command.id;
      await finishCommand(command.id, { ok: false, error: error.message });
      return;
    }
    if (!SUPPORTED_ACTIONS.has(command.action) || !command.input || typeof command.input !== "object" || Array.isArray(command.input)) {
      activeCommandId = command.id;
      await finishCommand(command.id, { ok: false, error: "This panel does not support the queued UXP command." });
      return;
    }
    if (!window.uxpHost || typeof window.uxpHost.postMessage !== "function") {
      activeCommandId = command.id;
      await finishCommand(command.id, { ok: false, error: "The UXP message bridge is unavailable." });
      return;
    }

    activeCommandId = command.id;
    activeCommandTimer = setTimeout(() => {
      expireActiveCommand(command.id);
    }, watchdogMs);
    window.uxpHost.postMessage({
      type: "uxp:command",
      id: command.id,
      action: command.action,
      input: command.input,
    });
  } catch (error) {
    if (error.status === 401) {
      paired = false;
      connected = false;
      panelToken = "";
      clearActiveCommand();
      setConnection("error", "The local panel token is no longer valid. Refresh to pair again.");
      updateRunButton();
    } else {
      setBridgeStatus("error", error.message || "The local UXP command queue is unavailable.");
    }
  } finally {
    polling = false;
    updateRunButton();
    schedulePoll();
  }
}

function requestNativeStatus() {
  if (!window.uxpHost || typeof window.uxpHost.postMessage !== "function") {
    throw new Error("The UXP message bridge is unavailable. Reload the panel from InDesign.");
  }
  connected = false;
  updateRunButton();
  setConnection("pending", "Waiting for the InDesign UXP host…");
  window.uxpHost.postMessage({ type: "uxp:hello" });
  if (handshakeTimer) clearTimeout(handshakeTimer);
  handshakeTimer = setTimeout(() => {
    if (!connected) {
      setConnection("error", "The InDesign UXP host did not respond.");
      updateRunButton();
    }
  }, 10000);
}

window.addEventListener("message", event => {
  if (event.origin !== PLUGIN_ORIGIN) return;
  const message = event.data;
  if (!message || typeof message !== "object" || Array.isArray(message)) return;

  if (message.type === "uxp:ready") {
    if (handshakeTimer) clearTimeout(handshakeTimer);
    connected = true;
    setConnection("live", "InDesign UXP bridge ready");
    renderDocument(message.status || { documentCount: 0, activeDocument: null });
    updateRunButton();
    bridgeInfo.textContent = "The local MCP queue can inspect documents, read and replace text-frame contents, create text frames, and list or apply paragraph styles.";
    setBridgeStatus("", "");
    schedulePoll(0);
    return;
  }

  if (message.type === "uxp:error") {
    connected = false;
    setConnection("error", message.error || "InDesign UXP could not read the active document.");
    updateRunButton();
    return;
  }

  if (message.type === "uxp:command-result") {
    const result = message.ok === true
      ? { ok: true, result: message.result }
      : { ok: false, error: String(message.error || "The InDesign UXP command failed.") };
    if (activeCommandId === message.id) finishCommand(message.id, result);
    else if (hasLateCommand(message.id)) acknowledgeLateCommand(message.id, result);
  }
});

async function pairAndRefresh() {
  paired = false;
  connected = false;
  panelToken = "";
  clearActiveCommand();
  if (pollTimer) clearTimeout(pollTimer);
  setConnection("pending", "Pairing with the local MCP API…");
  setRunStatus("", "");
  approvalCheck.checked = false;
  updateRunButton();
  documentCount.textContent = "—";
  documentCard.innerHTML = '<p class="empty-copy">Waiting for the InDesign UXP host.</p>';
  bridgeInfo.textContent = "The local bridge works only while this panel is open inside InDesign.";
  setBridgeStatus("", "");
  try {
    const response = await fetch(`${API}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await response.json();
    if (!response.ok || typeof body.token !== "string") throw new Error(body.error || `HTTP ${response.status}`);
    panelToken = body.token;
    paired = true;
    await loadScripts();
    requestNativeStatus();
  } catch (error) {
    panelToken = "";
    paired = false;
    connected = false;
    setConnection("error", error.message || "The local MCP panel API is unavailable.");
    documentCount.textContent = "—";
    documentCard.innerHTML = '<p class="empty-copy">Start the MCP server and enable its optional local panel API.</p>';
    renderScripts({ configured: false, scripts: [] });
  }
}

async function runSelectedScript() {
  pruneLateCommands();
  if (!scriptSelect.value || !approvalCheck.checked || running || polling || activeCommandId || lateCommandIds.size > 0 || !connected) return;
  const refreshNativeStatus = connected;
  running = true;
  if (pollTimer) clearTimeout(pollTimer);
  updateRunButton();
  setRunStatus("pending", `Running: ${scriptSelect.value}`);
  try {
    const result = await apiRequest("/scripts/run", {
      method: "POST",
      body: JSON.stringify({ script_path: scriptSelect.value, confirm: true }),
    });
    setRunStatus("live", `Finished: ${result.script_path}`);
    approvalCheck.checked = false;
  } catch (error) {
    setRunStatus("error", error.message || "The script could not be run.");
  } finally {
    running = false;
    updateRunButton();
    if (refreshNativeStatus) requestNativeStatus();
    else schedulePoll();
  }
}

scriptSelect.addEventListener("change", () => {
  approvalCheck.checked = false;
  approvalCheck.disabled = !scriptSelect.value || !connected;
  setRunStatus("", "");
  updateRunButton();
});
approvalCheck.addEventListener("change", updateRunButton);
runButton.addEventListener("click", runSelectedScript);
refreshButton.addEventListener("click", pairAndRefresh);
pairAndRefresh();
