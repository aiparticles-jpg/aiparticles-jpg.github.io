import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { decryptPairwiseInboxRowV2, fetchPairwiseInboxV2 } from "../js/pairwise-inbox-client-v2.mjs";
import { encryptPairwisePayloadV3 } from "../js/pairwise-rotation-envelope-v2.mjs";
import { encryptPairwiseRotationEnvelopeV2 } from "../js/pairwise-rotation-envelope-legacy-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const secret = "A".repeat(43);
const contact = { contact_surrogate: "c".repeat(16), local_is_canonical_a: false, current_outgoing_secret: secret };
const stamp = "2026-12-21T10:00:00.000Z";
const permission = "v2.push_permission." + "A".repeat(44) + "." + "B".repeat(86);

test("Pairwise Inbox fetch preserves typed encrypted payload and defers decryption", async () => {
  const message = { type: "text", seq: "1", body: { text: "A to B", message_id: "m-a1" } };
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: secret, localIsCanonicalA: true, message, senderSeq: "9876543",
    permissions: [{ type: "push_permission", token: permission }]
  });
  let args;
  const receiver = { async rpc(name, values) {
    assert.equal(name, "fetch_pairwise_inbox_v1"); args = values;
    return { data: [{
      message_id: "1", inbox_seq: "0", sender_surrogate: contact.contact_surrogate,
      sender_seq: "9876543", payload, created_at: stamp
    }], error: null };
  }};
  const inbox = await fetchPairwiseInboxV2(receiver, [contact]);
  assert.deepEqual(args, { p_after_inbox_seq: "-1", p_limit: 500 });
  assert.equal(inbox[0].inbox_seq, "0");
  assert.deepEqual(inbox[0].payload, payload);
  assert.equal(inbox[0].push_permission_ciphertext, undefined);
  assert.equal(inbox[0].message, undefined);
  const opened = await decryptPairwiseInboxRowV2(contact, inbox[0]);
  assert.deepEqual(opened, message);
  assert.deepEqual(opened.__pairwise_permissions, [{ type: "push_permission", token: permission }]);
  assert.doesNotMatch(JSON.stringify(inbox[0]), /A to B|m-a1/);
});

test("Inbox rows reject the -1 cursor sentinel as a record sequence", async () => {
  const payload = { v: 3, items: [{ type: "text", v: 1, data: "A".repeat(80) }] };
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "-1", sender_surrogate: contact.contact_surrogate,
      sender_seq: "0", payload, created_at: stamp
    }], error: null }; }
  }, [contact]), /Inbox sequence/);
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "0", sender_surrogate: contact.contact_surrogate,
      sender_seq: "-1", payload, created_at: stamp
    }], error: null }; }
  }, [contact]), /sender sequence/);
});

test("Pairwise Inbox returns unknown senders for processor quarantine and rejects unordered rows", async () => {
  const message = { type: "text", seq: "1", body: { text: "test", message_id: "m" } };
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: secret, localIsCanonicalA: true, message, senderSeq: "0"
  });
  const unknown = { ...contact, contact_surrogate: "d".repeat(16) };
  const unknownRows = await fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "1", sender_surrogate: contact.contact_surrogate,
      sender_seq: "0", payload, created_at: stamp
    }], error: null }; }
  }, [unknown]);
  assert.equal(unknownRows[0].sender_surrogate, contact.contact_surrogate);
  assert.deepEqual(unknownRows[0].payload, payload);
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [
      { message_id: "2", inbox_seq: "2", sender_surrogate: contact.contact_surrogate, sender_seq: "1", payload, created_at: stamp },
      { message_id: "1", inbox_seq: "1", sender_surrogate: contact.contact_surrogate, sender_seq: "0", payload, created_at: stamp }
    ], error: null }; }
  }, [contact]), /strictly ordered/);
});

