import test from "node:test";
import assert from "node:assert/strict";
import { shouldRetrySupabaseInboxQuarantine } from "../js/supabase-inbox-quarantine-domain.mjs";
import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");

test("retries a quarantined unknown protocol type once after the Worker gains support", () => {
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "unknown_message_type", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 1
  }), true);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "unknown_message_type", retryAlreadyAttempted: true,
    keySetChanged: false, attempts: 2
  }), false);
});

test("does not retry unrelated permanent quarantine reasons just because the Worker restarted", () => {
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "invalid_message_body", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 1
  }), true);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "invalid_message_body", retryAlreadyAttempted: true,
    keySetChanged: false, attempts: 2
  }), false);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "sender_sequence_gap", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 1
  }), true);
});

test("preserves key-change and bounded validation/decryption retry rules", () => {
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "unknown_key", keySetChanged: true, attempts: 2
  }), true);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "invalid_key_recovery", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 1
  }), true);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "aes_gcm_decrypt_failed", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 1
  }), true);
  assert.equal(shouldRetrySupabaseInboxQuarantine({
    reason: "aes_gcm_decrypt_failed", retryAlreadyAttempted: false,
    keySetChanged: false, attempts: 2
  }), false);
});

test("SharedWorker retries legacy unknown-message quarantine entries", () => {
  assert.match(runtime, /shouldRetrySupabaseInboxQuarantine/);
  assert.match(runtime, /unknown_message_type/);
});

test("SharedWorker normalizes rotation responses before publishing them", () => {
  assert.match(runtime, /prepareSupabaseOutboundMessage\(\{\s*contact:\s*currentContact,\s*type:\s*"rotation_response",\s*body:\s*response/s);
});


test("page creates a new SharedWorker identity and Worker imports the updated routing module", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const rotation = readFileSync(new URL("../js/supabase-inbox-rotation-domain.mjs", import.meta.url), "utf8");
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=59/);
  assert.match(runtime, /supabase-inbox-rotation-domain\.mjs\?v=4/);
  assert.match(rotation, /supabase-inbox-grant-domain\.mjs\?v=2/);
  assert.match(runtime, /supabase-envelope-routing\.mjs\?v=2/);
  assert.match(runtime, /senderSequenceBackfill === true/);
  assert.match(runtime, /return "DUPLICATE"/);
});
