#!/usr/bin/env node
"use strict";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createInvitationId, encryptSupabaseMessage } from "../js/supabase-protocol.mjs";
import { decryptSupabaseInboxEnvelope } from "../js/supabase-inbox-crypto.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const senderId = "00000000-0000-4000-8000-000000000001";
const recipientId = "00000000-0000-4000-8000-000000000002";
async function main() {
  const sharedSecret = createInvitationId();
  const message = { type: "text", seq: "7", body: { message_id: "00000000-0000-4000-8000-000000000003", created_at: Date.now(), text: "SharedWorker decrypt test" } };
  const payload = await encryptSupabaseMessage({ sharedSecret, senderId, recipientId, message });
  const record = { sender_id: senderId, recipient_id: recipientId, created_at: new Date().toISOString(), payload };
  assert.deepEqual(await decryptSupabaseInboxEnvelope(record, sharedSecret), message);
  await assert.rejects(decryptSupabaseInboxEnvelope(record, createInvitationId()));
  await assert.rejects(decryptSupabaseInboxEnvelope({ ...record, recipient_id: "bad" }, sharedSecret));
  await assert.rejects(decryptSupabaseInboxEnvelope(record, "not-a-256-bit-key"));
  console.log("PASS: SharedWorker crypto boundary decrypts authenticated Inbox rows and rejects wrong keys/invalid routing.");
}
main().catch(error => { console.error("SharedWorker Inbox crypto test failed:", error); process.exitCode = 1; });