test("deferred decryption diagnostics identify transport and Inbox sequence without exposing ciphertext or keys", async () => {
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: secret, localIsCanonicalA: true,
    message: { type: "text", seq: "1", body: { text: "diagnostic", message_id: "m" } },
    senderSeq: "144"
  });
  const receiver = { async rpc() { return { data: [{
    message_id: "message-42", inbox_seq: "17", sender_surrogate: contact.contact_surrogate,
    sender_seq: "144", payload, created_at: stamp
  }], error: null }; } };
  const [rawRow] = await fetchPairwiseInboxV2(receiver, [contact]);
  const wrongContact = { ...contact, current_outgoing_secret: "B".repeat(43) };
  await assert.rejects(decryptPairwiseInboxRowV2(wrongContact, rawRow), error => {
    assert.equal(error.name, "PairwiseInboxDecryptError");
    assert.equal(error.code, "pairwise_inbox_decrypt_failed");
    assert.equal(error.inbox_seq, "17");
    assert.equal(error.sender_seq, "144");
    assert.equal(error.message_id, "message-42");
    assert.match(error.message, /inbox_seq=17 sender_seq=144 message_id=message-42/);
    assert.match(error.message, /key_sha256=[0-9a-f]{64}/);
    assert.match(error.message, /derived_key_sha256=[0-9a-f]{64}/);
    assert.doesNotMatch(error.message, /current_outgoing_secret|AAAAAAAA/);
    return true;
  });
});

test("durable Outbox stores and reuses sender_seq separately from encrypted message sequence", async () => {
  const client = await import("../js/pairwise-inbox-client-v2.mjs");
  const source = await readFile(new URL("../js/pairwise-inbox-client-v2.mjs", import.meta.url), "utf8");
  assert.match(source, /const senderSeq = decimal\(queued\.sender_seq, "sender sequence", true\)/);
  assert.match(source, /seq: queued\.sequence/);
  assert.doesNotMatch(source, /decimal\(queued\.sequence, "sender sequence"/);
  assert.equal(typeof client.submitPairwiseOutboxMessageV2, "function");
  assert.match(source, /payload\.items\[0\]\?\.type === "rotation"/);
  assert.match(source, /item\.type === "permissions"/);
});


test("retained v2 Inbox rows remain readable, including their already-issued legacy permission", async () => {
  const message = { type: "text", seq: "9", body: { text: "old message", message_id: "legacy-9" } };
  const legacyPermission = "v2.push_permission." + "A".repeat(44) + "." + "B".repeat(86);
  const encrypted = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: secret, localIsCanonicalA: true, message, senderSeq: "998"
  });
  const payload = { ...encrypted, push_permission_ciphertext: legacyPermission };
  const receiver = { async rpc() { return { data: [{
    message_id: "legacy-row", inbox_seq: "18", sender_surrogate: contact.contact_surrogate,
    sender_seq: "998", payload, created_at: stamp
  }], error: null }; } };
  const [row] = await fetchPairwiseInboxV2(receiver, [contact]);
  assert.deepEqual(row.payload, payload);
  const opened = await decryptPairwiseInboxRowV2(contact, row);
  assert.deepEqual(opened, message);
  assert.deepEqual(opened.__pairwise_permissions, [{ type: "push_permission", token: legacyPermission }]);
});

test("legacy submit Edge Function validates the typed v3 envelope without interpreting ciphertext", async () => {
  const source = await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts", import.meta.url), "utf8");
  assert.match(source, /payload\.v !== 3/);
  assert.match(source, /payload\.items/);
  assert.doesNotMatch(source, /decryptPairwise|unwrapPairwiseRotationKey/);
});

test("successful Inbox decrypt diagnostics include authenticated symmetric key fingerprints", async () => {
  const source = await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
  assert.match(source, /key_fingerprint:\s*message\?\.__pairwise_key_diagnostic\?\.key_sha256/);
  assert.match(source, /derived_key_fingerprint:\s*message\?\.__pairwise_key_diagnostic\?\.derived_key_sha256/);
  assert.match(source, /rotation:\s*message\?\.__pairwise_key_transition\?\.rotation === true/);
});

test("outgoing preparation logs only SHA-256 fingerprints and rotation metadata", async () => {
  const source = await readFile(new URL("../js/pairwise-inbox-client-v2.mjs", import.meta.url), "utf8");
  assert.match(source, /\[Pairwise key fingerprint\] outgoing prepared/);
  assert.match(source, /key_sha256:\s*keyFingerprint/);
  assert.match(source, /derived_key_sha256:\s*derivedFingerprint/);
  assert.match(source, /rotation:\s*rotating/);
  assert.doesNotMatch(source, /console\.info\([^\n]*(?:outgoingSecret|pending_outgoing_secret)/);
});

console.log("PASS: Pairwise Inbox client v3 tests.");
