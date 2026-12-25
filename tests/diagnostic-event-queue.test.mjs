import test from "node:test";
import assert from "node:assert/strict";
import { createDiagnosticEventQueue, DIAGNOSTIC_EVENT_QUEUE_LIMIT } from "../js/diagnostic-event-queue.mjs";

test("diagnostic queue retains the newest events in FIFO order", () => {
  const queue = createDiagnosticEventQueue(3);
  queue.push("first");
  queue.push("second");
  queue.push("third");
  queue.push("fourth");
  assert.equal(queue.length, 3);
  assert.deepEqual(queue.toArray(), ["second", "third", "fourth"]);
});

test("diagnostic queue defaults to 1000 events", () => {
  const queue = createDiagnosticEventQueue();
  for (let index = 0; index < DIAGNOSTIC_EVENT_QUEUE_LIMIT + 25; index += 1) {
    queue.push("event-" + index);
  }
  assert.equal(queue.length, 1000);
  assert.equal(queue.toArray()[0], "event-25");
  assert.equal(queue.toArray()[999], "event-1024");
});

test("replace and clear reset the queue without changing its capacity", () => {
  const queue = createDiagnosticEventQueue(2);
  queue.push("old");
  queue.replace(["a", "b", "c"]);
  assert.deepEqual(queue.toArray(), ["b", "c"]);
  queue.clear();
  assert.equal(queue.length, 0);
  queue.push("new");
  assert.deepEqual(queue.toArray(), ["new"]);
});

test("diagnostic queue rejects invalid capacities", () => {
  assert.throws(() => createDiagnosticEventQueue(0), RangeError);
  assert.throws(() => createDiagnosticEventQueue(1.5), RangeError);
});
