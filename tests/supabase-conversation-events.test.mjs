import test from "node:test";
import assert from "node:assert/strict";
import { persistThenNotify } from "../js/supabase-conversation-events.mjs";

test("persists before notifying the UI and returns the durable result", async () => {
  const order = [];
  const event = { id: "event-1" };
  const result = await persistThenNotify(
    async value => { order.push(["persist", value]); return "stored"; },
    async value => { order.push(["notify", value]); },
    event
  );
  assert.deepEqual(order, [["persist", event], ["notify", event]]);
  assert.equal(result, "stored");
});

test("does not notify the UI when durable persistence fails", async () => {
  let notified = false;
  await assert.rejects(
    persistThenNotify(
      async () => { throw new Error("IndexedDB failed"); },
      async () => { notified = true; },
      { id: "event-2" }
    ),
    /IndexedDB failed/
  );
  assert.equal(notified, false);
});

test("UI notification failure does not undo or reject a durable write", async () => {
  let reported;
  const result = await persistThenNotify(
    async () => "stored",
    async () => { throw new Error("DOM unavailable"); },
    { id: "event-3" },
    error => { reported = error.message; }
  );
  assert.equal(result, "stored");
  assert.equal(reported, "DOM unavailable");
});

test("notification error reporter cannot turn a durable success into failure", async () => {
  const result = await persistThenNotify(
    async () => 42,
    async () => { throw new Error("render failed"); },
    {},
    () => { throw new Error("logger failed"); }
  );
  assert.equal(result, 42);
});
