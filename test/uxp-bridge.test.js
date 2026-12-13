import assert from "node:assert/strict";
import { test } from "node:test";
import { createUxpBridgeQueue } from "../src/uxp-bridge.js";

test("only allowlisted actions with plain JSON input can be queued", () => {
  const queue = createUxpBridgeQueue();
  assert.throws(() => queue.enqueueAndWait("eval", {}), /Unsupported UXP bridge action/);
  assert.throws(() => queue.enqueueAndWait("status", []), /must be a JSON object/);
  assert.throws(() => queue.enqueueAndWait("status", JSON.parse('{"__proto__":{"polluted":true}}')), /reserved object key/);
  assert.throws(() => queue.enqueueAndWait("status", { value: Number.NaN }), /finite numbers/);
  assert.throws(() => queue.enqueueAndWait("status", { when: new Date() }), /plain objects/);
  let deep = {};
  for (let depth = 0; depth < 20; depth++) deep = { deep };
  assert.throws(() => queue.enqueueAndWait("status", deep), /too complex/);
  assert.throws(() => queue.enqueueAndWait("status", {}, { timeoutMs: 0 }), /timeoutMs/);
  assert.throws(() => queue.enqueueAndWait("set_text_frame", { text: "x".repeat(600 * 1024) }), /too large/);
  assert.equal(queue.getStatus().queuedCount, 0);
});

test("an undelivered command times out and is never handed to the panel", async () => {
  const queue = createUxpBridgeQueue();
  await assert.rejects(queue.enqueueAndWait("status", {}, { timeoutMs: 20 }), /timed out after 20 ms/);
  assert.equal(queue.takeNextCommand(), null);
});

test("aborting a queued command withdraws it before delivery", async () => {
  const queue = createUxpBridgeQueue();
  const controller = new AbortController();
  const pending = queue.enqueueAndWait("set_text_frame", { documentId: 1, textFrameId: 2, text: "x" }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(queue.takeNextCommand(), null);
  await assert.rejects(queue.enqueueAndWait("status", {}, { signal: controller.signal }), /aborted/);
});

test("delivered commands resolve once and report late or duplicate results", async () => {
  const queue = createUxpBridgeQueue();
  const pending = queue.enqueueAndWait("status", {}, { timeoutMs: 1000 });
  const command = queue.takeNextCommand();
  assert.equal(command.action, "status");
  assert.ok(command.timeoutMsRemaining > 0 && command.timeoutMsRemaining <= 1000);
  assert.equal(queue.takeNextCommand(), null, "a command is delivered only once");
  assert.equal(queue.completeCommand(command.id, { ok: true, result: { documentCount: 2 } }), "completed");
  assert.deepEqual(await pending, { documentCount: 2 });
  assert.equal(queue.completeCommand(command.id, { ok: true, result: {} }), "duplicate");

  const failing = queue.enqueueAndWait("status", {}, { timeoutMs: 1000 });
  const second = queue.takeNextCommand();
  queue.completeCommand(second.id, { ok: false, error: "No document" });
  await assert.rejects(failing, /No document/);

  const late = queue.enqueueAndWait("status", {}, { timeoutMs: 20 });
  const third = queue.takeNextCommand();
  await assert.rejects(late, /timed out/);
  assert.equal(queue.completeCommand(third.id, { ok: true, result: {} }), "expired");
  assert.equal(queue.completeCommand("unknown", { ok: true, result: {} }), "unknown");
});

test("the queue is bounded", async () => {
  const queue = createUxpBridgeQueue();
  const controller = new AbortController();
  const pending = [];
  for (let index = 0; index < 128; index++) {
    const promise = queue.enqueueAndWait("status", {}, { timeoutMs: 5000, signal: controller.signal });
    promise.catch(() => {});
    pending.push(promise);
  }
  assert.throws(() => queue.enqueueAndWait("status", {}), /queue is full/);
  controller.abort();
  await Promise.allSettled(pending);
  assert.equal(queue.getStatus().queuedCount, 0);
});
