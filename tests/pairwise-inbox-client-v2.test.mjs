import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decryptPairwiseInboxRowV2, fetchPairwiseInboxV2 } from "../js/pairwise-inbox-client-v2.mjs";
import { encryptPairwiseRotationEnvelopeV2 } from "../js/pairwise-rotation-envelope-v2.mjs";
import { createPairwiseRsaKeyPair, createPairwiseRotationMaterial } from "../js/pairwise-rotation-keys-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const secret = "A".repeat(43);
const contact = { contact_surrogate: "c".repeat(16), local_is_canonical_a: false, shared_secret: secret, peer_proposed_keys: [secret] };
const stamp = "2026-12-21T10:00:00.000Z";

test("pairwise Inbox fetch persists raw envelopes and defers decryption from transport sequencing", async () => {
  const message = { type: "text", seq: "1", body: { text: "A to B", message_id: "m-a1" } };
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    sharedSecret: secret, localIsCanonicalA: true, message, senderSeq: "9876543"
  });
  let args;
  const receiver = { async rpc(name, values) {
    assert.equal(name, "fetch_pairwise_inbox_v1");
    args = values;
    return { data: [{
      message_id: "1", inbox_seq: "0", sender_surrogate: contact.contact_surrogate,
      sender_seq: "9876543", payload: envelope, created_at: stamp
    }], error: null };
  }};
  const inbox = await fetchPairwiseInboxV2(receiver, [contact]);
  assert.deepEqual(args, { p_after_inbox_seq: "-1", p_limit: 500 });
  assert.equal(inbox[0].inbox_seq, "0");
  assert.equal(inbox[0].sender_seq, "9876543");
  assert.deepEqual(inbox[0].payload, envelope);
  assert.equal(inbox[0].message, undefined);
  assert.deepEqual(await decryptPairwiseInboxRowV2(contact, inbox[0]), message);
  assert.doesNotMatch(JSON.stringify(inbox[0]), /A to B|m-a1/);
});

test("Inbox rotation is decrypted with the old key first and the body with the unwrapped new key", async () => {
  const recipientRsa = await createPairwiseRsaKeyPair();
  const generated = await createPairwiseRotationMaterial(recipientRsa.publicKey);
  const message = { type: "PAIRWISE_CONTACT_LINKED", seq: "1", body: { invitation_id: secret } };
  const senderSeq = "22";
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    sharedSecret: generated.sharedSecret,
    rotationSecret: secret,
    rotationHeader: {
      wrapped_symmetric_key: generated.wrappedSymmetricKey,
      new_public_key: generated.newPublicKey
    },
    localIsCanonicalA: true,
    senderSeq,
    message
  });
  const receiver = {
    ...contact,
    own_rsa_private_keys: [{ public_key: recipientRsa.publicKey, private_key: recipientRsa.privateKey }]
  };
  const row = {
    message_id: "rotation-1",
    inbox_seq: "1",
    sender_seq: senderSeq,
    sender_surrogate: contact.contact_surrogate,
    payload: envelope,
    created_at: stamp
  };
  const opened = await decryptPairwiseInboxRowV2(receiver, row);
  assert.deepEqual(opened, message);
  assert.equal(opened.__pairwise_key_transition.rotation, true);
  assert.equal(opened.__pairwise_key_transition.authenticatedSecret, secret);
  assert.equal(opened.__pairwise_key_transition.newSecret, generated.sharedSecret);
  assert.equal(opened.__pairwise_key_transition.newPublicKey, generated.newPublicKey);
});

test("Inbox rows reject the -1 cursor sentinel as a record sequence", async () => {
  const envelope = { v: 2, data: "A".repeat(40) };
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "-1", sender_surrogate: contact.contact_surrogate,
      sender_seq: "0", payload: envelope, created_at: stamp
    }], error: null }; }
  }, [contact]), /Inbox sequence/);
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "0", sender_surrogate: contact.contact_surrogate,
      sender_seq: "-1", payload: envelope, created_at: stamp
    }], error: null }; }
  }, [contact]), /sender sequence/);
});

test("pairwise Inbox returns unknown senders for processor quarantine and rejects unordered Inbox rows", async () => {
  const message = { type: "text", seq: "1", body: { text: "test", message_id: "m" } };
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    sharedSecret: secret, localIsCanonicalA: true, message, senderSeq: "0"
  });
  const unknown = { ...contact, contact_surrogate: "d".repeat(16) };
  const unknownRows = await fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", inbox_seq: "1", sender_surrogate: contact.contact_surrogate,
      sender_seq: "0", payload: envelope, created_at: stamp
    }], error: null }; }
  }, [unknown]);
  assert.equal(unknownRows[0].sender_surrogate, contact.contact_surrogate);
  assert.equal(unknownRows[0].payload.data, envelope.data);

  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [
      { message_id: "2", inbox_seq: "2", sender_surrogate: contact.contact_surrogate,
        sender_seq: "1", payload: envelope, created_at: stamp },
      { message_id: "1", inbox_seq: "1", sender_surrogate: contact.contact_surrogate,
        sender_seq: "0", payload: envelope, created_at: stamp }
    ], error: null }; }
  }, [contact]), /strictly ordered/);
});

test("deferred decryption diagnostics identify transport and Inbox sequence without exposing ciphertext or keys", async () => {
  const receiver = { async rpc() { return { data: [{
    message_id: "message-42", inbox_seq: "17", sender_surrogate: contact.contact_surrogate,
    sender_seq: "144", payload: { v: 2, data: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    created_at: stamp
  }], error: null }; } };
  const [rawRow] = await fetchPairwiseInboxV2(receiver, [contact]);
  assert.equal(rawRow.inbox_seq, "17");
  await assert.rejects(decryptPairwiseInboxRowV2(contact, rawRow), error => {
    assert.equal(error.name, "PairwiseInboxDecryptError");
    assert.equal(error.code, "pairwise_inbox_decrypt_failed");
    assert.equal(error.inbox_seq, "17");
    assert.equal(error.sender_seq, "144");
    assert.equal(error.message_id, "message-42");
    assert.match(error.message, /inbox_seq=17 sender_seq=144 message_id=message-42/);
    assert.match(error.message, /key_sha256=[0-9a-f]{64}/);
    assert.match(error.message, /derived_key_sha256=[0-9a-f]{64}/);
    assert.doesNotMatch(error.message, /shared_secret|AAAAAAAA/);
    return true;
  });
});

test("durable Outbox stores and reuses sender_seq separately from the encrypted message sequence", async () => {
  const client = await import("../js/pairwise-inbox-client-v2.mjs");
  const source = await import("node:fs").then(fs => fs.readFileSync(new URL("../js/pairwise-inbox-client-v2.mjs", import.meta.url), "utf8"));
  assert.match(source, /const senderSeq = decimal\(queued\.sender_seq, "sender sequence", true\)/);
  assert.match(source, /seq: queued\.sequence/);
  assert.match(source, /const latestContact = await getPairwiseContact\(contact\.contact_surrogate\)/);
  assert.match(source, /applyPairwiseOutgoingKeyTransition\(stored/);
  assert.match(source, /active outgoing key was switched when the rotation was prepared/);
  assert.doesNotMatch(source, /locally_proposed_keys/);
  assert.doesNotMatch(source, /decimal\(queued\.sequence, "sender sequence"/);
  assert.equal(typeof client.submitPairwiseOutboxMessageV2, "function");
});
