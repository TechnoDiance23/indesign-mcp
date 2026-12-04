const { entrypoints } = require("uxp");
const boundWebviews = new WeakSet();

function setFallbackText(fallback, title, description) {
  const heading = fallback.querySelector("h2");
  const copy = fallback.querySelector("p");
  if (heading) heading.textContent = title;
  if (copy) copy.textContent = description;
}

function bindPanelShell() {
  const webview = document.getElementById("panelView");
  const fallback = document.getElementById("fallback");
  const retryButton = document.getElementById("retryButton");
  if (!webview || !fallback || !retryButton || boundWebviews.has(webview)) return;
  boundWebviews.add(webview);

  webview.addEventListener("loadstart", () => {
    webview.classList.remove("is-ready");
    fallback.classList.add("is-visible");
    setFallbackText(fallback, "Yerel panel hizmeti bağlanıyor", "127.0.0.1 üzerindeki MCP panel API’sine bağlanılıyor.");
  });
  webview.addEventListener("loadstop", () => {
    webview.classList.add("is-ready");
    fallback.classList.remove("is-visible");
  });
  webview.addEventListener("loaderror", () => {
    webview.classList.remove("is-ready");
    fallback.classList.add("is-visible");
    setFallbackText(fallback, "Yerel panel servisi kapalı", "MCP sunucusunu başlatıp yerel panel API’sini etkinleştirin. Bu panel yalnız 127.0.0.1 adresine bağlanır.");
  });
  retryButton.addEventListener("click", () => {
    webview.src = "http://127.0.0.1:4318/ui";
  });
}

entrypoints.setup({
  panels: {
    indesignMcpPanel: {
      create() { bindPanelShell(); },
      show() { bindPanelShell(); },
    },
  },
});

bindPanelShell();
