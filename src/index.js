#!/usr/bin/env node
import { stat } from "node:fs/promises";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { startOptionalPanelHttpServer } from "./panel-http.js";
import { createUxpBridgeQueue, DEFAULT_UXP_COMMAND_TIMEOUT_MS, MAX_UXP_COMMAND_TIMEOUT_MS } from "./uxp-bridge.js";
import { resolveTrustedJsxPath } from "./trusted-script-path.js";
import {
  applyParagraphStyleInputSchema,
  assertFilePrefix,
  assertFrameBounds,
  assertPlaceableImage,
  DOCUMENT_INFO_LIMITS,
  exportPageImagesInputSchema,
  findReplaceTextInputSchema,
  getDocumentInfoInputSchema,
  MAX_EXPORT_PAGES,
  pageImageFileName,
  pageImageFileNameScript,
  parsePageRange,
  parseStylePath,
  placeImageInputSchema,
  prepareFindReplace,
} from "./com-tools.js";
import {
  activeDocumentStatusScript,
  callInDesign,
  documentStatusScript,
  makeScript,
  requireWindows,
  resolveDocumentScript,
} from "./com-bridge.js";
import { createDefaultDiagnosticDeps, runDiagnostics } from "./diagnose.js";
import { VERSION } from "./version.js";
import * as z from "zod/v4";

const uxpBridgeQueue = createUxpBridgeQueue();
let panelHttpServer = null;

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function toolError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: message }] };
}

function absoluteWindowsPath(value, label) {
  requireWindows();
  const normalized = path.win32.normalize(value.trim());
  if (!path.win32.isAbsolute(normalized)) {
    throw new Error(label + " must be an absolute Windows path, for example C:\\InDesignOutput\\file.indd");
  }
  return normalized;
}

async function existingFile(value, label) {
  const normalized = absoluteWindowsPath(value, label);
  let info;
  try {
    info = await stat(normalized);
  } catch {
    throw new Error(label + " was not found: " + normalized);
  }
  if (!info.isFile()) throw new Error(label + " must be a file: " + normalized);
  return normalized;
}

async function outputFile(value, label) {
  const normalized = absoluteWindowsPath(value, label);
  try {
    const info = await stat(path.win32.dirname(normalized));
    if (!info.isDirectory()) throw new Error();
  } catch {
    throw new Error("The folder for the " + label + " was not found: " + path.win32.dirname(normalized));
  }
  return normalized;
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

async function callUxp(action, input, { timeoutMs = DEFAULT_UXP_COMMAND_TIMEOUT_MS, mutating = false, signal } = {}) {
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
    // Passing the MCP request's abort signal removes a cancelled command from
    // the queue before the panel can pick it up.
    return await uxpBridgeQueue.enqueueAndWait(action, input, { timeoutMs, signal });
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

function register(server, name, config, handler) {
  server.registerTool(name, config, async (args, ctx) => {
    try {
      return textResult(await handler(args, ctx?.mcpReq?.signal));
    } catch (error) {
      return toolError(error);
    }
  });
}

function trustedScriptExecutionScript(filePath, relativePath) {
  return makeScript({ filePath, relativePath }, [
    "var scriptFile = new File(args.filePath);",
    "if (!scriptFile.exists) throw new Error('The trusted JSX file no longer exists.');",
    "$.evalFile(scriptFile);",
    "return {executed:true, scriptPath:args.relativePath};",
  ].join("\n"));
}

async function runTrustedScript(filePath, relativePath, signal) {
  return callInDesign(trustedScriptExecutionScript(filePath, relativePath), { connectExistingOnly: true, signal });
}

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/).describe("Six-digit RGB hex color, for example #245B4A");
const layoutBoundsSchema = z.tuple([
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
  z.number().min(0).max(15552),
]).describe("[top, left, bottom, right] in points, measured from the page's top-left corner");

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
  path: z.string().trim().min(1).describe("Absolute Windows path of the image file"),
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
        throw new Error("Page " + (pageIndex + 1) + ": each element's bottom must be greater than its top, and its right greater than its left.");
      }
      if (bounds[2] > args.height_pt || bounds[3] > args.width_pt) {
        throw new Error("Page " + (pageIndex + 1) + ": an element extends beyond the page edge.");
      }
      if (element.type === "text") totalTextLength += element.text.length;
      if (element.type === "image") {
        imageCount++;
        const imagePath = await existingFile(element.path, "Image");
        elements.push({ ...element, path: imagePath });
      } else {
        elements.push(element);
      }
    }
    prepared.push({ ...sourcePage, elements });
  }

  if (totalElements > 120) throw new Error("A single layout can contain at most 120 elements.");
  if (totalTextLength > 5000) throw new Error("The total text in a single layout cannot exceed 5,000 characters.");
  if (imageCount > 12) throw new Error("A single layout can contain at most 12 images.");
  return prepared;
}

async function existingFolder(value, label) {
  let normalized = absoluteWindowsPath(value, label);
  // Drop a trailing separator ("C:\\out\\" -> "C:\\out") but keep drive roots such as "C:\\".
  while (normalized.length > path.win32.parse(normalized).root.length && /[\\/]$/.test(normalized)) {
    normalized = normalized.slice(0, -1);
  }
  let info;
  try {
    info = await stat(normalized);
  } catch {
    throw new Error(label + " was not found: " + normalized);
  }
  if (!info.isDirectory()) throw new Error(label + " must be a folder: " + normalized);
  return normalized;
}

