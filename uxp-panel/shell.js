const { entrypoints } = require("uxp");
const { app } = require("indesign");

const PANEL_ORIGIN = "http://127.0.0.1:4318";
const MAX_TEXT_LENGTH = 50000;
const MAX_PAGES = 1000;
const MAX_TEXT_FRAMES = 2000;
const MAX_LINKS = 2000;
const MAX_PARAGRAPH_STYLES = 1000;
const MAX_STYLE_LOOKUP = 5000;
const MAX_RESULT_BRIDGE_BYTES = 480 * 1024;
const LINK_STATUS = {
  normal: 1852797549,
  outOfDate: 1819242340,
  missing: 1819109747,
  embedded: 1282237028,
  inaccessible: 1818848865,
};
const SUPPORTED_ACTIONS = new Set([
  "status",
  "inspect_document",
  "read_text_frame",
  "set_text_frame",
  "create_text_frame",
  "list_paragraph_styles",
  "apply_paragraph_style",
]);
const boundWebviews = new WeakSet();
const boundMessages = new WeakSet();

function setFallbackText(fallback, title, description) {
  const heading = fallback.querySelector("h2");
  const copy = fallback.querySelector("p");
  if (heading) heading.textContent = title;
  if (copy) copy.textContent = description;
}

function safeError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 1000);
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

function sendCommandResult(webview, id, ok, value) {
  let message = ok
    ? { type: "uxp:command-result", id, ok: true, result: value }
    : { type: "uxp:command-result", id, ok: false, error: safeError(value) };
  let serialized;
  try {
    serialized = JSON.stringify(message);
  } catch {
    message = { type: "uxp:command-result", id, ok: false, error: "UXP result could not be encoded as JSON." };
    serialized = JSON.stringify(message);
  }

  const sizeBytes = utf8ByteLength(serialized);
  if (ok && sizeBytes > MAX_RESULT_BRIDGE_BYTES) {
    message = {
      type: "uxp:command-result",
      id,
      ok: false,
      error: `UXP result is ${sizeBytes} UTF-8 bytes; panel limit is ${MAX_RESULT_BRIDGE_BYTES}. Reduce document scope and retry.`,
    };
  }
  webview.postMessage(message, PANEL_ORIGIN);
}

function requireObject(value, label = "input") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value;
}

function requireKeys(input, allowed, required = []) {
  requireObject(input);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new Error(`Unsupported input field: ${key}`);
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) throw new Error(`Missing input field: ${key}`);
  }
}

