import test from "node:test";
import assert from "node:assert/strict";
import { persistIncomingSupabaseCallCancellation } from "../js/supabase-call-signal-worker-domain.mjs";

const localUserId = "10000000-0000-4000-8000-000000000000";
const peerId = "20000000-0000-4000-8000-000000000000";
const payload = { from: peerId, to: localUserId, sid: "call-1", expiresAt: 120000 };

test("persists a validated, unexpired incoming cancel for the local recipient", async () => {
  const saved = [];
  const result = await persistIncomingSupabaseCallCancellation({
    type: "cancel", payload, localUserId, now: 100000,
    savePendingCallDecision: async value => saved.push(value)
  });
  assert.equal(result, true);
  assert.deepEqual(saved, [{
    userId: localUserId, peerId, sid: "call-1", expiresAt: 120000,
    receivedAt: 100000, kind: "cancel"
  }]);
});

test("does not persist unrelated signaling types", async () => {
  let calls = 0;
  const result = await persistIncomingSupabaseCallCancellation({
    type: "hello", payload, localUserId, savePendingCallDecision: async () => calls++
  });
  assert.equal(result, false);
  assert.equal(calls, 0);
});

test("does not persist an already expired cancellation", async () => {
  let calls = 0;
  const result = await persistIncomingSupabaseCallCancellation({
    type: "cancel", payload, localUserId, now: 120001,
    savePendingCallDecision: async () => calls++
  });
  assert.equal(result, false);
  assert.equal(calls, 0);
});

test("rejects a cancellation addressed to another identity or malformed payload", async () => {
  const save = async () => {};
  await assert.rejects(persistIncomingSupabaseCallCancellation({
    type: "cancel", payload: { ...payload, to: peerId }, localUserId, savePendingCallDecision: save
  }), TypeError);
  await assert.rejects(persistIncomingSupabaseCallCancellation({
    type: "cancel", payload: { ...payload, sid: "" }, localUserId, savePendingCallDecision: save
  }), TypeError);
});
