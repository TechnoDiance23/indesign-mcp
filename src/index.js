#!/usr/bin/env node
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { startOptionalPanelHttpServer } from "./panel-http.js";
import { createUxpBridgeQueue, DEFAULT_UXP_COMMAND_TIMEOUT_MS, MAX_UXP_COMMAND_TIMEOUT_MS } from "./uxp-bridge.js";
import { resolveTrustedJsxPath } from "./trusted-script-path.js";
import { VERSION } from "./version.js";
import * as z from "zod/v4";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BRIDGE = path.join(ROOT, "bridge", "indesign.ps1");
const POWERSHELL = process.env.POWERSHELL_EXE || "powershell.exe";
const MAX_BRIDGE_PAYLOAD = 24000;
const WINDOWS = process.platform === "win32";
const uxpBridgeQueue = createUxpBridgeQueue();
let panelHttpServer = null;

function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function makeScript(args, body) {
  return [
    "(function(args) {",
    "  function json(value) {",
    "    if (value === null || typeof value === 'undefined') return 'null';",
    "    var type = typeof value;",
    "    if (type === 'string') {",
    "      return '\"' + String(value).replace(/[\\\\\"\\x00-\\x1f]/g, function(ch) {",
    "        var map = {'\\\\':'\\\\\\\\', '\"':'\\\\\"', '\\b':'\\\\b', '\\f':'\\\\f', '\\n':'\\\\n', '\\r':'\\\\r', '\\t':'\\\\t'};",
    "        if (map[ch]) return map[ch];",
    "        var code = ch.charCodeAt(0).toString(16);",
    "        return '\\\\u' + ('0000' + code).slice(-4);",
    "      }) + '\"';",
    "    }",
    "    if (type === 'number') return isFinite(value) ? String(value) : 'null';",
    "    if (type === 'boolean') return value ? 'true' : 'false';",
    "    if (value instanceof Array) {",
    "      var items = [];",
    "      for (var i = 0; i < value.length; i++) items.push(json(value[i]));",
    "      return '[' + items.join(',') + ']';",
    "    }",
    "    if (type === 'object') {",
    "      var pairs = [];",
    "      for (var key in value) {",
    "        if (Object.prototype.hasOwnProperty.call(value, key)) pairs.push(json(key) + ':' + json(value[key]));",
    "      }",
    "      return '{' + pairs.join(',') + '}';",
    "    }",
    "    return 'null';",
    "  }",
    "  var result = (function(args) {",
    body,
    "  })(args);",
    "  return json(result);",
    "})(" + jsLiteral(args) + ");",
  ].join("\n");
}

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function toolError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: message }] };
}

function requireWindows() {
  if (!WINDOWS) {
    throw new Error("Bu sunucu Windows içindir ve yalnızca Windows masaüstü InDesign ile çalışır.");
  }
}

function absoluteWindowsPath(value, label) {
  requireWindows();
  const normalized = path.win32.normalize(value.trim());
  if (!path.win32.isAbsolute(normalized)) {
    throw new Error(label + " için tam Windows yolu girin. Örnek: C:\\InDesignOutput\\dosya.indd");
  }
  return normalized;
}

async function existingFile(value, label) {
  const normalized = absoluteWindowsPath(value, label);
  let info;
  try {
    info = await stat(normalized);
  } catch {
    throw new Error(label + " bulunamadı: " + normalized);
  }
  if (!info.isFile()) throw new Error(label + " bir dosya olmalı: " + normalized);
  return normalized;
}

async function outputFile(value, label) {
  const normalized = absoluteWindowsPath(value, label);
  try {
    const info = await stat(path.win32.dirname(normalized));
    if (!info.isDirectory()) throw new Error();
  } catch {
    throw new Error(label + " için hedef klasör bulunamadı: " + path.win32.dirname(normalized));
  }
  return normalized;
}

let bridgeQueue = Promise.resolve();

function callInDesign(script, { connectExistingOnly = false } = {}) {
  const execution = bridgeQueue.then(
    () => runBridge(script, { connectExistingOnly }),
    () => runBridge(script, { connectExistingOnly }),
  );
  bridgeQueue = execution.then(() => undefined, () => undefined);
  return execution;
}

function uxpPanelReadyState() {
  const queueStatus = uxpBridgeQueue.getStatus();
  const apiEnabled = process.env.INDESIGN_PANEL_HTTP_ENABLED === "true";
  const apiListening = Boolean(panelHttpServer);
  return {
    apiEnabled,
    apiListening,
    pollerConnected: apiEnabled && apiListening && queueStatus.pollerConnected,
    queuedCount: queueStatus.queuedCount,
  };
}