async function pathExists(filePath, label) {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error(label + " path is not a file: " + filePath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}
function createServer() {
  const server = new McpServer({ name: "indesign-mcp", version: VERSION });

  register(server, "indesign_create_layout", {
    description: "Creates a layout of up to 20 pages in one call, with colored backgrounds, rectangles and ellipses, formatted text and local images; saves it to a new .indd file and optionally exports a PDF.",
    inputSchema: z.object({
      width_pt: z.number().min(36).max(15552).default(595).describe("Page width in points; defaults to A4"),
      height_pt: z.number().min(36).max(15552).default(842).describe("Page height in points; defaults to A4"),
      facing_pages: z.boolean().default(false),
      pages: z.array(layoutPageSchema).min(1).max(20).describe("Background and ordered elements for each page"),
      output_indd: z.string().trim().min(1).describe("Absolute Windows path of the new .indd file"),
      output_pdf: z.string().trim().min(1).optional().describe("Absolute Windows path of the optional PDF output"),
      overwrite_pdf: z.boolean().default(false).describe("Set explicitly to true to replace an existing PDF"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async (args, signal) => {
    const inddPath = await outputFile(args.output_indd, "INDD path");
    if (path.win32.extname(inddPath).toLowerCase() !== ".indd") {
      throw new Error("The output InDesign file must end with .indd.");
    }
    if (await pathExists(inddPath, "INDD")) {
      throw new Error("This .indd file already exists and will not be overwritten. Choose a new file name.");
    }

    let pdfPath = null;
    if (args.output_pdf) {
      pdfPath = await outputFile(args.output_pdf, "PDF path");
      if (path.win32.extname(pdfPath).toLowerCase() !== ".pdf") {
        throw new Error("The PDF path must end with .pdf.");
      }
      const pdfExists = await pathExists(pdfPath, "PDF");
      if (pdfExists && !args.overwrite_pdf) {
        throw new Error("This PDF already exists. Pass overwrite_pdf=true to replace it.");
      }
    } else if (args.overwrite_pdf) {
      throw new Error("overwrite_pdf can only be used together with output_pdf.");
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
      "if (inddFile.exists) throw new Error('This .indd file already exists and will not be overwritten.');",
      "var pdfFile = args.outputPdf ? new File(args.outputPdf) : null;",
      "if (pdfFile && pdfFile.exists && !args.overwritePdf) throw new Error('The PDF already exists; overwrite_pdf=true is required.');",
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
      "  throw new Error('The layout could not be created; the unsaved document was closed. Details: ' + String(layoutError.message || layoutError));",
      "}",
      "if (pdfFile) {",
      "  try {",
      "    if (pdfFile.exists && !args.overwritePdf) throw new Error('The PDF already exists; overwrite_pdf=true is required.');",
      "    doc.exportFile(ExportFormat.PDF_TYPE, pdfFile, false);",
      "  } catch (pdfError) {",
      "    throw new Error('INDD saved: ' + inddFile.fsName + '. PDF export failed: ' + String(pdfError.message || pdfError));",
      "  }",
      "}",
      "return {saved:true, indesignPath:String(inddFile.fsName), pdfPath:pdfFile ? String(pdfFile.fsName) : null, pages:args.pages.length, elementsPerPage:createdCounts, imagePaths:placedImages};",
    ].join("\n"));
    return callInDesign(script, { signal });
  });
  register(server, "indesign_status", {
    description: "Shows the running InDesign version and its open documents. Connects only to an InDesign instance that is already running.",
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async (args, signal) => callInDesign(documentStatusScript(), { connectExistingOnly: true, signal }));

  register(server, "indesign_diagnose", {
    description: "Checks whether this machine can run the InDesign tools and explains how to fix each problem: Windows, Node.js, PowerShell, the bridge scripts, InDesign's COM registration, whether InDesign is running and reachable, its version, the trusted script folder, the UXP panel API and the bridge timeout. Read-only; it never starts InDesign and works on any platform.",
    inputSchema: z.object({}).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  }, async () => runDiagnostics(createDefaultDiagnosticDeps({ panelState: async () => uxpPanelReadyState() }), { context: "mcp" }));

  register(server, "indesign_uxp_status", {
    description: "Reports whether the opt-in local UXP bridge is configured, listening, and connected to a loaded InDesign panel, then reads active-document metadata through UXP when the panel is online. This tool does not use COM or launch InDesign.",
    inputSchema: z.object({ timeout_ms: uxpTimeoutSchema }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async (args, signal) => {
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
      const indesign = await callUxp("status", {}, { timeoutMs: args.timeout_ms, signal });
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
  }, async (args, signal) => callUxp("inspect_document", args.document_id === undefined ? {} : { documentId: args.document_id }, { timeoutMs: args.timeout_ms, signal }));

  register(server, "indesign_uxp_read_text_frame", {
    description: "Reads the text in one explicitly identified text frame through UXP. Use IDs returned by indesign_uxp_inspect_document; text is capped at 50,000 characters and may be marked truncated.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      text_frame_id: uxpDomIdSchema.describe("Positive numeric TextFrame.id from the inspection result"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async (args, signal) => callUxp("read_text_frame", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
  }, { timeoutMs: args.timeout_ms, signal }));

  register(server, "indesign_uxp_set_text_frame", {
    description: "Replaces the entire contents of one explicitly identified text frame through UXP. The frame must not be locked; this modifies the document and can affect its saved state. Use IDs returned by inspection. After a timeout, the panel may still have completed the write; inspect the frame before retrying and do not retry blindly.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      text_frame_id: uxpDomIdSchema.describe("Positive numeric TextFrame.id from the inspection result"),
      text: uxpTextSchema,
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async (args, signal) => callUxp("set_text_frame", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
    text: args.text,
  }, { timeoutMs: args.timeout_ms, mutating: true, signal }));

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
  }, async (args, signal) => {
    validateUxpBounds(args.bounds_pt);
    return callUxp("create_text_frame", {
      documentId: args.document_id,
      pageId: args.page_id,
      boundsPt: args.bounds_pt,
      text: args.text,
    }, { timeoutMs: args.timeout_ms, mutating: true, signal });
  });

  register(server, "indesign_uxp_list_paragraph_styles", {
    description: "Lists paragraph styles in one explicitly identified document, including their group paths and numeric IDs. Use this before applying a style. Read-only and may return a truncated catalog.",
    inputSchema: z.object({
      document_id: uxpDomIdSchema.describe("Positive numeric Document.id from the inspection result"),
      timeout_ms: uxpTimeoutSchema,
    }).strict(),
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, async (args, signal) => callUxp("list_paragraph_styles", {
    documentId: args.document_id,
  }, { timeoutMs: args.timeout_ms, signal }));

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
  }, async (args, signal) => callUxp("apply_paragraph_style", {
    documentId: args.document_id,
    textFrameId: args.text_frame_id,
    paragraphStyleId: args.paragraph_style_id,
    ...(args.paragraph_index === undefined ? {} : { paragraphIndex: args.paragraph_index }),
  }, { timeoutMs: args.timeout_ms, mutating: true, signal }));

  register(server, "indesign_run_trusted_script", {
    description: "Run one user-approved .jsx file beneath INDESIGN_TRUSTED_SCRIPT_DIR. Only relative paths are accepted. This executes trusted local InDesign code, which can change documents, files, and preferences; it never starts a new InDesign instance. Call only after the user explicitly approves the specific script.",
    inputSchema: z.object({
      script_path: z.string().trim().min(1).max(500).describe("Relative .jsx path beneath the configured trusted script folder; traversal and absolute paths are rejected."),
      confirm: z.boolean().describe("Set true only after the user explicitly approves running this specific JSX file."),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async (args, signal) => {
    if (args.confirm !== true) throw new Error("Explicit approval is required before running the selected JSX file.");
    const filePath = await resolveTrustedJsxPath(process.env.INDESIGN_TRUSTED_SCRIPT_DIR, args.script_path);
    return runTrustedScript(filePath, args.script_path.trim(), signal);
  });

  register(server, "indesign_open_document", {
    description: "Opens the InDesign document at the given absolute path. The document becomes visible in the InDesign session.",
    inputSchema: z.object({
      path: z.string().trim().min(1).describe("Absolute Windows path of the file to open"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async ({ path: requestedPath }, signal) => {
    const filePath = await existingFile(requestedPath, "Document");
    return callInDesign(makeScript({ path: filePath }, [
      "var file = new File(args.path);",
      "var doc = app.open(file, true);",
      "return {name:String(doc.name), path:String(doc.fullName.fsName), pages:doc.pages.length};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_create_document", {
    description: "Creates and activates a new, unsaved InDesign document. Measurements are in points; 612 × 792 points is US Letter.",
    inputSchema: z.object({
      width_pt: z.number().min(36).max(15552).default(612).describe("Page width in points"),
      height_pt: z.number().min(36).max(15552).default(792).describe("Page height in points"),
      pages: z.number().int().min(1).max(500).default(1).describe("Number of pages"),
      facing_pages: z.boolean().default(false).describe("Use facing pages"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, async (args, signal) => {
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
    ].join("\n")), { signal });
  });

  register(server, "indesign_add_text_frame", {
    description: "Adds a text frame to the selected page of the active document. Coordinates are in points, relative to the page's top-left corner.",
    inputSchema: z.object({
      page_index: z.number().int().min(0).default(0).describe("Zero-based page index"),
      top_pt: z.number().min(0),
      left_pt: z.number().min(0),
      bottom_pt: z.number().min(1),
      right_pt: z.number().min(1),
      text: z.string().max(8000).describe("Text to place in the frame"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async (args, signal) => {
    if (args.bottom_pt <= args.top_pt || args.right_pt <= args.left_pt) {
      throw new Error("The frame's bottom must be greater than its top, and its right greater than its left.");
    }
    return callInDesign(makeScript({
      pageIndex: args.page_index,
      top: args.top_pt,
      left: args.left_pt,
      bottom: args.bottom_pt,
      right: args.right_pt,
      text: args.text,
    }, [
      "if (app.documents.length === 0) throw new Error('Open or create a document first.');",
      "var doc = app.activeDocument;",
      "doc.viewPreferences.horizontalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.verticalMeasurementUnits = MeasurementUnits.POINTS;",
      "doc.viewPreferences.rulerOrigin = RulerOrigin.PAGE_ORIGIN;",
      "if (args.pageIndex >= doc.pages.length) throw new Error('This document does not have the requested page.');",
      "var page = doc.pages.item(args.pageIndex);",
      "var pageBounds = page.bounds;",
      "var pageHeight = pageBounds[2] - pageBounds[0];",
      "var pageWidth = pageBounds[3] - pageBounds[1];",
      "if (args.bottom > pageHeight || args.right > pageWidth) throw new Error('The text frame extends beyond the page.');",
      "var frame = page.textFrames.add();",
      "frame.geometricBounds = [pageBounds[0] + args.top, pageBounds[1] + args.left, pageBounds[0] + args.bottom, pageBounds[1] + args.right];",
      "frame.contents = args.text;",
      "return {pageIndex:args.pageIndex, frameId:frame.id, boundsPt:[args.top,args.left,args.bottom,args.right], textLength:String(args.text).length};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_save_active_document", {
    description: "Saves the active InDesign document. A new save path may be given; another existing file is never overwritten.",
    inputSchema: z.object({
      path: z.string().trim().min(1).optional().describe("New .indd save path. When omitted, saves to the current file."),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ path: requestedPath }, signal) => {
    let filePath = null;
    if (requestedPath) {
      filePath = await outputFile(requestedPath, "Save path");
      if (path.win32.extname(filePath).toLowerCase() !== ".indd") {
        throw new Error("Save the InDesign document with the .indd extension.");
      }
    }
    return callInDesign(makeScript({ path: filePath }, [
      "if (app.documents.length === 0) throw new Error('There is no active document to save.');",
      "var doc = app.activeDocument;",
      "if (!args.path) {",
      "  if (!doc.saved) throw new Error('This document has not been saved yet. Give an absolute .indd save path.');",
      "  doc.save();",
      "} else {",
      "  var target = new File(args.path);",
      "  var currentPath = null;",
      "  try { if (doc.saved) currentPath = String(doc.fullName.fsName); } catch (e) {}",
      "  if (target.exists) {",
      "    if (!currentPath || currentPath.toLowerCase() !== target.fsName.toLowerCase()) throw new Error('Another file with this name exists and will not be overwritten.');",
      "    doc.save();",
      "  } else {",
      "    doc.save(target);",
      "  }",
      "}",
      "return {name:String(doc.name), path:String(doc.fullName.fsName), saved:Boolean(doc.saved)};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_export_pdf", {
    description: "Exports the active document, or the document with the given index from the document list, to PDF. Overwriting an existing file requires overwrite=true.",
    inputSchema: z.object({
      path: z.string().trim().min(1).describe("Absolute Windows path of the .pdf file to create"),
      document_index: z.number().int().min(0).optional().describe("Document index from indesign_status; defaults to the active document"),
      overwrite: z.boolean().default(false).describe("Allow replacing the target PDF if it exists"),
    }),
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, async (args, signal) => {
    const filePath = await outputFile(args.path, "PDF path");
    if (path.win32.extname(filePath).toLowerCase() !== ".pdf") {
      throw new Error("The PDF file path must end with .pdf.");
    }
    return callInDesign(makeScript({
      path: filePath,
      documentIndex: args.document_index === undefined ? null : args.document_index,
      overwrite: args.overwrite,
    }, [
      "if (app.documents.length === 0) throw new Error('There is no document to export.');",
      "var doc = args.documentIndex === null ? app.activeDocument : app.documents.item(args.documentIndex);",
      "if (!doc || !doc.isValid) throw new Error('Document not found.');",
      "var target = new File(args.path);",
      "if (target.exists && !args.overwrite) throw new Error('The PDF file already exists. Use overwrite=true to replace it.');",
      "doc.exportFile(ExportFormat.PDF_TYPE, target, false);",
      "return {name:String(doc.name), path:String(target.fsName), exported:true};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_place_image", {
    description: "Places a local image file (PNG, JPEG, TIFF, PSD, AI, EPS, PDF or SVG) into a new rectangle frame on one page of the active document, or of the document with the given index from indesign_status. Coordinates are in points, relative to the page's top-left corner. Returns the new frame's id and bounds.",
    inputSchema: placeImageInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, async (args, signal) => {
    assertFrameBounds(args.top_pt, args.left_pt, args.bottom_pt, args.right_pt);
    const imagePath = await existingFile(args.path, "Image");
    assertPlaceableImage(imagePath);
    return callInDesign(makeScript({
      path: imagePath,
      pageIndex: args.page_index,
      documentIndex: args.document_index === undefined ? null : args.document_index,
      top: args.top_pt,
      left: args.left_pt,
      bottom: args.bottom_pt,
      right: args.right_pt,
      fit: args.fit,
    }, [
      resolveDocumentScript,
      "if (args.pageIndex >= doc.pages.length) throw new Error('The document has ' + doc.pages.length + ' page(s); page_index ' + args.pageIndex + ' does not exist. Page indexes start at 0.');",
      // Script-level measurement units avoid changing the document's own ruler settings.
      "var previousUnit = app.scriptPreferences.measurementUnit;",
      "app.scriptPreferences.measurementUnit = MeasurementUnits.POINTS;",
      "try {",
      "  var page = doc.pages.item(args.pageIndex);",
      "  var pageBounds = page.bounds;",
      "  var pageHeight = pageBounds[2] - pageBounds[0];",
      "  var pageWidth = pageBounds[3] - pageBounds[1];",
      "  if (args.bottom > pageHeight || args.right > pageWidth) throw new Error('The image frame extends beyond the page (' + pageWidth + ' x ' + pageHeight + ' pt).');",
      "  var frame = page.rectangles.add();",
      "  try {",
      "    frame.geometricBounds = [pageBounds[0] + args.top, pageBounds[1] + args.left, pageBounds[0] + args.bottom, pageBounds[1] + args.right];",
      "    frame.strokeColor = doc.swatches.itemByName('None');",
      "    frame.strokeWeight = 0;",
      "    frame.place(new File(args.path), false);",
      "    if (args.fit === 'proportional_center') {",
      "      frame.fit(FitOptions.PROPORTIONALLY);",
      "      frame.fit(FitOptions.CENTER_CONTENT);",
      "    } else if (args.fit === 'fill_proportional') {",
      "      frame.fit(FitOptions.FILL_PROPORTIONALLY);",
      "      frame.fit(FitOptions.CENTER_CONTENT);",
      "    }",
      "  } catch (placeError) {",
      "    try { frame.remove(); } catch (removeError) {}",
      "    throw new Error('The image could not be placed; the empty frame was removed. Details: ' + String(placeError.message || placeError));",
      "  }",
      "  return {documentName:String(doc.name), pageIndex:args.pageIndex, frameId:Number(frame.id), boundsPt:[args.top,args.left,args.bottom,args.right], fit:args.fit, imagePath:args.path};",
      "} finally {",
      "  app.scriptPreferences.measurementUnit = previousUnit;",
      "}",
    ].join("\n")), { signal });
  });

  register(server, "indesign_export_page_images", {
    description: "Exports pages of the active document, or of the document with the given index from indesign_status, as PNG or JPEG images into an existing folder. Each page becomes <prefix>_NNN.png or .jpg, numbered by its 1-based position in the document. Existing files are never replaced unless overwrite=true. InDesign's own PNG/JPEG export preferences are restored afterwards.",
    inputSchema: exportPageImagesInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async (args, signal) => {
    const folder = await existingFolder(args.folder, "Output folder");
    const prefix = assertFilePrefix(args.prefix);
    if (args.jpeg_quality !== undefined && args.format !== "jpeg") {
      throw new Error("jpeg_quality can only be used with format jpeg.");
    }
    const pages = parsePageRange(args.pages);
    const folderPrefix = folder.endsWith("\\") ? folder : folder + "\\";
    if (pages && !args.overwrite) {
      // Fail before contacting InDesign when the targets are already known.
      for (const pageNumber of pages) {
        const target = folderPrefix + pageImageFileName(prefix, pageNumber, args.format);
        if (await pathExists(target, "Export target")) {
          throw new Error("The file " + target + " already exists. Pass overwrite=true to replace existing files.");
        }
      }
    }
    return callInDesign(makeScript({
      folder: folderPrefix,
      prefix,
      format: args.format,
      pages,
      resolution: args.resolution_ppi,
      jpegQuality: args.jpeg_quality || "high",
      documentIndex: args.document_index === undefined ? null : args.document_index,
      overwrite: args.overwrite,
      maxPages: MAX_EXPORT_PAGES,
    }, [
      pageImageFileNameScript,
      resolveDocumentScript,
      "var total = doc.pages.length;",
      "var numbers = [];",
      "if (args.pages === null) {",
      "  for (var n = 1; n <= total; n++) numbers.push(n);",
      "} else {",
      "  for (var r = 0; r < args.pages.length; r++) {",
      "    if (args.pages[r] > total) throw new Error('Page ' + args.pages[r] + ' does not exist; the document has ' + total + ' page(s).');",
      "    numbers.push(args.pages[r]);",
      "  }",
      "}",
      "if (numbers.length === 0) throw new Error('The document has no pages to export.');",
      "if (numbers.length > args.maxPages) throw new Error('At most ' + args.maxPages + ' pages can be exported in one call; pass a page range.');",
      // Page names drive pageString. When names repeat (several sections),
      // fall back to InDesign's absolute numbering with a leading '+'.
      "var seenNames = {};",
      "var uniqueNames = true;",
      "for (var s = 0; s < total; s++) {",
      "  var key = 'k' + String(doc.pages.item(s).name);",
      "  if (seenNames[key] === true) uniqueNames = false;",
      "  seenNames[key] = true;",
      "}",
      "var targets = [];",
      "var conflicts = [];",
      "for (var t = 0; t < numbers.length; t++) {",
      "  var targetPath = args.folder + pageImageFileName(args.prefix, numbers[t], args.format);",
      "  var targetFile = new File(targetPath);",
      "  if (targetFile.exists && !args.overwrite) conflicts.push(targetPath);",
      "  targets.push({number:numbers[t], path:targetPath, file:targetFile});",
      "}",
      "if (conflicts.length > 0) throw new Error(conflicts.length + ' target file(s) already exist, for example ' + conflicts[0] + '. Pass overwrite=true to replace existing files.');",
      "var png = args.format === 'png';",
      "var prefs = png ? app.pngExportPreferences : app.jpegExportPreferences;",
      "var saved = {resolution:prefs.exportResolution, spread:prefs.exportingSpread, pageString:prefs.pageString,",
      "  range:png ? prefs.pngExportRange : prefs.jpegExportRange, quality:png ? null : prefs.jpegQuality};",
      "var written = [];",
      "var exportError = null;",
      "var notRestored = [];",
      "try {",
      "  prefs.exportResolution = args.resolution;",
      "  prefs.exportingSpread = false;",
      "  if (png) {",
      "    prefs.pngExportRange = PNGExportRangeEnum.EXPORT_RANGE;",
      "  } else {",
      "    prefs.jpegExportRange = ExportRangeOrAllPages.EXPORT_RANGE;",
      "    var qualities = {low:JPEGOptionsQuality.LOW, medium:JPEGOptionsQuality.MEDIUM, high:JPEGOptionsQuality.HIGH, maximum:JPEGOptionsQuality.MAXIMUM};",
      "    prefs.jpegQuality = qualities[args.jpegQuality];",
      "  }",
      "  for (var x = 0; x < targets.length; x++) {",
      "    var target = targets[x];",
      "    prefs.pageString = uniqueNames ? String(doc.pages.item(target.number - 1).name) : '+' + target.number;",
      "    doc.exportFile(png ? ExportFormat.PNG_FORMAT : ExportFormat.JPG, target.file, false);",
      "    written.push(target.path);",
      "  }",
      "} catch (error) {",
      "  exportError = error;",
      "} finally {",
      // Restore pageString while the range is still EXPORT_RANGE, then the range.
      "  try { prefs.pageString = saved.pageString; } catch (e1) { notRestored.push('pageString'); }",
      "  try { if (png) prefs.pngExportRange = saved.range; else prefs.jpegExportRange = saved.range; } catch (e2) { notRestored.push('export range'); }",
      "  try { prefs.exportResolution = saved.resolution; } catch (e3) { notRestored.push('exportResolution'); }",
      "  try { prefs.exportingSpread = saved.spread; } catch (e4) { notRestored.push('exportingSpread'); }",
      "  if (!png) { try { prefs.jpegQuality = saved.quality; } catch (e5) { notRestored.push('jpegQuality'); } }",
      "}",
      "var restoreNote = notRestored.length > 0 ? 'These export preferences could not be restored: ' + notRestored.join(', ') + '.' : null;",
      "if (exportError) {",
      "  var done = written.length > 0 ? 'Wrote ' + written.length + ' file(s) before the failure: ' + written.join(', ') + '. ' : 'No file was written. ';",
      "  throw new Error('Page image export failed. ' + done + 'Details: ' + String(exportError.message || exportError) + (restoreNote ? ' ' + restoreNote : ''));",
      "}",
      "return {documentName:String(doc.name), format:args.format, resolutionPpi:args.resolution, pages:numbers, files:written, preferencesRestored:notRestored.length === 0, warning:restoreNote};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_apply_paragraph_style", {
    description: "Applies an existing paragraph style to every paragraph of one text frame in the active document, using COM. Identify the frame by its id (for example frameId from indesign_add_text_frame) and the style by name or by a \"Group/Style\" path. Local overrides are kept unless clear_overrides=true. Never creates styles; fails if the style or frame does not exist or the frame is locked.",
    inputSchema: applyParagraphStyleInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async (args, signal) => {
    const styleSegments = parseStylePath(args.style);
    return callInDesign(makeScript({
      frameId: args.frame_id,
      stylePath: args.style,
      styleSegments,
      clearOverrides: args.clear_overrides,
    }, [
      "if (app.documents.length === 0) throw new Error('There is no active document.');",
      "var doc = app.activeDocument;",
      "var frame = doc.textFrames.itemByID(args.frameId);",
      "if (!frame.isValid) {",
      // Frames inside groups or anchored in text are not in doc.textFrames.
      "  frame = null;",
      "  var items = doc.allPageItems;",
      "  for (var i = 0; i < items.length; i++) {",
      "    if (Number(items[i].id) === args.frameId) {",
      "      if (String(items[i].constructor.name) !== 'TextFrame') throw new Error('Page item ' + args.frameId + ' is not a text frame.');",
      "      frame = items[i];",
      "      break;",
      "    }",
      "  }",
      "}",
      "if (!frame) throw new Error('No text frame with id ' + args.frameId + ' was found in the active document.');",
      "if (frame.locked === true) throw new Error('Text frame ' + args.frameId + ' is locked. Unlock it in InDesign first.');",
      "var segments = args.styleSegments;",
      "var style = null;",
      "if (segments.length === 1) {",
      "  style = doc.paragraphStyles.itemByName(segments[0]);",
      "  if (!style.isValid) {",
      // Fall back to a unique match anywhere in the style groups.
      "    style = null;",
      "    var matches = [];",
      "    var allStyles = doc.allParagraphStyles;",
      "    for (var a = 0; a < allStyles.length; a++) {",
      "      if (String(allStyles[a].name) === segments[0]) matches.push(allStyles[a]);",
      "    }",
      "    if (matches.length > 1) throw new Error('More than one paragraph style is named \"' + segments[0] + '\". Give its group path, for example \"Group/' + segments[0] + '\".');",
      "    if (matches.length === 1) style = matches[0];",
      "  }",
      "} else {",
      "  var container = doc;",
      "  for (var g = 0; g < segments.length - 1; g++) {",
      "    var group = container.paragraphStyleGroups.itemByName(segments[g]);",
      "    if (!group.isValid) throw new Error('Paragraph style group \"' + segments.slice(0, g + 1).join('/') + '\" was not found in the active document.');",
      "    container = group;",
      "  }",
      "  style = container.paragraphStyles.itemByName(segments[segments.length - 1]);",
      "  if (!style.isValid) style = null;",
      "}",
      "if (!style) throw new Error('Paragraph style \"' + args.stylePath + '\" was not found in the active document. This tool never creates styles.');",
      "var paragraphCount = frame.paragraphs.length;",
      "if (paragraphCount > 0) {",
      "  frame.paragraphs.everyItem().applyParagraphStyle(style, args.clearOverrides);",
      "} else {",
      "  frame.insertionPoints.item(0).applyParagraphStyle(style, args.clearOverrides);",
      "}",
      "return {frameId:args.frameId, style:String(style.name), stylePath:args.stylePath, paragraphCount:paragraphCount, clearedOverrides:args.clearOverrides};",
    ].join("\n")), { signal });
  });

  register(server, "indesign_get_document_info", {
    description: "Reads a summary of the active document, or of the document with the given index from indesign_status: name, saved and modified state, page count, page size in points, facing pages, text frames (id, page index, bounds in points relative to the page's top-left corner, the first 80 characters, overflow and lock state), placed graphics and their link status, paragraph and character style paths, and fonts used. Lists are capped and marked truncated. Read-only; connects only to a running InDesign.",
    inputSchema: getDocumentInfoInputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  }, async (args, signal) => callInDesign(makeScript({
    documentIndex: args.document_index === undefined ? null : args.document_index,
    limits: DOCUMENT_INFO_LIMITS,
  }, [
    "function round(value) { return Math.round(Number(value) * 1000) / 1000; }",
    "function preview(value, max) {",
    "  var text = String(value).replace(/\\r/g, '\\n');",
    "  return text.length > max ? text.substring(0, max) : text;",
    "}",
    "function enumName(value, names, enumeration) {",
    "  for (var n = 0; n < names.length; n++) {",
    "    try { if (value == enumeration[names[n]]) return names[n]; } catch (e) {}",
    "  }",
    "  return String(value);",
    "}",
    "function placement(item) {",
    "  var result = {pageIndex:null, onMasterPage:false, onPasteboard:true, boundsPt:null};",
    "  var page = null;",
    "  try { page = item.parentPage; } catch (e1) { page = null; }",
    "  var bounds = item.geometricBounds;",
    "  if (page && page.isValid) {",
    "    result.onPasteboard = false;",
    "    var masterPage = false;",
    "    try { masterPage = String(page.parent.constructor.name) === 'MasterSpread'; } catch (e2) {}",
    "    result.onMasterPage = masterPage;",
    "    if (!masterPage) { try { result.pageIndex = Number(page.documentOffset); } catch (e3) {} }",
    "    var pageBounds = page.bounds;",
    "    result.boundsPt = [round(bounds[0] - pageBounds[0]), round(bounds[1] - pageBounds[1]), round(bounds[2] - pageBounds[0]), round(bounds[3] - pageBounds[1])];",
    "  } else {",
    "    result.boundsPt = [round(bounds[0]), round(bounds[1]), round(bounds[2]), round(bounds[3])];",
    "  }",
    "  return result;",
    "}",
    "function stylePath(style, groupType) {",
    "  var parts = [String(style.name)];",
    "  var parent = style.parent;",
    "  for (var depth = 0; depth < 20 && parent; depth++) {",
    "    if (String(parent.constructor.name) !== groupType) break;",
    "    parts.unshift(String(parent.name));",
    "    parent = parent.parent;",
    "  }",
    "  return parts.join('/');",
    "}",
    "function styleList(styles, groupType, limit) {",
    "  var names = [];",
    "  for (var s = 0; s < styles.length && names.length < limit; s++) names.push(stylePath(styles[s], groupType));",
    "  return {total:styles.length, truncated:styles.length > limit, names:names};",
    "}",
    resolveDocumentScript,
    "var limits = args.limits;",
    "var previousUnit = app.scriptPreferences.measurementUnit;",
    "app.scriptPreferences.measurementUnit = MeasurementUnits.POINTS;",
    "try {",
    "  var docPath = null;",
    "  try { if (doc.saved) docPath = String(doc.fullName.fsName); } catch (e4) {}",
    "  var isActive = false;",
    "  try {",
    "    var active = app.activeDocument;",
    "    var activePath = null;",
    "    try { if (active.saved) activePath = String(active.fullName.fsName); } catch (e5) {}",
    "    isActive = String(active.name) === String(doc.name) && activePath === docPath;",
    "  } catch (e6) {}",
    "  var frames = [];",
    "  var frameTotal = 0;",
    "  var allItems = doc.allPageItems;",
    "  for (var i = 0; i < allItems.length; i++) {",
    "    var item = allItems[i];",
    "    if (String(item.constructor.name) !== 'TextFrame') continue;",
    "    frameTotal++;",
    "    if (frames.length >= limits.textFrames) continue;",
    "    var where = placement(item);",
    "    var layerLocked = false;",
    "    try { layerLocked = Boolean(item.itemLayer.locked); } catch (e7) {}",
    "    frames.push({id:Number(item.id), pageIndex:where.pageIndex, onMasterPage:where.onMasterPage, onPasteboard:where.onPasteboard,",
    "      boundsPt:where.boundsPt, textPreview:preview(item.contents, limits.textPreviewChars), textLength:String(item.contents).length,",
    "      overflows:Boolean(item.overflows), locked:Boolean(item.locked), layerLocked:layerLocked});",
    "  }",
    "  var graphics = [];",
    "  var allGraphics = doc.allGraphics;",
    "  var linkStatuses = ['NORMAL', 'LINK_OUT_OF_DATE', 'LINK_MISSING', 'LINK_EMBEDDED', 'LINK_INACCESSIBLE'];",
    "  for (var g = 0; g < allGraphics.length && graphics.length < limits.graphics; g++) {",
    "    var graphic = allGraphics[g];",
    "    var graphicPlace = placement(graphic);",
    "    var link = null;",
    "    try { link = graphic.itemLink; } catch (e8) { link = null; }",
    "    var hasLink = false;",
    "    try { hasLink = Boolean(link && link.isValid); } catch (e9) {}",
    "    graphics.push({id:Number(graphic.id), type:String(graphic.constructor.name), pageIndex:graphicPlace.pageIndex, onMasterPage:graphicPlace.onMasterPage,",
    "      fileName:hasLink ? String(link.name) : null, linkStatus:hasLink ? enumName(link.status, linkStatuses, LinkStatus) : 'NO_LINK'});",
    "  }",
    "  var fonts = [];",
    "  var fontStatuses = ['INSTALLED', 'NOT_AVAILABLE', 'FAUXED', 'SUBSTITUTED', 'UNKNOWN'];",
    "  var docFonts = doc.fonts;",
    "  for (var f = 0; f < docFonts.length && fonts.length < limits.fonts; f++) {",
    "    var font = docFonts.item(f);",
    "    var fontName;",
    "    try { fontName = String(font.fontFamily) + ' ' + String(font.fontStyleName); } catch (e10) { fontName = String(font.name).replace(/\\t/g, ' '); }",
    "    fonts.push({name:fontName, status:enumName(font.status, fontStatuses, FontStatus)});",
    "  }",
    "  return {",
    "    documentName:String(doc.name), isActive:isActive, saved:Boolean(doc.saved), modified:Boolean(doc.modified), path:docPath,",
    "    pageCount:doc.pages.length,",
    "    pageSizePt:{width:round(doc.documentPreferences.pageWidth), height:round(doc.documentPreferences.pageHeight)},",
    "    facingPages:Boolean(doc.documentPreferences.facingPages),",
    "    textFrames:{total:frameTotal, truncated:frameTotal > frames.length, items:frames},",
    "    graphics:{total:allGraphics.length, truncated:allGraphics.length > graphics.length, items:graphics},",
    "    paragraphStyles:styleList(doc.allParagraphStyles, 'ParagraphStyleGroup', limits.paragraphStyles),",
    "    characterStyles:styleList(doc.allCharacterStyles, 'CharacterStyleGroup', limits.characterStyles),",
    "    fonts:{total:docFonts.length, truncated:docFonts.length > fonts.length, items:fonts}",
    "  };",
    "} finally {",
    "  app.scriptPreferences.measurementUnit = previousUnit;",
    "}",
  ].join("\n")), { connectExistingOnly: true, signal }));

  register(server, "indesign_find_replace_text", {
    description: "Finds plain text (not GREP) in the active document, or in the document with the given index from indesign_status, and by default only counts the matches (dry_run=true). With dry_run=false and a replace value it changes every match. Options: case_sensitive, whole_word, include_locked (locked layers and stories; default false). Hidden layers and master pages are not searched. InDesign's Find/Change fields and options are reset or restored afterwards. Returns the match count and the changed count.",
    inputSchema: findReplaceTextInputSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async (args, signal) => {
    const prepared = prepareFindReplace(args);
    const result = await callInDesign(makeScript({
      documentIndex: args.document_index === undefined ? null : args.document_index,
      find: prepared.find,
      replace: prepared.replace,
      dryRun: args.dry_run,
      caseSensitive: args.case_sensitive,
      wholeWord: args.whole_word,
      includeLocked: args.include_locked,
    }, [
      resolveDocumentScript,
      "var options = app.findChangeTextOptions;",
      "var optionNames = ['caseSensitive', 'wholeWord', 'includeLockedLayersForFind', 'includeLockedStoriesForFind', 'includeHiddenLayers', 'includeMasterPages', 'includeFootnotes'];",
      "var savedOptions = {};",
      "for (var o = 0; o < optionNames.length; o++) {",
      "  try { savedOptions[optionNames[o]] = options[optionNames[o]]; } catch (readError) {}",
      "}",
      "var matchCount = 0;",
      "var changedCount = 0;",
      "var failure = null;",
      "var notRestored = [];",
      "app.findTextPreferences = NothingEnum.NOTHING;",
      "app.changeTextPreferences = NothingEnum.NOTHING;",
      "try {",
      "  options.caseSensitive = args.caseSensitive;",
      "  options.wholeWord = args.wholeWord;",
      "  options.includeLockedLayersForFind = args.includeLocked;",
      "  options.includeLockedStoriesForFind = args.includeLocked;",
      "  options.includeHiddenLayers = false;",
      "  options.includeMasterPages = false;",
      "  try { options.includeFootnotes = true; } catch (footnoteError) {}",
      "  app.findTextPreferences.findWhat = args.find;",
      "  matchCount = doc.findText().length;",
      "  if (!args.dryRun && matchCount > 0) {",
      "    app.changeTextPreferences.changeTo = args.replace;",
      "    changedCount = doc.changeText().length;",
      "  }",
      "} catch (error) {",
      "  failure = error;",
      "} finally {",
      "  try { app.findTextPreferences = NothingEnum.NOTHING; } catch (r1) { notRestored.push('findTextPreferences'); }",
      "  try { app.changeTextPreferences = NothingEnum.NOTHING; } catch (r2) { notRestored.push('changeTextPreferences'); }",
      "  for (var r = 0; r < optionNames.length; r++) {",
      "    if (!savedOptions.hasOwnProperty(optionNames[r])) continue;",
      "    try { options[optionNames[r]] = savedOptions[optionNames[r]]; } catch (r3) { notRestored.push(optionNames[r]); }",
      "  }",
      "}",
      "var restoreNote = notRestored.length > 0 ? 'These Find/Change settings could not be restored: ' + notRestored.join(', ') + '.' : null;",
      "if (failure) {",
      "  var state = args.dryRun ? 'Nothing was changed. ' : 'Some matches may already have been changed; check the document before retrying. ';",
      "  throw new Error('Find/Change failed. ' + state + 'Details: ' + String(failure.message || failure) + (restoreNote ? ' ' + restoreNote : ''));",
      "}",
      "return {documentName:String(doc.name), dryRun:args.dryRun, matchCount:matchCount, changedCount:changedCount,",
      "  unchangedCount:args.dryRun ? matchCount : matchCount - changedCount, preferencesRestored:notRestored.length === 0, warning:restoreNote};",
    ].join("\n")), { connectExistingOnly: true, signal });
    return {
      find: args.find,
      ...(args.dry_run ? {} : { replace: args.replace }),
      options: { caseSensitive: args.case_sensitive, wholeWord: args.whole_word, includeLocked: args.include_locked },
      ...result,
    };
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
