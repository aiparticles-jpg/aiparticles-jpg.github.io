import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseProtocolEvent } from "../js/supabase-envelope-routing.mjs";

const SENDER = "22222222-2222-4222-8222-222222222222";
const LOCAL = "11111111-1111-4111-8111-111111111111";
const record = {
  sender_id: SENDER,
  created_at: "2026-12-08T10:00:00.000Z"
};
const contact = { user_id: SENDER.toUpperCase() };
const message = (type, body = { marker: "value" }, seq = "7") => ({ type, body, seq });

test("builds the same v1 event envelope and routes text to chat processing", () => {
  const result = createSupabaseProtocolEvent(record, message("text"), contact, LOCAL);
  assert.equal(result.route, "chat");
  assert.equal(result.event.id, "supabase:" + SENDER + ":7");
  assert.equal(result.event.time, Date.parse(record.created_at) / 1000);
  assert.deepEqual(JSON.parse(result.event.message), {
    v: 1,
    type: "text",
    payload: { marker: "value", from: contact.user_id, to: LOCAL }
  });
});

test("routes delivery receipts through chat processing", () => {
  assert.equal(
    createSupabaseProtocolEvent(record, message("delivered"), contact, LOCAL).route,
    "chat"
  );
});

test("routes call and other non-chat protocol types through signaling", () => {
  for (const type of ["hello", "answer", "cancel", "reject", "rotation_response", "data", "key_recovery"]) {
    assert.equal(
      createSupabaseProtocolEvent(record, message(type), contact, LOCAL).route,
      "signaling"
    );
  }
});

test("rejects malformed records, mismatched contacts, and invalid message bodies", () => {
  const invalid = [
    [null, message("text"), contact],
    [{ ...record, sender_id: 4 }, message("text"), contact],
    [record, message("text"), null],
    [record, message("text"), { user_id: LOCAL }],
    [record, { ...message("text"), seq: null }, contact],
    [record, { ...message("text"), type: 4 }, contact],
    [record, { ...message("text"), body: null }, contact],
    [record, { ...message("text"), body: [] }, contact],
    [record, message("text", { from: SENDER }), contact],
    [record, message("text", { to: LOCAL }), contact],
    [{ ...record, created_at: 123 }, message("text"), contact]
  ];
  for (const [candidateRecord, candidateMessage, candidateContact] of invalid) {
    assert.equal(
      createSupabaseProtocolEvent(candidateRecord, candidateMessage, candidateContact, LOCAL),
      null
    );
  }
});

test("does not mutate the decrypted message body", () => {
  const body = { message_id: "message-id", text: "hello" };
  const before = structuredClone(body);
  createSupabaseProtocolEvent(record, message("text", body), contact, LOCAL);
  assert.deepEqual(body, before);
});


test("accepts legacy rotation-response routing fields only when they match the authenticated envelope", () => {
  const legacyBody = { from: SENDER, to: LOCAL, rotation_id: "rotation-id", encrypted_key: "ciphertext" };
  const result = createSupabaseProtocolEvent(record, message("rotation_response", legacyBody), contact, LOCAL);
  assert.equal(result.route, "signaling");
  assert.deepEqual(JSON.parse(result.event.message).payload, {
    from: contact.user_id, to: LOCAL, rotation_id: "rotation-id", encrypted_key: "ciphertext"
  });
  assert.equal(createSupabaseProtocolEvent(record,
    message("rotation_response", { ...legacyBody, from: LOCAL }), contact, LOCAL), null);
  assert.equal(createSupabaseProtocolEvent(record,
    message("hello", { from: SENDER, to: LOCAL }), contact, LOCAL), null);
});
