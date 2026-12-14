import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listTrustedJsxScripts, resolveTrustedJsxPath } from "./trusted-script-path.js";

export const PANEL_HTTP_HOST = "127.0.0.1";
export const PANEL_HTTP_PORT = 4318;
export const PANEL_HTTP_ORIGIN = `http://${PANEL_HTTP_HOST}:${PANEL_HTTP_PORT}`;
const MAX_BODY_BYTES = 2048;
const MAX_UXP_RESULT_BYTES = 512 * 1024;
const PANEL_WEB_ROOT = fileURLToPath(new URL("../uxp-panel/web/", import.meta.url));
const STATIC_FILES = new Map([
  ["/ui", { file: "ui.html", contentType: "text/html; charset=utf-8" }],
  ["/panel.css", { file: "panel.css", contentType: "text/css; charset=utf-8" }],
  ["/panel.js", { file: "panel.js", contentType: "text/javascript; charset=utf-8" }],
]);

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::ffff:127.0.0.1";
}

function tokenMatches(header, expectedToken) {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function setBaseHeaders(response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
}

function setCorsHeaders(request, response, expectedOrigin) {
  if (request.headers.origin === expectedOrigin) {
    response.setHeader("Access-Control-Allow-Origin", expectedOrigin);
    response.setHeader("Vary", "Origin");
  }
}

function sendJson(request, response, statusCode, body, expectedOrigin) {
  setBaseHeaders(response);
  setCorsHeaders(request, response, expectedOrigin);
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  // An oversized body may still be arriving; do not reuse this connection.
  if (statusCode === 413) headers.Connection = "close";
  response.writeHead(statusCode, headers);
  response.end(JSON.stringify(body));
}

function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  // Read with events instead of `for await`: leaving a `for await` loop early
  // destroys the request socket, so an oversized body could reset the
  // connection before the 413 response was written (seen on Node 24). Here
  // the rest of an oversized body is drained and discarded instead.
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    const fail = (statusCode, message) => {
      const error = new Error(message);
      error.statusCode = statusCode;
      reject(error);
    };
    request.on("data", chunk => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        fail(413, "Request body is too large.");
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        fail(400, "Request body must be valid JSON.");
      }
    });
    request.on("error", error => {
      if (!tooLarge) reject(error);
    });
  });
}

async function sendStaticFile(request, response, fileInfo, expectedOrigin, webRoot) {
  // The panel assets are small, so read them whole: a streaming read error
  // after the response started would otherwise be an unhandled stream error
  // that terminates the whole MCP server process.
  let content;
  try {
    content = await readFile(path.join(webRoot, fileInfo.file));
  } catch {
    sendJson(request, response, 503, { error: "Panel assets are unavailable." }, expectedOrigin);
    return;
  }
  setBaseHeaders(response);
  setCorsHeaders(request, response, expectedOrigin);
  const headers = { "Content-Type": fileInfo.contentType, "Content-Length": content.length };
  if (fileInfo.file === "ui.html") {
    headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'";
  }
  response.writeHead(200, headers);
  response.end(content);
}

