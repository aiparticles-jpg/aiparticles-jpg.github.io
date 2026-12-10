import test from "node:test";
import assert from "node:assert/strict";
import { validateSupabaseProtocolPayload as validate } from "../js/supabase-inbox-protocol-domain.mjs";

const NOW = 1_800_000_000_000;
const UUID = "11111111-1111-4111-8111-111111111111";
const BASE = { from: UUID, to: "22222222-2222-4222-8222-222222222222" };

test("validates text and delivery receipt payloads", () => {
  assert.equal(validate("text", { ...BASE, message_id: UUID, created_at: NOW, text: "hello" }, NOW), true);
  assert.equal(validate("delivered", { ...BASE, message_id: UUID, created_at: NOW }, NOW), true);
  assert.equal(validate("text", { ...BASE, message_id: UUID, created_at: NOW, text: "  " }, NOW), false);
  assert.equal(validate("text", { ...BASE, message_id: UUID, created_at: NOW, text: "x".repeat(2001) }, NOW), false);
});

test("validates call and data payload shapes", () => {
  assert.equal(validate("hello", { ...BASE, sid: UUID, expiresAt: NOW + 1000 }, NOW), true);
  assert.equal(validate("answer", { ...BASE, sid: UUID }, NOW), true);
  assert.equal(validate("hangup", { ...BASE, sid: UUID }, NOW), true);
  assert.equal(validate("hangup", { ...BASE, sid: "bad" }, NOW), false);
  assert.equal(validate("cancel", { ...BASE, sid: UUID, expiresAt: NOW + 1000 }, NOW), true);
  assert.equal(validate("reject", { ...BASE, sid: UUID, expiresAt: NOW + 1000 }, NOW), true);
  assert.equal(validate("data", { ...BASE, sid: UUID, signal: { type: "signal" } }, NOW), true);
  assert.equal(validate("data", { ...BASE, sid: UUID, signal: [] }, NOW), false);
});

test("validates key recovery and rotation response payloads", () => {
  assert.equal(validate("rotation_response", { ...BASE, rotation_id: UUID, encrypted_key: "ciphertext" }, NOW), true);
  assert.equal(validate("key_recovery", {
    ...BASE, recovery_id: UUID, shared_secret: "A".repeat(43),
    fingerprint: "a".repeat(16), created_at: NOW
  }, NOW), true);
  assert.equal(validate("key_recovery", {
    ...BASE, recovery_id: UUID, shared_secret: "short",
    fingerprint: "a".repeat(16), created_at: NOW
  }, NOW), false);
});

test("rejects missing routing fields, malformed optional rotation requests and unknown types", () => {
  assert.equal(validate("answer", { sid: UUID }, NOW), false);
  assert.equal(validate("answer", { ...BASE, sid: UUID, rotation_request: { rotation_id: "bad", public_key: "x" } }, NOW), false);
  assert.equal(validate("unknown", BASE, NOW), false);
});

test("preserves the five-minute future timestamp allowance", () => {
  assert.equal(validate("delivered", { ...BASE, message_id: UUID, created_at: NOW + 300000 }, NOW), true);
  assert.equal(validate("delivered", { ...BASE, message_id: UUID, created_at: NOW + 300001 }, NOW), false);
  assert.equal(validate("delivered", { ...BASE, message_id: UUID, created_at: -1 }, NOW), false);
});
