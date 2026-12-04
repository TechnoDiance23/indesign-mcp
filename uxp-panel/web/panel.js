const API = "/api/v1";
if (window.top !== window.self) {
  document.body.textContent = "Open this panel from inside InDesign.";
  throw new Error("The local panel UI cannot run inside a browser frame.");
}
const refreshButton = document.getElementById("refreshButton");
const statusText = document.getElementById("connectionStatus");
const statusDot = document.getElementById("statusDot");
const documentCard = document.getElementById("documentCard");
const documentCount = document.getElementById("documentCount");
const scriptSelect = document.getElementById("scriptSelect");
const scriptCount = document.getElementById("scriptCount");
const scriptsMessage = document.getElementById("scriptsMessage");
const approvalCheck = document.getElementById("approvalCheck");
const runButton = document.getElementById("runButton");
const runStatus = document.getElementById("runStatus");

let connected = false;
let paired = false;
let panelToken = "";
let currentScripts = [];
let running = false;

function setConnection(state, message) {
  statusText.textContent = message;
  statusDot.className = `dot${state ? ` is-${state}` : ""}`;
}

function setRunStatus(state, message) {
  runStatus.textContent = message || "";
  runStatus.className = `run-status${state ? ` is-${state}` : ""}`;
}

function updateRunButton() {
  runButton.disabled = !connected || running || !scriptSelect.value || !approvalCheck.checked;
  approvalCheck.disabled = !connected || !scriptSelect.value || running;
}

async function apiRequest(path, options = {}) {
  if (!panelToken) throw new Error("Yerel panel API'siyle eşleştirin.");
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${panelToken}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  let body;
  try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) {
    const error = new Error(body.error || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function renderDocument(data) {
  documentCount.textContent = `${data.documentCount} açık`;
  if (!data.activeDocument) {
    documentCard.innerHTML = '<p class="empty-copy">Açık InDesign belgesi yok.</p>';
    return;
  }
  const doc = data.activeDocument;
  const saved = doc.saved ? "Kaydedildi" : "Kaydedilmemiş";
  documentCard.innerHTML = `<p class="document-name">${escapeHtml(doc.name)}</p><p class="document-meta">${doc.pages} sayfa · ${saved}</p>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]);
}

function renderScripts(data) {
  currentScripts = data.scripts || [];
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
  else scriptsMessage.textContent = "Yalnız bu listeden seçtiğiniz dosya çalıştırılabilir.";
  updateRunButton();
}

async function refreshData() {
  if (!panelToken) return pairAndRefresh();
  connected = false;
  updateRunButton();
  setConnection("pending", "InDesign bağlantısı denetleniyor…");
  documentCard.innerHTML = '<p class="empty-copy">Belge bilgisi yükleniyor.</p>';
  try {
    const status = await apiRequest("/status");
    connected = true;
    setConnection("live", `InDesign bağlı · ${status.version}`);
    renderDocument(status);
    setRunStatus("", "");
  } catch (error) {
    connected = false;
    setConnection("error", error.message || "InDesign COM bağlantısı kurulamadı.");
    documentCount.textContent = "—";
    documentCard.innerHTML = '<p class="empty-copy">InDesign COM oturumu bulunamadı. Betik çalıştırma devre dışı.</p>';
  }
  try {
    renderScripts(await apiRequest("/scripts"));
  } catch (error) {
    renderScripts({ configured: false, scripts: [], error: error.message });
  }
  updateRunButton();
}

async function pairAndRefresh() {
  paired = false;
  connected = false;
  panelToken = "";
  updateRunButton();
  setConnection("pending", "Yerel panel API'siyle eşleştiriliyor…");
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
    await refreshData();
  } catch (error) {
    panelToken = "";
    paired = false;
    setConnection("error", error.message || "Yerel MCP panel API'si kullanılamıyor.");
    documentCount.textContent = "—";
    documentCard.innerHTML = '<p class="empty-copy">MCP panel API’si kapalı. MCP sunucusunda opt-in ayarını etkinleştirin.</p>';
    renderScripts({ configured: false, scripts: [] });
  }
  updateRunButton();
}

async function runSelectedScript() {
  if (!scriptSelect.value || !approvalCheck.checked || running) return;
  running = true;
  updateRunButton();
  setRunStatus("pending", `Çalışıyor: ${scriptSelect.value}`);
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
    if (connected) {
      try { renderDocument(await apiRequest("/status")); } catch { /* Keep the last known document state. */ }
    }
  }
}

refreshButton.addEventListener("click", pairAndRefresh);
scriptSelect.addEventListener("change", () => {
  approvalCheck.checked = false;
  approvalCheck.disabled = !scriptSelect.value || !connected;
  setRunStatus("", "");
  updateRunButton();
});
approvalCheck.addEventListener("change", updateRunButton);
runButton.addEventListener("click", runSelectedScript);
pairAndRefresh();
