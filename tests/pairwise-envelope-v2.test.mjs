import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  encryptPairwiseEnvelopeV2,
  decryptPairwiseEnvelopeV2
} from "../js/pairwise-envelope-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = "A".repeat(43);
const context = "b".repeat(64);
const message = {
  type: "text",
  seq: "41",
  body: { message_id: "m-41", text: "pairwise v2 round trip" }
};

test("pairwise v2 decrypts A-to-B and B-to-A using complementary canonical roles", async () => {
  const aToB = await encryptPairwiseEnvelopeV2({
    sharedSecret: secret,
    conversationContext: context,
    localIsCanonicalA: true,
    message
  });
  assert.equal(aToB.v, 2);
  assert.deepEqual(await decryptPairwiseEnvelopeV2({
    sharedSecret: secret,
    conversationContext: context,
    localIsCanonicalA: false,
    senderSeq: "41",
    envelope: aToB
  }), message);

  const bMessage = { ...message, seq: "42", body: { text: "reply" } };
  const bToA = await encryptPairwiseEnvelopeV2({
    sharedSecret: secret,
    conversationContext: context,
    localIsCanonicalA: false,
    message: bMessage
  });
  assert.deepEqual(await decryptPairwiseEnvelopeV2({
    sharedSecret: secret,
    conversationContext: context,
    localIsCanonicalA: true,
    senderSeq: "42",
    envelope: bToA
  }), bMessage);
});

test("pairwise v2 rejects wrong key, context, role and sender sequence", async () => {
  const envelope = await encryptPairwiseEnvelopeV2({
    sharedSecret: secret,
    conversationContext: context,
    localIsCanonicalA: true,
    message
  });
  await assert.rejects(decryptPairwiseEnvelopeV2({
    sharedSecret: "C".repeat(43), conversationContext: context,
    localIsCanonicalA: false, senderSeq: "41", envelope
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: "d".repeat(64),
    localIsCanonicalA: false, senderSeq: "41", envelope
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: context,
    localIsCanonicalA: true, senderSeq: "41", envelope
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: context,
    localIsCanonicalA: false, senderSeq: "43", envelope
  }));
});

test("pairwise v2 enforces a strict envelope and message schema", async () => {
  await assert.rejects(encryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: context,
    localIsCanonicalA: true,
    message: { ...message, sender_id: "11111111-1111-4111-8111-111111111111" }
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: context,
    localIsCanonicalA: false, senderSeq: "41",
    envelope: { v: 2, data: "AA", sender_id: "11111111-1111-4111-8111-111111111111" }
  }));
  await assert.rejects(encryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: "not-a-context",
    localIsCanonicalA: true, message
  }));
  await assert.rejects(encryptPairwiseEnvelopeV2({
    sharedSecret: secret, conversationContext: context,
    localIsCanonicalA: true,
    message: { ...message, body: { nested: { recipient_id: "11111111-1111-4111-8111-111111111111" } } }
  }));
});

console.log("PASS: UUID-free pairwise AES-GCM v2 envelope tests.");