async function callUxp(action, input, { timeoutMs = DEFAULT_UXP_COMMAND_TIMEOUT_MS, mutating = false } = {}) {
  const state = uxpPanelReadyState();
  if (!state.apiEnabled) {
    throw new Error("UXP tools are disabled. Set INDESIGN_PANEL_HTTP_ENABLED=true and restart the MCP server.");
  }
  if (!state.apiListening) {
    throw new Error("The local UXP panel API is unavailable. Check the MCP server log for a port or startup error.");
  }
  if (!state.pollerConnected) {
    throw new Error("The UXP panel is not connected. Load the InDesign MCP panel in InDesign, then retry.");
  }
  try {
    return await uxpBridgeQueue.enqueueAndWait(action, input, { timeoutMs });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (mutating && message.startsWith("UXP command timed out after ")) {
      if (message.includes("do not retry blindly")) throw error;
      const retryWarning = message.includes("may still have completed")
        ? "Do not retry blindly; inspect the target document before another call."
        : "The UXP panel may still have completed this write. Inspect the target document before retrying; do not retry blindly.";
      throw new Error(`${message} ${retryWarning}`);
    }
    throw error;
  }
}

const uxpDomIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  .describe("Positive numeric InDesign DOM ID returned by an indesign_uxp_inspect_document result");

const uxpTextSchema = z.string().max(50000).describe("Text content; maximum 50,000 characters");

const uxpTimeoutSchema = z.number().int().min(1000).max(MAX_UXP_COMMAND_TIMEOUT_MS).optional()
  .describe("Optional wait in milliseconds; defaults to 30,000 and is limited to 1,000–120,000");

const uxpBoundsSchema = z.tuple([
  z.number().min(-200000).max(200000),
  z.number().min(-200000).max(200000),
  z.number().min(-200000).max(200000),
  z.number().min(-200000).max(200000),
]).describe("[top, left, bottom, right] in points, relative to InDesign's current ruler zero point");

function validateUxpBounds(bounds) {
  const [top, left, bottom, right] = bounds;
  if (bottom <= top || right <= left) {
    throw new Error("The bottom coordinate must be below top, and right must be greater than left.");
  }
}

async function runBridge(script, { connectExistingOnly = false } = {}) {
  requireWindows();
  const payload = Buffer.from(JSON.stringify({ script, connectExistingOnly }), "utf8").toString("base64");
  if (payload.length > MAX_BRIDGE_PAYLOAD) {
    throw new Error("İstek çok büyük. Metni kısaltıp yeniden deneyin.");
  }

  return await new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(
      POWERSHELL,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        BRIDGE,
        "-PayloadBase64",
        payload,
      ],
      { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", error => reject(new Error("PowerShell başlatılamadı: " + error.message)));
    child.on("close", code => {
      if (code !== 0) {
        const errorLine = stdout.trim();
        if (errorLine.startsWith("MCP_ERROR:")) {
          const message = Buffer.from(errorLine.slice("MCP_ERROR:".length), "base64").toString("utf8");
          reject(new Error(message || "InDesign işlemi başarısız oldu."));
          return;
        }
        const detail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join("\n");
        reject(new Error(detail || ("PowerShell köprüsü " + code + " koduyla kapandı.")));
        return;
      }
      try {
        const raw = Buffer.from(stdout.trim(), "base64").toString("utf8");
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("InDesign yanıtı okunamadı. InDesign sürümünü ve COM bağlantısını kontrol edin."));
      }
    });
  });
}

function register(server, name, config, handler) {
  server.registerTool(name, config, async args => {
    try {
      return textResult(await handler(args));
    } catch (error) {
      return toolError(error);
    }
  });
}

function documentStatusScript() {
  return makeScript({}, [
    "var docs = [];",
    "for (var i = 0; i < app.documents.length; i++) {",
    "  var doc = app.documents.item(i);",
    "  var savedPath = null;",
    "  try { if (doc.saved) savedPath = String(doc.fullName.fsName); } catch (e) {}",
    "  docs.push({index:i, name:String(doc.name), saved:Boolean(doc.saved), path:savedPath, pages:doc.pages.length});",
    "}",
    "return {application:String(app.name), version:String(app.version), documentCount:app.documents.length, documents:docs};",
  ].join("\n"));
}

function activeDocumentStatusScript() {
  return makeScript({}, [
    "var activeDocument = null;",
    "if (app.documents.length > 0) {",
    "  var doc = app.activeDocument;",
    "  activeDocument = {name:String(doc.name), saved:Boolean(doc.saved), pages:doc.pages.length};",
    "}",
    "return {application:String(app.name), version:String(app.version), documentCount:app.documents.length, activeDocument:activeDocument};",
  ].join("\n"));
}

