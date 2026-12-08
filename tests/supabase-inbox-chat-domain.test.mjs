import test from "node:test";
import assert from "node:assert/strict";
import { processSupabaseChatInboxEvent } from "../js/supabase-inbox-chat-domain.mjs";

const me = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const record = { id: "inbox-row-1" };
const textMessage = {
  v: 1, type: "text",
  payload: { from: peer, to: me, message_id: "33333333-3333-4333-8333-333333333333", created_at: 1800000000000, text: "hello" }
};
const receiptMessage = {
  v: 1, type: "delivered",
  payload: { from: peer, to: me, message_id: "33333333-3333-4333-8333-333333333333", created_at: 1800000000000 }
};

test("text is authenticated, persisted before receipt, then marked seen", async () => {
  const calls = [];
  const result = await processSupabaseChatInboxEvent({
    record, message: textMessage, localUserId: me, now: 1800000000000,
    verifyPayload: async () => { calls.push("verify"); return true; },
    saveIncomingText: async () => { calls.push("save"); return true; },
    sendDeliveryReceipt: async receipt => { calls.push("receipt"); assert.equal(receipt.to, peer); },
    rememberSeen: id => { calls.push("seen"); assert.equal(id, record.id); }
  });
  assert.deepEqual(calls, ["verify", "save", "receipt", "seen"]);
  assert.deepEqual(result, { type: "text", saved: true, receiptSent: true });
});

test("failed text persistence prevents receipt and seen marker", async () => {
  const calls = [];
  await assert.rejects(() => processSupabaseChatInboxEvent({
    record, message: textMessage, localUserId: me, now: 1800000000000,
    verifyPayload: async () => true,
    saveIncomingText: async () => false,
    sendDeliveryReceipt: async () => calls.push("receipt"),
    rememberSeen: () => calls.push("seen")
  }), /not durably saved/);
  assert.deepEqual(calls, []);
});

test("receipt transport failure does not undo a saved text message", async () => {
  const calls = [];
  const result = await processSupabaseChatInboxEvent({
    record, message: textMessage, localUserId: me, now: 1800000000000,
    verifyPayload: async () => true,
    saveIncomingText: async () => true,
    sendDeliveryReceipt: async () => { throw new Error("offline"); },
    rememberSeen: () => calls.push("seen")
  });
  assert.equal(result.receiptSent, false);
  assert.deepEqual(calls, ["seen"]);
});

test("delivery receipt is authenticated and persisted before seen marker", async () => {
  const calls = [];
  const result = await processSupabaseChatInboxEvent({
    record, message: receiptMessage, localUserId: me, now: 1800000000000,
    verifyPayload: async () => { calls.push("verify"); return true; },
    saveDeliveryReceipt: async event => { calls.push("save"); assert.equal(event.contact_user_id, peer); },
    rememberSeen: () => calls.push("seen")
  });
  assert.deepEqual(calls, ["verify", "save", "seen"]);
  assert.deepEqual(result, { type: "delivered", saved: true });
});

test("invalid or unauthenticated payload cannot cause side effects", async () => {
  const calls = [];
  await assert.rejects(() => processSupabaseChatInboxEvent({
    record, message: { ...textMessage, payload: { ...textMessage.payload, to: peer } },
    localUserId: me, verifyPayload: async () => { calls.push("verify"); return true; },
    saveIncomingText: async () => { calls.push("save"); return true; },
    sendDeliveryReceipt: async () => calls.push("receipt"),
    rememberSeen: () => calls.push("seen")
  }), /structural validation/);
  assert.deepEqual(calls, []);
  await assert.rejects(() => processSupabaseChatInboxEvent({
    record, message: textMessage, localUserId: me, now: 1800000000000,
    verifyPayload: async () => false,
    saveIncomingText: async () => { calls.push("save"); return true; },
    sendDeliveryReceipt: async () => calls.push("receipt"),
    rememberSeen: () => calls.push("seen")
  }), /authentication/);
  assert.deepEqual(calls, []);
});
