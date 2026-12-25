import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  encryptPairwiseEnvelopeV2,
  decryptPairwiseEnvelopeV2
} from "../js/pairwise-envelope-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = "A".repeat(43);
const message = {
  type: "text",
  seq: "41",
  body: { message_id: "m-41", text: "pairwise v2 round trip" }
};

test("pairwise v2 decrypts A-to-B and B-to-A using complementary canonical roles", async () => {
  const aToB = await encryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true,
    message
  });
  assert.equal(aToB.v, 2);
  assert.deepEqual(await decryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: false,
    envelope: aToB
  }), message);

  const bMessage = { ...message, seq: "42", body: { text: "reply" } };
  const bToA = await encryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: false,
    message: bMessage
  });
  assert.deepEqual(await decryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true,
    envelope: bToA
  }), bMessage);
});

test("pairwise v2 rejects wrong key and role; decryption does not require transport metadata", async () => {
  const envelope = await encryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true,
    message
  });
  await assert.rejects(decryptPairwiseEnvelopeV2({
    symmetricKey: "C".repeat(43),
    localIsCanonicalA: false, envelope
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true, envelope
  }));
  assert.deepEqual(await decryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: false,
    envelope
  }), message);
});

test("pairwise v2 enforces a strict envelope and message schema", async () => {
  await assert.rejects(encryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true,
    message: { ...message, sender_id: "11111111-1111-4111-8111-111111111111" }
  }));
  await assert.rejects(decryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: false,
    envelope: { v: 2, data: "AA", sender_id: "11111111-1111-4111-8111-111111111111" }
  }));
  await assert.rejects(encryptPairwiseEnvelopeV2({
    symmetricKey: secret,
    localIsCanonicalA: true,
    message: { ...message, body: { nested: { recipient_id: "11111111-1111-4111-8111-111111111111" } } }
  }));
});

console.log("PASS: UUID-free pairwise AES-GCM v2 envelope tests.");