/** Create the loopback server. Pairing issues an in-memory token for protected API routes. */
export function createPanelHttpServer({
  trustedScriptDirectory,
  getStatus,
  runScript,
  uxpBridgeQueue,
  expectedHost = () => `127.0.0.1:${PANEL_HTTP_PORT}`,
  expectedOrigin = PANEL_HTTP_ORIGIN,
  webRoot = PANEL_WEB_ROOT,
}) {
  if (typeof getStatus !== "function" || typeof runScript !== "function") {
    throw new TypeError("Panel status and script handlers are required.");
  }
  const token = randomBytes(32).toString("base64url");

  const server = createServer((request, response) => {
    handleRequest(request, response).catch(error => {
      // Never let an unexpected handler failure become an unhandled rejection,
      // which would terminate the stdio MCP server as well.
      process.stderr.write(`[panel] Request failed: ${error instanceof Error ? error.message : String(error)}\n`);
      if (!response.headersSent) {
        sendJson(request, response, 500, { error: "Internal panel API error." }, typeof expectedOrigin === "function" ? expectedOrigin() : expectedOrigin);
      } else {
        response.destroy();
      }
    });
  });
  return server;

  async function handleRequest(request, response) {
    const origin = request.headers.origin;
    const allowedOrigin = typeof expectedOrigin === "function" ? expectedOrigin() : expectedOrigin;
    setBaseHeaders(response);
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      sendJson(request, response, 403, { error: "Loopback connections only." }, allowedOrigin);
      return;
    }
    if (request.headers.host !== expectedHost()) {
      sendJson(request, response, 403, { error: "Unexpected Host header." }, allowedOrigin);
      return;
    }
    if (origin !== undefined && origin !== allowedOrigin) {
      sendJson(request, response, 403, { error: "Unexpected request origin." }, allowedOrigin);
      return;
    }
    if (request.method === "POST" && origin !== allowedOrigin) {
      sendJson(request, response, 403, { error: "POST requests require the exact local panel origin." }, allowedOrigin);
      return;
    }

    if (request.method === "OPTIONS") {
      const requestedMethod = request.headers["access-control-request-method"];
      const requestedHeaders = (request.headers["access-control-request-headers"] || "")
        .split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
      if (origin !== allowedOrigin || !["GET", "POST"].includes(requestedMethod) || requestedHeaders.some(value => !["authorization", "content-type"].includes(value))) {
        sendJson(request, response, 403, { error: "Preflight request is not allowed." }, allowedOrigin);
        return;
      }
      setCorsHeaders(request, response, allowedOrigin);
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "300",
      });
      response.end();
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url || "/", `http://${expectedHost()}`);
    } catch {
      sendJson(request, response, 400, { error: "Invalid request URL." }, allowedOrigin);
      return;
    }

    const staticFile = STATIC_FILES.get(requestUrl.pathname);
    if (request.method === "GET" && staticFile) {
      await sendStaticFile(request, response, staticFile, allowedOrigin, webRoot);
      return;
    }

    if (requestUrl.pathname === "/api/v1/pair") {
      if (request.method !== "POST") {
        sendJson(request, response, 405, { error: "Pairing is available only through POST." }, allowedOrigin);
        return;
      }
      if (origin !== allowedOrigin) {
        sendJson(request, response, 403, { error: "Pairing requires the exact local panel origin." }, allowedOrigin);
        return;
      }
      if (!String(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        sendJson(request, response, 415, { error: "Content-Type must be application/json." }, allowedOrigin);
        return;
      }
      try {
        const body = await readJsonBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
          sendJson(request, response, 400, { error: "Pairing accepts an empty JSON object only." }, allowedOrigin);
          return;
        }
      } catch (error) {
        sendJson(request, response, Number.isInteger(error?.statusCode) ? error.statusCode : 400, { error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
        return;
      }
      sendJson(request, response, 200, { token }, allowedOrigin);
      return;
    }

    const isUxpBridgePath = requestUrl.pathname.startsWith("/api/uxp/bridge/commands/");
    if (!requestUrl.pathname.startsWith("/api/v1/") && !isUxpBridgePath) {
      sendJson(request, response, 404, { error: "Not found." }, allowedOrigin);
      return;
    }
    if (!tokenMatches(request.headers.authorization, token)) {
      sendJson(request, response, 401, { error: "A valid panel token is required." }, allowedOrigin);
      return;
    }

    if (isUxpBridgePath) {
      if (!uxpBridgeQueue) {
        sendJson(request, response, 404, { error: "UXP command bridge is unavailable." }, allowedOrigin);
        return;
      }

      if (requestUrl.pathname === "/api/uxp/bridge/commands/next") {
        if (request.method !== "GET") {
          sendJson(request, response, 405, { error: "Command polling is available only through GET." }, allowedOrigin);
          return;
        }
        const command = uxpBridgeQueue.takeNextCommand();
        if (!command) {
          setBaseHeaders(response);
          setCorsHeaders(request, response, allowedOrigin);
          response.writeHead(204);
          response.end();
          return;
        }
        sendJson(request, response, 200, command, allowedOrigin);
        return;
      }

      const resultRoute = requestUrl.pathname.match(/^\/api\/uxp\/bridge\/commands\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/result$/i);
      if (resultRoute) {
        if (request.method !== "POST") {
          sendJson(request, response, 405, { error: "Command results are accepted only through POST." }, allowedOrigin);
          return;
        }
        if (!String(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
          sendJson(request, response, 415, { error: "Content-Type must be application/json." }, allowedOrigin);
          return;
        }
        let body;
        try {
          body = await readJsonBody(request, MAX_UXP_RESULT_BYTES);
        } catch (error) {
          sendJson(request, response, Number.isInteger(error?.statusCode) ? error.statusCode : 400, { error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
          return;
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          sendJson(request, response, 400, { error: "Expected a command result object." }, allowedOrigin);
          return;
        }
        const keys = Object.keys(body);
        const successShape = body.ok === true && keys.length === 2 && keys.includes("ok") && keys.includes("result");
        const errorShape = body.ok === false && keys.length === 2 && keys.includes("ok") && keys.includes("error") && typeof body.error === "string" && body.error.length > 0;
        if (!successShape && !errorShape) {
          sendJson(request, response, 400, { error: "Expected {ok:true,result} or {ok:false,error}." }, allowedOrigin);
          return;
        }
        const state = uxpBridgeQueue.completeCommand(resultRoute[1], body);
        if (state === "unknown") {
          sendJson(request, response, 404, { error: "Command is unknown or has expired." }, allowedOrigin);
          return;
        }
        if (state === "not-delivered") {
          sendJson(request, response, 409, { error: "Command has not been delivered to the UXP panel." }, allowedOrigin);
          return;
        }
        if (state === "expired" || state === "duplicate") {
          sendJson(request, response, 200, { accepted: true, ignored: true }, allowedOrigin);
          return;
        }
        sendJson(request, response, 200, { accepted: true }, allowedOrigin);
        return;
      }

      sendJson(request, response, 404, { error: "Not found." }, allowedOrigin);
      return;
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/v1/status") {
      try {
        const status = await getStatus();
        sendJson(request, response, 200, { connected: true, ...status }, allowedOrigin);
      } catch (error) {
        sendJson(request, response, 503, { connected: false, error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
      }
      return;
    }

    if (request.method === "GET" && requestUrl.pathname === "/api/v1/scripts") {
      if (typeof trustedScriptDirectory !== "string" || !trustedScriptDirectory.trim()) {
        sendJson(request, response, 200, { configured: false, scripts: [] }, allowedOrigin);
        return;
      }
      try {
        const scripts = await listTrustedJsxScripts(trustedScriptDirectory);
        sendJson(request, response, 200, { configured: true, scripts }, allowedOrigin);
      } catch (error) {
        sendJson(request, response, 503, { configured: false, scripts: [], error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
      }
      return;
    }

    if (request.method === "POST" && requestUrl.pathname === "/api/v1/scripts/run") {
      if (!String(request.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
        sendJson(request, response, 415, { error: "Content-Type must be application/json." }, allowedOrigin);
        return;
      }
      try {
        const body = await readJsonBody(request);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["script_path", "confirm"].includes(key))) {
          sendJson(request, response, 400, { error: "Expected script_path and confirm fields." }, allowedOrigin);
          return;
        }
        if (body.confirm !== true) {
          sendJson(request, response, 400, { error: "Review and explicitly confirm the selected JSX before running it." }, allowedOrigin);
          return;
        }
        let filePath;
        try {
          filePath = await resolveTrustedJsxPath(trustedScriptDirectory, body.script_path);
        } catch (error) {
          sendJson(request, response, 400, { error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
          return;
        }
        let result;
        try {
          result = await runScript(filePath, body.script_path.trim());
        } catch (error) {
          sendJson(request, response, 500, { error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
          return;
        }
        sendJson(request, response, 200, { executed: true, script_path: body.script_path.trim(), result }, allowedOrigin);
      } catch (error) {
        const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 400;
        sendJson(request, response, statusCode, { error: error instanceof Error ? error.message : String(error) }, allowedOrigin);
      }
      return;
    }

    sendJson(request, response, 404, { error: "Not found." }, allowedOrigin);
  }
}

export async function startPanelHttpServer({
  enabled = process.env.INDESIGN_PANEL_HTTP_ENABLED,
  trustedScriptDirectory = process.env.INDESIGN_TRUSTED_SCRIPT_DIR,
  getStatus,
  runScript,
  uxpBridgeQueue,
} = {}) {
  if (enabled !== "true") return null;
  const server = createPanelHttpServer({ trustedScriptDirectory, getStatus, runScript, uxpBridgeQueue });
  await new Promise((resolve, reject) => {
    const onError = error => reject(error);
    server.once("error", onError);
    server.listen(PANEL_HTTP_PORT, PANEL_HTTP_HOST, () => {
      server.removeListener("error", onError);
      resolve();
    });
  });
  return server;
}

/** Keep the stdio MCP available when the optional local panel cannot bind. */
export async function startOptionalPanelHttpServer(options, onUnavailable = error => {
  process.stderr.write(`[panel] Local panel API is unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
}) {
  try {
    return await startPanelHttpServer(options);
  } catch (error) {
    onUnavailable(error);
    return null;
  }
}
