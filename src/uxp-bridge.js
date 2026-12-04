import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const UXP_BRIDGE_ACTIONS = Object.freeze([
  "status",
  "inspect_document",
  "read_text_frame",
  "list_paragraph_styles",
  "apply_paragraph_style",
  "set_text_frame",
  "create_text_frame",
]);

export const DEFAULT_UXP_COMMAND_TIMEOUT_MS = 30_000;
export const MAX_UXP_COMMAND_TIMEOUT_MS = 120_000;
const POLLER_STALE_AFTER_MS = 15_000;
const MAX_PENDING_COMMANDS = 128;
const MAX_TERMINAL_COMMANDS = 512;
const TERMINAL_COMMAND_TTL_MS = 15 * 60_000;
const MAX_INPUT_BYTES = 512 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_JSON_NODES = 2_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function copyJsonValue(value, state, depth = 0) {
  state.nodes += 1;
  if (state.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) {
    throw new TypeError("UXP command input is too complex.");
  }

  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("UXP command input must contain finite numbers only.");
    return value;
  }
  if (Array.isArray(value)) return value.map(item => copyJsonValue(item, state, depth + 1));
  if (typeof value !== "object") throw new TypeError("UXP command input must be JSON data.");

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("UXP command input must contain plain objects only.");
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new TypeError("UXP command input contains a reserved object key.");
    result[key] = copyJsonValue(item, state, depth + 1);
  }
  return result;
}

function copyInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("UXP command input must be a JSON object.");
  }
  const copied = copyJsonValue(input, { nodes: 0 });
  if (Buffer.byteLength(JSON.stringify(copied), "utf8") > MAX_INPUT_BYTES) {
    throw new RangeError("UXP command input is too large.");
  }
  return copied;
}

function abortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error("UXP command was aborted.");
  error.name = "AbortError";
  return error;
}

function timeoutError(timeoutMs) {
  return new Error(`UXP command timed out after ${timeoutMs} ms. The UXP action may still have completed; check the document before retrying.`);
}

/**
 * Create the in-memory broker between MCP tools and the UXP panel poller.
 * Only the fixed actions in UXP_BRIDGE_ACTIONS can be queued.
 */
export function createUxpBridgeQueue() {
  const pending = new Map();
  const queuedIds = [];
  const terminalCommands = new Map();
  let lastPollAt = null;

  function pruneTerminalCommands(now = Date.now()) {
    for (const [id, entry] of terminalCommands) {
      if (entry.expiresAt <= now) terminalCommands.delete(id);
    }
  }

  function rememberTerminalCommand(id, state) {
    const now = Date.now();
    pruneTerminalCommands(now);
    terminalCommands.delete(id);
    terminalCommands.set(id, { state, expiresAt: now + TERMINAL_COMMAND_TTL_MS });
    while (terminalCommands.size > MAX_TERMINAL_COMMANDS) {
      terminalCommands.delete(terminalCommands.keys().next().value);
    }
  }

  function finish(id, settle, terminalState = null) {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
    if (!entry.delivered) {
      const queueIndex = queuedIds.indexOf(id);
      if (queueIndex >= 0) queuedIds.splice(queueIndex, 1);
    }
    if (terminalState) rememberTerminalCommand(id, terminalState);
    settle(entry);
    return entry;
  }

  function enqueueAndWait(action, input, { timeoutMs = DEFAULT_UXP_COMMAND_TIMEOUT_MS, signal } = {}) {
    if (!UXP_BRIDGE_ACTIONS.includes(action)) {
      throw new TypeError("Unsupported UXP bridge action.");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_UXP_COMMAND_TIMEOUT_MS) {
      throw new RangeError(`timeoutMs must be an integer from 1 to ${MAX_UXP_COMMAND_TIMEOUT_MS}.`);
    }
    if (signal !== undefined && (!signal || typeof signal.addEventListener !== "function" || typeof signal.aborted !== "boolean")) {
      throw new TypeError("signal must be an AbortSignal.");
    }
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (pending.size >= MAX_PENDING_COMMANDS) {
      throw new Error("The UXP command queue is full. Try again shortly.");
    }
    const copiedInput = copyInput(input);
    const id = randomUUID();

    return new Promise((resolve, reject) => {
      const deadlineAt = performance.now() + timeoutMs;
      const entry = { id, action, input: copiedInput, deadlineAt, timeoutMs, resolve, reject, timer: null, signal, onAbort: null, delivered: false };
      const fail = (error, terminalState) => finish(id, current => current.reject(error), terminalState);
      entry.onAbort = () => fail(abortError(signal), "expired");
      entry.timer = setTimeout(() => fail(timeoutError(timeoutMs), "expired"), timeoutMs);
      if (signal) signal.addEventListener("abort", entry.onAbort, { once: true });
      pending.set(id, entry);
      queuedIds.push(id);
    });
  }

  function takeNextCommand() {
    lastPollAt = Date.now();
    while (queuedIds.length) {
      const id = queuedIds.shift();
      const entry = pending.get(id);
      if (!entry || entry.delivered) continue;
      const remainingMs = entry.deadlineAt - performance.now();
      if (remainingMs <= 0) {
        finish(id, current => current.reject(timeoutError(entry.timeoutMs)), "expired");
        continue;
      }
      entry.delivered = true;
      return { id: entry.id, action: entry.action, input: entry.input, timeoutMsRemaining: Math.max(1, Math.ceil(remainingMs)) };
    }
    return null;
  }

  function completeCommand(id, payload) {
    const entry = pending.get(id);
    if (!entry) {
      pruneTerminalCommands();
      const terminal = terminalCommands.get(id);
      if (terminal?.state === "expired") return "expired";
      if (terminal?.state === "completed") return "duplicate";
      return "unknown";
    }
    if (!entry.delivered) return "not-delivered";
    if (payload.ok) {
      finish(id, current => current.resolve(payload.result), "completed");
    } else {
      finish(id, current => current.reject(new Error(payload.error)), "completed");
    }
    return "completed";
  }

  function getStatus() {
    return {
      configured: true,
      pollerConnected: lastPollAt !== null && Date.now() - lastPollAt < POLLER_STALE_AFTER_MS,
      queuedCount: queuedIds.reduce((count, id) => count + (pending.has(id) ? 1 : 0), 0),
    };
  }

  return Object.freeze({ enqueueAndWait, takeNextCommand, completeCommand, getStatus });
}