function trustedScriptExecutionScript(filePath, relativePath) {
  return makeScript({ filePath, relativePath }, [
    "var scriptFile = new File(args.filePath);",
    "if (!scriptFile.exists) throw new Error('The trusted JSX file no longer exists.');",
    "$.evalFile(scriptFile);",
    "return {executed:true, scriptPath:args.relativePath};",
  ].join("\n"));
}

async function runTrustedScript(filePath, relativePath) {
  return callInDesign(trustedScriptExecutionScript(filePath, relativePath), { connectExistingOnly: true });
}

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/).describe("Altı haneli RGB renk kodu, ör. #245B4A");
const layoutBoundsSchema = z.tuple([
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
]).describe("[üst, sol, alt, sağ] punto; sayfanın sol üstünden ölçülür");

const layoutTextSchema = z.object({
  type: z.literal("text"),
  bounds_pt: layoutBoundsSchema,
  text: z.string().max(5000),
  font_size_pt: z.number().min(4).max(500).optional(),
  color: hexColorSchema.optional(),
  align: z.enum(["left", "center", "right"]).optional(),
});

const layoutShapeSchema = z.object({
  type: z.enum(["rectangle", "ellipse"]),
  bounds_pt: layoutBoundsSchema,
  fill: hexColorSchema,
  stroke: hexColorSchema.optional(),
  stroke_width_pt: z.number().min(0).max(72).optional(),
});

const layoutImageSchema = z.object({
  type: z.literal("image"),
  bounds_pt: layoutBoundsSchema,
  path: z.string().trim().min(1).describe("Görselin tam Windows dosya yolu"),
});

const layoutElementSchema = z.discriminatedUnion("type", [
  layoutTextSchema,
  layoutShapeSchema,
  layoutImageSchema,
]);

const layoutPageSchema = z.object({
  background: hexColorSchema.optional(),
  elements: z.array(layoutElementSchema).max(30).default([]),
});

async function prepareLayoutPages(args) {
  const prepared = [];
  let totalElements = 0;
  let totalTextLength = 0;
  let imageCount = 0;

  for (let pageIndex = 0; pageIndex < args.pages.length; pageIndex++) {
    const sourcePage = args.pages[pageIndex];
    const elements = [];
    for (const element of sourcePage.elements) {
      totalElements++;
      const bounds = element.bounds_pt;
      if (bounds[2] <= bounds[0] || bounds[3] <= bounds[1]) {
        throw new Error("Sayfa " + (pageIndex + 1) + ": her öğenin altı üstünden ve sağı solundan büyük olmalı.");
      }
      if (bounds[2] > args.height_pt || bounds[3] > args.width_pt) {
        throw new Error("Sayfa " + (pageIndex + 1) + ": bir öğe sayfa sınırının dışına taşıyor.");
      }
      if (element.type === "text") totalTextLength += element.text.length;
      if (element.type === "image") {
        imageCount++;
        const imagePath = await existingFile(element.path, "Görsel");
        elements.push({ ...element, path: imagePath });
      } else {
        elements.push(element);
      }
    }
    prepared.push({ ...sourcePage, elements });
  }

  if (totalElements > 120) throw new Error("Tek tasarımda en fazla 120 öğe kullanılabilir.");
  if (totalTextLength > 5000) throw new Error("Tek tasarımdaki toplam metin 5.000 karakteri aşamaz.");
  if (imageCount > 12) throw new Error("Tek tasarımda en fazla 12 görsel kullanılabilir.");
  return prepared;
}

