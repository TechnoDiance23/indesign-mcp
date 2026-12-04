const API = "/api/v1";
const PLUGIN_ORIGIN = "org.overline.indesign-mcp.panel";
const POLL_INTERVAL_MS = 750;
const DEFAULT_COMMAND_TIMEOUT_MS = 30000;
const MAX_COMMAND_TIMEOUT_MS = 120000;
const COMMAND_TIMEOUT_GRACE_MS = 1500;
const MAX_LATE_COMMAND_IDS = 512;
const LATE_COMMAND_TTL_MS = 15 * 60 * 1000;
const LATE_COMMAND_STATUS = "UXP komutu MCP süresini aştı; geciken sonuç bekleniyor.";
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
  document.body.textContent = "Bu paneli InDesign içinden açın.";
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
  documentCount.textContent = `${data.documentCount} açık`;
  if (!data.activeDocument) {
    documentCard.innerHTML = '<p class="empty-copy">Açık InDesign belgesi yok.</p>';
    return;
  }
  const doc = data.activeDocument;
  const saved = doc.modified ? "Kaydedilmemiş değişiklikler" : (doc.saved ? "Kaydedildi" : "Henüz kaydedilmedi");
  documentCard.innerHTML = `<p class="document-name">${escapeHtml(doc.name)}</p><p class="document-meta">${doc.pageCount} sayfa · ${saved} · ${doc.textFrameCount} metin çerçevesi</p>`;
}

function renderScripts(data) {
  currentScripts = Array.isArray(data.scripts) ? data.scripts : [];
  scriptSelect.replaceChildren();
  const prompt = document.createElement("option");
  prompt.value = "";
  prompt.textContent = data.configured
    ? (currentScripts.length ? "Bir .jsx dosyası seçin" : "Güvenilen klasörde JSX yok")
    : "Güvenilen klasör yapılandırılmadı";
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
  if (!data.configured) scriptsMessage.textContent = "INDESIGN_TRUSTED_SCRIPT_DIR ayarı olmadan betik çalıştırma kapalıdır.";
  else if (data.error) scriptsMessage.textContent = data.error;
  else if (currentScripts.length === 0) scriptsMessage.textContent = "Bu klasörde çalıştırılabilir .jsx dosyası bulunamadı.";
  else scriptsMessage.textContent = "Yalnız listeden seçtiğiniz ve açıkça onayladığınız dosya çalıştırılabilir.";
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
  if (!panelToken) throw new Error("Önce bu paneli yerel MCP API'siyle eşleştirin.");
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
    setBridgeStatus("error", `Geç gelen UXP sonucu MCP'ye gönderilemedi: ${error.message}. UXP bağlantısı açık.`);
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
    setBridgeStatus("error", `UXP komut sonucu MCP'ye gönderilemedi: ${error.message}. UXP bağlantısı açık; MCP isteği zaman aşımına uğrayabilir.`);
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
      throw new Error("UXP komut kuyruğu geçersiz bir komut kimliği döndürdü.");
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
      await finishCommand(command.id, { ok: false, error: "Kuyruktaki UXP komutu bu panel tarafından desteklenmiyor." });
      return;
    }
    if (!window.uxpHost || typeof window.uxpHost.postMessage !== "function") {
      activeCommandId = command.id;
      await finishCommand(command.id, { ok: false, error: "UXP mesaj köprüsü kullanılamıyor." });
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
      setConnection("error", "Yerel panel belirteci sona erdi. Yeniden bağlanmak için eşleştirin.");
      updateRunButton();
    } else {
      setBridgeStatus("error", error.message || "Yerel UXP komut kuyruğu kullanılamıyor.");
    }
  } finally {
    polling = false;
    updateRunButton();
    schedulePoll();
  }
}

function requestNativeStatus() {
  if (!window.uxpHost || typeof window.uxpHost.postMessage !== "function") {
    throw new Error("UXP mesaj köprüsü kullanılamıyor. Paneli InDesign'dan yeniden yükleyin.");
  }
  connected = false;
  updateRunButton();
  setConnection("pending", "InDesign UXP ana bilgisayarı bekleniyor…");
  window.uxpHost.postMessage({ type: "uxp:hello" });
  if (handshakeTimer) clearTimeout(handshakeTimer);
  handshakeTimer = setTimeout(() => {
    if (!connected) {
      setConnection("error", "InDesign UXP ana bilgisayarı yanıt vermedi.");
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
    setConnection("live", "InDesign UXP köprüsü hazır");
    renderDocument(message.status || { documentCount: 0, activeDocument: null });
    updateRunButton();
    bridgeInfo.textContent = "Yerel MCP kuyruğundan belgeyi inceleme, metin çerçevesi okuma/değiştirme, çerçeve oluşturma ve paragraf stili listeleme/uygulama işlemleri kullanılabilir.";
    setBridgeStatus("", "");
    schedulePoll(0);
    return;
  }

  if (message.type === "uxp:error") {
    connected = false;
    setConnection("error", message.error || "InDesign UXP etkin belgeyi okuyamadı.");
    updateRunButton();
    return;
  }

  if (message.type === "uxp:command-result") {
    const result = message.ok === true
      ? { ok: true, result: message.result }
      : { ok: false, error: String(message.error || "InDesign UXP komutu başarısız oldu.") };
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
  setConnection("pending", "Yerel MCP API'siyle eşleştiriliyor…");
  setRunStatus("", "");
  approvalCheck.checked = false;
  updateRunButton();
  documentCount.textContent = "—";
  documentCard.innerHTML = '<p class="empty-copy">InDesign UXP ana bilgisayarı bekleniyor.</p>';
  bridgeInfo.textContent = "Yerel köprü yalnız bu panel InDesign içinde açıkken kullanılabilir.";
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
    setConnection("error", error.message || "Yerel MCP panel API'si kullanılamıyor.");
    documentCount.textContent = "—";
    documentCard.innerHTML = '<p class="empty-copy">MCP sunucusunu başlatıp isteğe bağlı yerel panel API'sini etkinleştirin.</p>';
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
  setRunStatus("pending", `Çalıştırılıyor: ${scriptSelect.value}`);
  try {
    const result = await apiRequest("/scripts/run", {
      method: "POST",
      body: JSON.stringify({ script_path: scriptSelect.value, confirm: true }),
    });
    setRunStatus("live", `Başarıyla çalıştırıldı: ${result.script_path}`);
    approvalCheck.checked = false;
  } catch (error) {
    setRunStatus("error", error.message || "Betik çalıştırılamadı.");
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