function requireId(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} must be a positive InDesign ID.`);
  return value;
}

function requireText(value, label = "text") {
  if (typeof value !== "string") throw new Error(`${label} must be a string.`);
  if (value.length > MAX_TEXT_LENGTH) throw new Error(`${label} exceeds the ${MAX_TEXT_LENGTH}-character limit.`);
  return value;
}

function getDocument(documentId) {
  let doc;
  if (documentId === undefined) {
    if (app.documents.length === 0) throw new Error("No InDesign document is open.");
    doc = app.activeDocument;
  } else {
    doc = app.documents.itemByID(requireId(documentId, "documentId"));
  }
  if (!doc || !doc.isValid) throw new Error("The requested InDesign document is no longer open.");
  return doc;
}

function documentSummary(doc) {
  return {
    id: Number(doc.id),
    name: String(doc.name),
    saved: Boolean(doc.saved),
    modified: Boolean(doc.modified),
    pageCount: Number(doc.pages.length),
    textFrameCount: Number(doc.textFrames.length),
  };
}

function inspectLinks(doc) {
  const total = Number(doc.links.length);
  const scanned = Math.min(total, MAX_LINKS);
  const linkSummary = {
    total,
    scanned,
    missing: 0,
    inaccessible: 0,
    outOfDate: 0,
    embedded: 0,
    normal: 0,
    unknown: 0,
  };
  const linkIssues = [];

  for (let index = 0; index < scanned; index += 1) {
    const link = doc.links.item(index);
    const code = Number(link.status);
    let status = "unknown";
    for (const [label, value] of Object.entries(LINK_STATUS)) {
      if (code === value) {
        status = label;
        break;
      }
    }
    linkSummary[status] += 1;
    if (status !== "normal" && status !== "embedded") {
      linkIssues.push({ id: Number(link.id), name: String(link.name || ""), status });
    }
  }

  return { linkSummary, linkIssues, linkIssuesTruncated: total > scanned };
}

function collectParagraphStyles(doc, limit = MAX_PARAGRAPH_STYLES) {
  const paragraphStyles = [];
  let truncated = false;

  function visit(container, groupPath, depth) {
    if (depth > 20 || paragraphStyles.length >= limit) {
      truncated = true;
      return;
    }
    const styles = container.paragraphStyles;
    for (let index = 0; index < styles.length; index += 1) {
      if (paragraphStyles.length >= limit) {
        truncated = true;
        return;
      }
      const style = styles.item(index);
      paragraphStyles.push({ id: Number(style.id), name: String(style.name), groupPath });
    }
    const groups = container.paragraphStyleGroups;
    for (let index = 0; index < groups.length; index += 1) {
      if (paragraphStyles.length >= limit) {
        truncated = true;
        return;
      }
      const group = groups.item(index);
      visit(group, groupPath.concat(String(group.name)), depth + 1);
    }
  }

  visit(doc, [], 0);
  return { paragraphStyles, truncated };
}

function findParagraphStyle(doc, styleId) {
  const wantedId = requireId(styleId, "paragraphStyleId");
  let inspected = 0;

  function visit(container, depth) {
    if (depth > 20) return null;
    const styles = container.paragraphStyles;
    for (let index = 0; index < styles.length; index += 1) {
      inspected += 1;
      if (inspected > MAX_STYLE_LOOKUP) throw new Error("The document has too many paragraph styles to safely resolve this ID.");
      const style = styles.item(index);
      if (Number(style.id) === wantedId) return style;
    }
    const groups = container.paragraphStyleGroups;
    for (let index = 0; index < groups.length; index += 1) {
      const found = visit(groups.item(index), depth + 1);
      if (found) return found;
    }
    return null;
  }

  const style = visit(doc, 0);
  if (!style || !style.isValid) throw new Error("The requested paragraph style is not in that document or no longer exists.");
  return style;
}

function getTextFrame(doc, value) {
  const frameId = requireId(value, "textFrameId");
  const frame = doc.textFrames.itemByID(frameId);
  if (!frame || !frame.isValid) throw new Error("The requested text frame is not in that document or no longer exists.");
  return frame;
}

function assertFrameEditable(frame) {
  if (frame.locked) throw new Error("The text frame is locked.");
}

function frameText(frame) {
  const value = frame.contents;
  return typeof value === "string" ? value : String(value);
}

function inspectDocument(doc) {
  const pageCount = Number(doc.pages.length);
  const pageLimit = Math.min(pageCount, MAX_PAGES);
  const pages = [];
  const textFrames = [];
  let truncated = pageCount > pageLimit;

  for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
    const page = doc.pages.item(pageIndex);
    const pageId = Number(page.id);
    const pageName = String(page.name);
    const pageFrameCount = Number(page.textFrames.length);
    pages.push({ id: pageId, name: pageName, textFrameCount: pageFrameCount });

    for (let frameIndex = 0; frameIndex < pageFrameCount; frameIndex += 1) {
      if (textFrames.length >= MAX_TEXT_FRAMES) {
        truncated = true;
        break;
      }
      const frame = page.textFrames.item(frameIndex);
      textFrames.push({
        id: Number(frame.id),
        name: String(frame.name || ""),
        pageId,
        pageName,
        locked: Boolean(frame.locked),
        overflows: Boolean(frame.overflows),
        characterCount: Number(frame.characters.length),
      });
    }
    if (textFrames.length >= MAX_TEXT_FRAMES) {
      truncated = true;
      break;
    }
  }

  const links = inspectLinks(doc);
  return {
    document: documentSummary(doc),
    pages,
    textFrames,
    ...links,
    truncated: truncated || links.linkIssuesTruncated,
  };
}

function validateBounds(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) {
    throw new Error("boundsPt must contain four finite numbers: [top, left, bottom, right].");
  }
  const [top, left, bottom, right] = bounds;
  if (bottom <= top || right <= left || bounds.some(value => Math.abs(value) > 200000)) {
    throw new Error("boundsPt must describe a positive rectangle with each coordinate within +/-200000 points.");
  }
  return bounds;
}

function dispatchCommand(action, rawInput) {
  if (!SUPPORTED_ACTIONS.has(action)) throw new Error("Unsupported UXP bridge action.");
  const input = requireObject(rawInput);

  if (action === "status") {
    requireKeys(input, []);
    const documentCount = Number(app.documents.length);
    return {
      documentCount,
      activeDocument: documentCount === 0 ? null : documentSummary(app.activeDocument),
    };
  }

  if (action === "inspect_document") {
    requireKeys(input, ["documentId"]);
    const doc = getDocument(input.documentId);
    return inspectDocument(doc);
  }

  if (action === "read_text_frame") {
    requireKeys(input, ["documentId", "textFrameId"], ["documentId", "textFrameId"]);
    const doc = getDocument(input.documentId);
    const frame = getTextFrame(doc, input.textFrameId);
    const text = frameText(frame);
    return {
      documentId: Number(doc.id),
      textFrameId: Number(frame.id),
      name: String(frame.name || ""),
      text: text.slice(0, MAX_TEXT_LENGTH),
      truncated: text.length > MAX_TEXT_LENGTH,
    };
  }

  if (action === "set_text_frame") {
    requireKeys(input, ["documentId", "textFrameId", "text"], ["documentId", "textFrameId", "text"]);
    const doc = getDocument(input.documentId);
    const frame = getTextFrame(doc, input.textFrameId);
    assertFrameEditable(frame);
    frame.contents = requireText(input.text);
    return {
      documentId: Number(doc.id),
      textFrameId: Number(frame.id),
      name: String(frame.name || ""),
      characterCount: frameText(frame).length,
    };
  }

  if (action === "list_paragraph_styles") {
    requireKeys(input, ["documentId"], ["documentId"]);
    const doc = getDocument(input.documentId);
    const listed = collectParagraphStyles(doc);
    return { documentId: Number(doc.id), ...listed };
  }

  if (action === "apply_paragraph_style") {
    requireKeys(input, ["documentId", "textFrameId", "paragraphStyleId", "paragraphIndex"], ["documentId", "textFrameId", "paragraphStyleId"]);
    const doc = getDocument(input.documentId);
    const frame = getTextFrame(doc, input.textFrameId);
    assertFrameEditable(frame);
    const style = findParagraphStyle(doc, input.paragraphStyleId);
    const paragraphs = frame.paragraphs;
    const paragraphCount = Number(paragraphs.length);
    if (input.paragraphIndex !== undefined) {
      if (!Number.isSafeInteger(input.paragraphIndex) || input.paragraphIndex < 0 || input.paragraphIndex >= paragraphCount) {
        throw new Error(`paragraphIndex must be between 0 and ${Math.max(0, paragraphCount - 1)}.`);
      }
      paragraphs.item(input.paragraphIndex).applyParagraphStyle(style, false);
      return {
        documentId: Number(doc.id),
        textFrameId: Number(frame.id),
        paragraphStyleId: Number(style.id),
        paragraphStyleName: String(style.name),
        paragraphCount,
        appliedToParagraphs: 1,
      };
    }
    for (let index = 0; index < paragraphCount; index += 1) {
      paragraphs.item(index).applyParagraphStyle(style, false);
    }
    return {
      documentId: Number(doc.id),
      textFrameId: Number(frame.id),
      paragraphStyleId: Number(style.id),
      paragraphStyleName: String(style.name),
      paragraphCount,
      appliedToParagraphs: paragraphCount,
    };
  }

  requireKeys(input, ["documentId", "pageId", "boundsPt", "text"], ["documentId", "pageId", "boundsPt"]);
  const doc = getDocument(input.documentId);
  const pageId = requireId(input.pageId, "pageId");
  const page = doc.pages.itemByID(pageId);
  if (!page || !page.isValid) throw new Error("The requested page is not in that document or no longer exists.");
  const bounds = validateBounds(input.boundsPt);
  const text = input.text === undefined ? "" : requireText(input.text);
  const frame = page.textFrames.add();
  frame.geometricBounds = bounds.map(value => `${value} pt`);
  frame.contents = text;
  return {
    documentId: Number(doc.id),
    pageId: Number(page.id),
    textFrameId: Number(frame.id),
    name: String(frame.name || ""),
    characterCount: frameText(frame).length,
  };
}

async function handleBridgeMessage(event, webview, fallback) {
  if (event.origin !== PANEL_ORIGIN || event.source !== webview) return;
  const message = event.data;
  if (!message || typeof message !== "object" || Array.isArray(message)) return;

  if (message.type === "uxp:hello") {
    try {
      const status = dispatchCommand("status", {});
      webview.postMessage({ type: "uxp:ready", status }, PANEL_ORIGIN);
      fallback.classList.remove("is-visible");
    } catch (error) {
      webview.postMessage({ type: "uxp:error", error: safeError(error) }, PANEL_ORIGIN);
    }
    return;
  }

  if (message.type !== "uxp:command") return;
  const id = typeof message.id === "string" && message.id.length <= 128 ? message.id : "";
  try {
    if (!id) throw new Error("Invalid command ID.");
    const result = dispatchCommand(message.action, message.input);
    sendCommandResult(webview, id, true, result);
  } catch (error) {
    sendCommandResult(webview, id, false, error);
  }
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
    setFallbackText(fallback, "Connecting to the local panel service", "Connecting to the MCP panel API on 127.0.0.1.");
  });
  webview.addEventListener("loadstop", () => {
    webview.classList.add("is-ready");
    fallback.classList.remove("is-visible");
  });
  webview.addEventListener("loaderror", () => {
    webview.classList.remove("is-ready");
    fallback.classList.add("is-visible");
    setFallbackText(fallback, "The local panel service is not running", "Start the MCP server with INDESIGN_PANEL_HTTP_ENABLED=true. This panel connects only to 127.0.0.1.");
  });
  if (!boundMessages.has(webview)) {
    boundMessages.add(webview);
    window.addEventListener("message", event => handleBridgeMessage(event, webview, fallback));
  }
  retryButton.addEventListener("click", () => {
    webview.src = PANEL_ORIGIN + "/ui";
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
