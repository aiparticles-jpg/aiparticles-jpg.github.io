import test from "node:test";
import assert from "node:assert/strict";
import { processSupabaseChatInboxEvent } from "../js/supabase-inbox-chat-domain.mjs";
import { createSupabaseProtocolEvent } from "../js/supabase-envelope-routing.mjs";

const me = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const messageId = "33333333-3333-4333-8333-333333333333";
const now = 1800000000000;

function routed(type, body) {
  const record = {
    sender_id: peer,
    recipient_id: me,
    recipient_seq: "12",
    created_at: new Date(now).toISOString()
  };
  const message = { seq: "4", type, body };
  const result = createSupabaseProtocolEvent(record, message, { user_id: peer }, me);
  assert.ok(result);
  assert.equal(result.route, "chat");
  return result.event;
}

const textEvent = routed("text", {
  message_id: messageId, created_at: now, text: "hello"
});
const receiptEvent = routed("delivered", {
  message_id: messageId, created_at: now
});

test("routed text is authenticated, persisted before receipt, then marked seen", async () => {
  const calls = [];
  const result = await processSupabaseChatInboxEvent({
    event: textEvent, localUserId: me, now,
    verifyPayload: async (type, payload) => {
      calls.push("verify");
      assert.equal(type, "text");
      assert.equal(payload.from, peer);
      assert.equal(payload.to, me);
      return true;
    },
    saveIncomingText: async (payload, event) => {
      calls.push("save");
      assert.equal(payload.text, "hello");
      assert.equal(event.id, textEvent.id);
      return true;
    },
    sendDeliveryReceipt: async receipt => {
      calls.push("receipt");
      assert.equal(receipt.to, peer);
    },
    rememberSeen: id => { calls.push("seen"); assert.equal(id, textEvent.id); }
  });
  assert.deepEqual(calls, ["verify", "save", "receipt", "seen"]);
  assert.deepEqual(result, { type: "text", saved: true, receiptSent: true });
});

test("failed text persistence prevents receipt and seen marker", async () => {
  const calls = [];
  await assert.rejects(() => processSupabaseChatInboxEvent({
    event: textEvent, localUserId: me, now,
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
    event: textEvent, localUserId: me, now,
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
    event: receiptEvent, localUserId: me, now,
    verifyPayload: async (type, payload) => {
      calls.push("verify");
      assert.equal(type, "delivered");
      assert.equal(payload.from, peer);
      return true;
    },
    saveDeliveryReceipt: async (delivery, event) => {
      calls.push("save");
      assert.equal(delivery.contact_user_id, peer);
      assert.equal(event.id, receiptEvent.id);
    },
    rememberSeen: id => { calls.push("seen"); assert.equal(id, receiptEvent.id); }
  });
  assert.deepEqual(calls, ["verify", "save", "seen"]);
  assert.deepEqual(result, { type: "delivered", saved: true });
});

test("invalid or unauthenticated routed payload cannot cause side effects", async () => {
  const calls = [];
  const invalidEvent = routed("text", { message_id: messageId, created_at: now, text: "hello" });
  const parsed = JSON.parse(invalidEvent.message);
  parsed.payload.to = peer;
  await assert.rejects(() => processSupabaseChatInboxEvent({
    event: { ...invalidEvent, message: JSON.stringify(parsed) }, localUserId: me, now,
    verifyPayload: async () => { calls.push("verify"); return true; },
    saveIncomingText: async () => { calls.push("save"); return true; },
    sendDeliveryReceipt: async () => calls.push("receipt"),
    rememberSeen: () => calls.push("seen")
  }), /structural validation/);
  assert.deepEqual(calls, []);

  await assert.rejects(() => processSupabaseChatInboxEvent({
    event: textEvent, localUserId: me, now,
    verifyPayload: async () => false,
    saveIncomingText: async () => { calls.push("save"); return true; },
    sendDeliveryReceipt: async () => calls.push("receipt"),
    rememberSeen: () => calls.push("seen")
  }), /authentication/);
  assert.deepEqual(calls, []);
});

test("rejects malformed routed JSON without running effects", async () => {
  const calls = [];
  await assert.rejects(() => processSupabaseChatInboxEvent({
    event: { id: "supabase:row", message: "{" }, localUserId: me, now,
    verifyPayload: async () => calls.push("verify"),
    rememberSeen: () => calls.push("seen")
  }), /invalid JSON/);
  assert.deepEqual(calls, []);
});