async function pathExists(filePath, label) {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error(label + " yolu bir dosya değil: " + filePath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}
function createServer() {
  const server = new McpServer({ name: "indesign-mcp", version: VERSION });

  register(server, "indesign_create_layout", {
    description: "Tek bir çağrıda en fazla 20 sayfalı tasarım oluşturur; renkli arka planlar, dikdörtgen/oval şekiller, biçimlendirilmiş metin ve yerel görseller ekler; yeni .indd dosyasına kaydeder ve isteğe bağlı PDF dışa aktarır.",
    inputSchema: z.object({
      width_pt: z.number().min(36).max(15552).default(595).describe("Sayfa genişliği punto; varsayılan A4"),
      height_pt: z.number().min(36).max(15552).default(842).describe("Sayfa yüksekliği punto; varsayılan A4"),
      facing_pages: z.boolean().default(false),
      pages: z.array(layoutPageSchema).min(1).max(20).describe("Her sayfa için arka plan ve sıralı öğeler"),
      output_indd: z.string().trim().min(1).describe("Yeni .indd dosyasının tam Windows yolu"),
      output_pdf: z.string().trim().min(1).optional().describe("İsteğe bağlı PDF çıktısının tam Windows yolu"),
      overwrite_pdf: z.boolean().default(false).describe("Mevcut PDF'yi değiştirmek için açıkça true yapın"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async args => {
    const inddPath = await outputFile(args.output_indd, "INDD yolu");
    if (path.win32.extname(inddPath).toLowerCase() !== ".indd") {
      throw new Error("Çıktı InDesign dosyası .indd uzantısıyla bitmeli.");
    }
    if (await pathExists(inddPath, "INDD")) {
      throw new Error("Bu .indd dosyası zaten var; üzerine yazma engellendi. Yeni bir dosya adı seçin.");
    }

    let pdfPath = null;
    if (args.output_pdf) {
      pdfPath = await outputFile(args.output_pdf, "PDF yolu");
      if (path.win32.extname(pdfPath).toLowerCase() !== ".pdf") {
        throw new Error("PDF yolu .pdf uzantısıyla bitmeli.");
      }
      const pdfExists = await pathExists(pdfPath, "PDF");
      if (pdfExists && !args.overwrite_pdf) {
        throw new Error("Bu PDF zaten var. Üzerine yazmak için overwrite_pdf=true verin.");
      }
    } else if (args.overwrite_pdf) {
      throw new Error("overwrite_pdf yalnızca output_pdf verildiğinde kullanılabilir.");
    }

    const pages = await prepareLayoutPages(args);
    const script = makeScript({
      widthPt: args.width_pt,
      heightPt: args.height_pt,
      facingPages: args.facing_pages,
      pages,
      outputIndd: inddPath,
      outputPdf: pdfPath,
      overwritePdf: args.overwrite_pdf,
    }, [
      "function colorFor(doc, hex) {",
      "  var clean = String(hex).replace('#', '').toUpperCase();",
      "  var name = 'MCP_' + clean;",
      "  var swatch = doc.colors.itemByName(name);",
      "  if (swatch.isValid) return swatch;",
      "  var rgb = [parseInt(clean.substring(0,2),16), parseInt(clean.substring(2,4),16), parseInt(clean.substring(4,6),16)];",
      "  return doc.colors.add({name:name, model:ColorModel.PROCESS, space:ColorSpace.RGB, colorValue:rgb});",
      "}",
      "function pageBounds(page, bounds) {",
      "  var pageRect = page.bounds;",
      "  return [pageRect[0] + bounds[0], pageRect[1] + bounds[1], pageRect[0] + bounds[2], pageRect[1] + bounds[3]];",
      "}",
      "var inddFile = new File(args.outputIndd);",
      "if (inddFile.exists) throw new Error('Bu .indd dosyası zaten var; üzerine yazma engellendi.');",
      "var pdfFile = args.outputPdf ? new File(args.outputPdf) : null;",
      "if (pdfFile && pdfFile.exists && !args.overwritePdf) throw new Error('PDF zaten var; overwrite_pdf=true gerekli.');",
      "var doc = app.documents.add();",
      "try {",
      "  doc.documentPreferences.pageWidth = String(args.widthPt) + ' pt';",
      "  doc.documentPreferences.pageHeight = String(args.heightPt) + ' pt';",
      "  doc.documentPreferences.facingPages = Boolean(args.facingPages);",
      "  doc.viewPreferences.horizontalMeasurementUnits = MeasurementUnits.POINTS;",
      "  doc.viewPreferences.verticalMeasurementUnits = MeasurementUnits.POINTS;",
      "  doc.viewPreferences.rulerOrigin = RulerOrigin.PAGE_ORIGIN;",
      "  while (doc.pages.length < args.pages.length) doc.pages.add();",
      "  while (doc.pages.length > args.pages.length) doc.pages.item(doc.pages.length - 1).remove();",
      "  var noneSwatch = doc.swatches.itemByName('None');",
      "  var createdCounts = [];",
      "  var placedImages = [];",
      "  for (var p = 0; p < args.pages.length; p++) {",
      "    var page = doc.pages.item(p);",
      "    var pageSpec = args.pages[p];",
      "    var createdOnPage = 0;",
      "    if (pageSpec.background) {",
      "      var background = page.rectangles.add();",
      "      background.geometricBounds = page.bounds;",
      "      background.fillColor = colorFor(doc, pageSpec.background);",
      "      background.strokeColor = noneSwatch;",
      "      background.strokeWeight = 0;",
      "      createdOnPage++;",
      "    }",
      "    for (var e = 0; e < pageSpec.elements.length; e++) {",
      "      var element = pageSpec.elements[e];",
      "      if (element.type === 'text') {",
      "        var frame = page.textFrames.add();",
      "        frame.geometricBounds = pageBounds(page, element.bounds_pt);",
      "        frame.contents = element.text;",
      "        frame.strokeColor = noneSwatch;",
      "        frame.strokeWeight = 0;",
      "        var textRange = frame.parentStory.texts.item(0);",
      "        textRange.pointSize = element.font_size_pt || 12;",
      "        if (element.color) textRange.fillColor = colorFor(doc, element.color);",
      "        var align = element.align || 'left';",
      "        var justification = align === 'center' ? Justification.CENTER_ALIGN : (align === 'right' ? Justification.RIGHT_ALIGN : Justification.LEFT_ALIGN);",
      "        frame.parentStory.paragraphs.everyItem().justification = justification;",
      "      } else if (element.type === 'rectangle' || element.type === 'ellipse') {",
      "        var shape = element.type === 'ellipse' ? page.ovals.add() : page.rectangles.add();",
      "        shape.geometricBounds = pageBounds(page, element.bounds_pt);",
      "        shape.fillColor = colorFor(doc, element.fill);",
      "        if (element.stroke) {",
      "          shape.strokeColor = colorFor(doc, element.stroke);",
      "          shape.strokeWeight = element.stroke_width_pt === undefined ? 1 : element.stroke_width_pt;",
      "        } else {",
      "          shape.strokeColor = noneSwatch;",
      "          shape.strokeWeight = 0;",
      "        }",
      "      } else if (element.type === 'image') {",
      "        var imageFrame = page.rectangles.add();",
      "        imageFrame.geometricBounds = pageBounds(page, element.bounds_pt);",
      "        imageFrame.strokeColor = noneSwatch;",
      "        imageFrame.strokeWeight = 0;",
      "        imageFrame.place(new File(element.path), false);",
      "        imageFrame.fit(FitOptions.PROPORTIONALLY);",
      "        imageFrame.fit(FitOptions.CENTER_CONTENT);",
      "        placedImages.push(String(new File(element.path).fsName));",
      "      }",
      "      createdOnPage++;",
      "    }",
      "    createdCounts.push(createdOnPage);",
      "  }",
      "  doc.save(inddFile);",
      "} catch (layoutError) {",
      "  try { if (doc && doc.isValid && !doc.saved) doc.close(SaveOptions.NO); } catch (closeError) {}",
      "  throw new Error('Tasarım oluşturulamadı; kaydedilmemiş belge kapatıldı. Ayrıntı: ' + String(layoutError.message || layoutError));",
      "}",
      "if (pdfFile) {",
      "  try {",
      "    if (pdfFile.exists && !args.overwritePdf) throw new Error('PDF zaten var; overwrite_pdf=true gerekli.');",
      "    doc.exportFile(ExportFormat.PDF_TYPE, pdfFile, false);",
      "  } catch (pdfError) {",
      "    throw new Error('INDD kaydedildi: ' + inddFile.fsName + '. PDF dışa aktarma başarısız: ' + String(pdfError.message || pdfError));",
      "  }",
      "}",
      "return {saved:true, indesignPath:String(inddFile.fsName), pdfPath:pdfFile ? String(pdfFile.fsName) : null, pages:args.pages.length, elementsPerPage:createdCounts, imagePaths:placedImages};",
    ].join("\n"));
    return callInDesign(script);
  });
  register(server, "indesign_status", {
    description: "Açık InDesign uygulamasının sürümünü ve açık belgelerini gösterir. Yalnızca zaten çalışan InDesign'a bağlanır.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true },
  }, async () => callInDesign(documentStatusScript()));

  register(server, "indesign_uxp_status", {
    description: "Reports whether the opt-in local UXP bridge is configured, listening, and connected to a loaded InDesign panel, then reads active-document metadata through UXP when the panel is online. This tool does not use COM or launch InDesign.",
    inputSchema: z.object({ timeout_ms: uxpTimeoutSchema }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async args => {
    const state = uxpPanelReadyState();
    if (!state.apiEnabled) {
      return { ...state, panelConnected: false, indesign: null, error: "UXP tools are disabled. Set INDESIGN_PANEL_HTTP_ENABLED=true and restart the MCP server." };
    }
    if (!state.apiListening) {
      return { ...state, panelConnected: false, indesign: null, error: "The local UXP panel API is unavailable. Check the MCP server log for a port or startup error." };
    }
    if (!state.pollerConnected) {
      return { ...state, panelConnected: false, indesign: null, error: "No UXP panel poller is connected. Load the InDesign MCP panel in InDesign." };
    }
    try {
      const indesign = await callUxp("status", {}, { timeoutMs: args.timeout_ms });
      return { ...state, panelConnected: true, indesign };
    } catch (error) {
      return { ...state, panelConnected: false, indesign: null, error: error instanceof Error ? error.message : String(error) };
    }
  });

  register(server, "indesign_uxp_inspect_document", {
    description: "Reads document metadata, pages, and text-frame metadata (including locked and overflow states) through the loaded UXP panel. Omitting document_id inspects the active document. Returns DOM IDs for explicit later frame operations.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.optional().describe("Optional positive numeric Document.id; omit to inspect the active document"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async args => callUxp("inspect_document", args.document_id === undefined ? {} : { documentId: args.document_id }, { timeoutMs: args.timeout_ms }));

  register(server, "indesign_uxp_read_text_frame", {
    description: "Reads the text in one explicitly identified text frame through UXP. Use IDs returned by indesign_uxp_inspect_document; text is capped at 50,000 characters and may be marked truncated.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      text_frame_id: uxpDomIdSchema.describe("Positive numeric TextFrame.id from the inspection result"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async args => callUxp("read_text_frame", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
  }, { timeoutMs: args.timeout_ms }));

  register(server, "indesign_uxp_set_text_frame", {
    description: "Replaces the entire contents of one explicitly identified text frame through UXP. The frame must not be locked; this modifies the document and can affect its saved state. Use IDs returned by inspection. After a timeout, the panel may still have completed the write; inspect the frame before retrying and do not retry blindly.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      text_frame_id: uxpDomIdSchema.describe("Positive numeric TextFrame.id from the inspection result"),
      text: uxpTextSchema,
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async args => callUxp("set_text_frame", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
    text: args.text,
  }, { timeoutMs: args.timeout_ms, mutating: true }));

  register(server, "indesign_uxp_create_text_frame", {
    description: "Creates a text frame on one explicitly identified page in one explicitly identified document through UXP. Coordinates are passed directly as point-valued [top, left, bottom, right] bounds and use InDesign's current ruler zero point; verify placement in InDesign because this UXP path has not been host-verified. After a timeout, the frame may still have been created; inspect before retrying and do not retry blindly.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      page_id: uxpDomIdSchema.describe("Positive numeric Page.id from the inspection result"),
      bounds_pt: uxpBoundsSchema,
      text: uxpTextSchema,
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async args => {
    validateUxpBounds(args.bounds_pt);
    return callUxp("create_text_frame", {
      documentId: args.document_id,
      pageId: args.page_id,
      boundsPt: args.bounds_pt,
      text: args.text,
    }, { timeoutMs: args.timeout_ms, mutating: true });
  });

  register(server, "indesign_uxp_list_paragraph_styles", {
    description: "Lists paragraph styles in one explicitly identified document, including their group paths and numeric IDs. Use this before applying a style. Read-only and may return a truncated catalog.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async args => callUxp("list_paragraph_styles", {
    documentId: args.document_id,
  }, { timeoutMs: args.timeout_ms }));

  register(server, "indesign_uxp_apply_paragraph_style", {
    description: "Applies one paragraph style from the explicitly identified document to all paragraphs in an explicitly identified text frame, or to one zero-based paragraph when paragraph_index is supplied. Formatting overrides are preserved. This changes the document. After a timeout, the style may still have been applied; inspect before retrying and do not retry blindly.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      text_frame_id: uxpDomIdSchema.describe("Positive numeric TextFrame.id from the inspection result"),
      paragraph_style_id: uxpDomIdSchema.describe("Positive numeric ParagraphStyle.id from indesign_uxp_list_paragraph_styles"),
      paragraph_index: z.number().int().min(0).optional().describe("Optional zero-based paragraph index within the frame; omit to apply to every paragraph"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async args => callUxp("apply_paragraph_style", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
    paragraphStyleId: args.paragraph_style_id,
    ...(args.paragraph_index === undefined ? {} : { paragraphIndex: args.paragraph_index }),
  }, { timeoutMs: args.timeout_ms, mutating: true }));

  register(server, "indesign_run_trusted_script", {
    description: "Run one user-approved .jsx file beneath INDESIGN_TRUSTED_SCRIPT_DIR. Only relative paths are accepted. This executes trusted local InDesign code, which can change documents, files, and preferences; it never starts a new InDesign instance. Call only after the user explicitly approves the specific script.",
    inputSchema: z.object({
      script_path: z.string().trim().min(1).max(500).describe("Relative .jsx path beneath the configured trusted script folder; traversal and absolute paths are rejected."),
      confirm: z.boolean().describe("Set true only after the user explicitly approves running this specific JSX file."),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async args => {
    if (args.confirm !== true) throw new Error("Explicit approval is required before running the selected JSX file.");
    const filePath = await resolveTrustedJsxPath(process.env.INDESIGN_TRUSTED_SCRIPT_DIR, args.script_path);
    return runTrustedScript(filePath, args.script_path.trim());
  });

  register(server, "indesign_open_document", {
    description: "Verilen tam yoldaki InDesign belgesini açar. Belge InDesign oturumunda görünür hale gelir.",
    inputSchema: z.object({
      path: z.string().trim().min(1).describe("Açılacak dosyanın tam Windows yolu"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ path: requestedPath }) => {
    const filePath = await existingFile(requestedPath, "Belge");
    return callInDesign(makeScript({ path: filePath }, [
      "var file = new File(args.path);",
      "var doc = app.open(file, true);",
      "return {name:String(doc.name), path:String(doc.fullName.fsName), pages:doc.pages.length};",
    ].join("\n")));
  });

  register(server, "indesign_create_document", {
    description: "Yeni, kaydedilmemiş bir InDesign belgesi oluşturur ve etkinleştirir. Ölçüler punto cinsindendir; 612 × 792 punto Letter boyutudur.",
    inputSchema: z.object({
      width_pt: z.number().min(36).max(15552).default(612).describe("Sayfa genişliği, punto"),
      height_pt: z.number().min(36).max(15552).default(792).describe("Sayfa yüksekliği, punto"),
      pages: z.number().int().min(1).max(500).default(1).describe("Sayfa sayısı"),
      facing_pages: z.boolean().default(false).describe("Karşılıklı sayfalar"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async args => {
    return callInDesign(makeScript({
      widthPt: args.width_pt,
      heightPt: args.height_pt,
      pages: args.pages,
      facingPages: args.facing_pages,
    }, [
      "var doc = app.documents.add();",
      "doc.viewPreferences.horizontalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.verticalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.rulerOrigin = RulerOrigin.PAGE_ORIGIN;",
      "doc.documentPreferences.pageWidth = String(args.widthPt) + ' pt';",
      "doc.documentPreferences.pageHeight = String(args.heightPt) + ' pt';",
      "doc.documentPreferences.facingPages = Boolean(args.facingPages);",
      "while (doc.pages.length < args.pages) doc.pages.add();",
      "while (doc.pages.length > args.pages) doc.pages.item(doc.pages.length - 1).remove();",
      "return {name:String(doc.name), pages:doc.pages.length, saved:Boolean(doc.saved)};",
    ].join("\n")));
  });

  register(server, "indesign_add_text_frame", {
    description: "Etkin belgeye seçilen sayfada bir metin çerçevesi ekler. Koordinatlar sayfanın sol üst köşesine göredir ve punto cinsindendir.",
    inputSchema: z.object({
      page_index: z.number().int().min(0).default(0).describe("Sayfa sırası; ilk sayfa 0"),
      top_pt: z.number().min(0),
      left_pt: z.number().min(0),
      bottom_pt: z.number().min(1),
      right_pt: z.number().min(1),
      text: z.string().max(8000).describe("Çerçeveye yazılacak metin"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async args => {
    if (args.bottom_pt <= args.top_pt || args.right_pt <= args.left_pt) {
      throw new Error("Çerçevenin alt koordinatı üstünden, sağ koordinatı solundan büyük olmalı.");
    }
    return callInDesign(makeScript({
      pageIndex: args.page_index,
      top: args.top_pt,
      left: args.left_pt,
      bottom: args.bottom_pt,
      right: args.right_pt,
      text: args.text,
    }, [
      "if (app.documents.length === 0) throw new Error('Önce bir belge açın veya oluşturun.');",
      "var doc = app.activeDocument;",
      "doc.viewPreferences.horizontalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.verticalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.rulerOrigin = RulerOrigin.PAGE_ORIGIN;",
      "if (args.pageIndex >= doc.pages.length) throw new Error('Bu belgede istenen sayfa yok.');",
      "var page = doc.pages.item(args.pageIndex);",
      "var pageBounds = page.bounds;",
      "var pageHeight = pageBounds[2] - pageBounds[0];",
      "var pageWidth = pageBounds[3] - pageBounds[1];",
      "if (args.bottom > pageHeight || args.right > pageWidth) throw new Error('Metin çerçevesi belirtilen sayfanın dışına taşıyor.');",
      "var frame = page.textFrames.add();",
      "frame.geometricBounds = [pageBounds[0] + args.top, pageBounds[1] + args.left, pageBounds[0] + args.bottom, pageBounds[1] + args.right];",
      "frame.contents = args.text;",
      "return {pageIndex:args.pageIndex, frameId:frame.id, boundsPt:[args.top,args.left,args.bottom,args.right], textLength:String(args.text).length};",
    ].join("\n")));
  });

  register(server, "indesign_save_active_document", {
    description: "Etkin InDesign belgesini kaydeder. Yeni bir kayıt yolu verilebilir; var olan başka bir dosyanın üzerine yazılmaz.",
    inputSchema: z.object({
      path: z.string().trim().min(1).optional().describe("Yeni .indd kayıt yolu. Boş bırakılırsa mevcut dosyaya kaydeder."),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ path: requestedPath }) => {
    let filePath = null;
    if (requestedPath) {
      filePath = await outputFile(requestedPath, "Kayıt yolu");
      if (path.win32.extname(filePath).toLowerCase() !== ".indd") {
        throw new Error("InDesign belgesini .indd uzantısıyla kaydedin.");
      }
    }
    return callInDesign(makeScript({ path: filePath }, [
      "if (app.documents.length === 0) throw new Error('Kaydedilecek etkin belge yok.');",
      "var doc = app.activeDocument;",
      "if (!args.path) {",
      "  if (!doc.saved) throw new Error('Bu belge henüz kaydedilmedi. Tam bir .indd kayıt yolu verin.');",
      "  doc.save();",
      "} else {",
      "  var target = new File(args.path);",
      "  var currentPath = null;",
      "  try { if (doc.saved) currentPath = String(doc.fullName.fsName); } catch (e) {}",
      "  if (target.exists) {",
      "    if (!currentPath || currentPath.toLowerCase() !== target.fsName.toLowerCase()) throw new Error('Aynı adlı başka bir dosya var; üzerine yazma engellendi.');",
      "    doc.save();",
      "  } else {",
      "    doc.save(target);",
      "  }",
      "}",
      "return {name:String(doc.name), path:String(doc.fullName.fsName), saved:Boolean(doc.saved)};",
    ].join("\n")));
  });

  register(server, "indesign_export_pdf", {
    description: "Etkin belgeyi veya belge listesindeki numarayla belirtilen belgeyi PDF olarak dışa aktarır. Var olan dosyanın üzerine yazmak için overwrite=true gerekir.",
    inputSchema: z.object({
      path: z.string().trim().min(1).describe("Oluşturulacak .pdf dosyasının tam Windows yolu"),
      document_index: z.number().int().min(0).optional().describe("indesign_status çıktısındaki belge numarası; verilmezse etkin belge"),
      overwrite: z.boolean().default(false).describe("Hedef PDF varsa üzerine yazmaya izin ver"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async args => {
    const filePath = await outputFile(args.path, "PDF yolu");
    if (path.win32.extname(filePath).toLowerCase() !== ".pdf") {
      throw new Error("PDF dosya yolu .pdf uzantısıyla bitmeli.");
    }
    return callInDesign(makeScript({
      path: filePath,
      documentIndex: args.document_index === undefined ? null : args.document_index,
      overwrite: args.overwrite,
    }, [
      "if (app.documents.length === 0) throw new Error('Dışa aktarılacak belge yok.');",
      "var doc = args.documentIndex === null ? app.activeDocument : app.documents.item(args.documentIndex);",
      "if (!doc || !doc.isValid) throw new Error('Belge bulunamadı.');",
      "var target = new File(args.path);",
      "if (target.exists && !args.overwrite) throw new Error('PDF dosyası zaten var. Üzerine yazmak için overwrite=true kullanın.');",
      "doc.exportFile(ExportFormat.PDF_TYPE, target, false);",
      "return {name:String(doc.name), path:String(target.fsName), exported:true};",
    ].join("\n")));
  });

  return server;
}

panelHttpServer = await startOptionalPanelHttpServer({
  getStatus: async () => callInDesign(activeDocumentStatusScript(), { connectExistingOnly: true }),
  runScript: runTrustedScript,
  uxpBridgeQueue,
});
if (panelHttpServer) console.error("[panel] Local InDesign panel API listening on 127.0.0.1:4318.");

let resolveStdioShutdown;
const stdioShutdown = new Promise(resolve => { resolveStdioShutdown = resolve; });
const onStdioShutdown = () => resolveStdioShutdown();
let stdioServer;

process.stdin.once("end", onStdioShutdown);
process.stdin.once("close", onStdioShutdown);
process.stdin.once("error", onStdioShutdown);
process.once("SIGINT", onStdioShutdown);
process.once("SIGTERM", onStdioShutdown);

try {
  stdioServer = serveStdio(createServer);
  if (process.stdin.readableEnded || process.stdin.destroyed) onStdioShutdown();
  await stdioShutdown;
} finally {
  process.stdin.removeListener("end", onStdioShutdown);
  process.stdin.removeListener("close", onStdioShutdown);
  process.stdin.removeListener("error", onStdioShutdown);
  process.removeListener("SIGINT", onStdioShutdown);
  process.removeListener("SIGTERM", onStdioShutdown);
  if (stdioServer) await stdioServer.close();
  if (panelHttpServer) {
    await new Promise(resolve => panelHttpServer.close(resolve));
  }
}
