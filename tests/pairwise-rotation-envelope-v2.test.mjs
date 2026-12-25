import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  encryptPairwiseRotationEnvelopeV2,
  decryptPairwiseRotationHeaderV2,
  decryptPairwiseRotationBodyV2,
  validatePairwiseRotationEnvelopeV2
} from "../js/pairwise-rotation-envelope-v2.mjs";
import {
  createPairwiseRsaKeyPair,
  createPairwiseRotationMaterial,
  unwrapPairwiseRotationKey,
  encryptPairwiseInvitationPayload,
  decryptPairwiseInvitationPayload
} from "../js/pairwise-rotation-keys-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.btoa) globalThis.btoa = value => Buffer.from(value, "binary").toString("base64");
if (!globalThis.atob) globalThis.atob = value => Buffer.from(value, "base64").toString("binary");

const bootstrap = "A".repeat(43);
const message = { type: "text", seq: "17", body: { message_id: "m-17", text: "hello" } };

test("ordinary Pairwise v2 envelope authenticates sender_seq and direction", async () => {
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: bootstrap, localIsCanonicalA: true, message, senderSeq: "987"
  });
  assert.deepEqual(Object.keys(envelope).sort(), ["data", "v"]);
  assert.deepEqual(await decryptPairwiseRotationBodyV2({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "987", envelope
  }), message);
  await assert.rejects(decryptPairwiseRotationBodyV2({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "988", envelope
  }));
  await assert.rejects(decryptPairwiseRotationBodyV2({
    symmetricKey: bootstrap, localIsCanonicalA: true, senderSeq: "987", envelope
  }));
});

test("rotation header uses prior key while body uses new key", async () => {
  const recipientRsa = await createPairwiseRsaKeyPair();
  const senderRsa = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipientRsa.publicKey);
  const rotationHeader = {
    wrapped_symmetric_key: material.wrappedSymmetricKey,
    new_public_key: material.newPublicKey
  };
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: material.symmetricKey,
    previousSymmetricKey: bootstrap,
    rotationHeader,
    localIsCanonicalA: true,
    senderSeq: "1001",
    message
  });
  validatePairwiseRotationEnvelopeV2(envelope);
  assert.deepEqual(Object.keys(envelope).sort(), ["data", "rotation", "v"]);
  const openedHeader = await decryptPairwiseRotationHeaderV2({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "1001", envelope
  });
  assert.deepEqual(openedHeader, rotationHeader);
  const unwrapped = await unwrapPairwiseRotationKey(recipientRsa.privateKey, openedHeader.wrapped_symmetric_key);
  assert.equal(unwrapped, material.symmetricKey);
  assert.deepEqual(await decryptPairwiseRotationBodyV2({
    symmetricKey: unwrapped, localIsCanonicalA: false, senderSeq: "1001", envelope
  }), message);
  await assert.rejects(decryptPairwiseRotationBodyV2({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "1001", envelope
  }));
  await assert.rejects(decryptPairwiseRotationHeaderV2({
    symmetricKey: material.symmetricKey, localIsCanonicalA: false, senderSeq: "1001", envelope
  }));
  await assert.rejects(decryptPairwiseRotationBodyV2({
    symmetricKey: unwrapped, localIsCanonicalA: false, senderSeq: "1002", envelope
  }));
  assert.ok(senderRsa.privateKey);
});

test("a rotation cannot reuse the currently active symmetric key", async () => {
  const recipient = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipient.publicKey);
  await assert.rejects(encryptPairwiseRotationEnvelopeV2({
    symmetricKey: bootstrap,
    previousSymmetricKey: bootstrap,
    rotationHeader: {
      wrapped_symmetric_key: material.wrappedSymmetricKey,
      new_public_key: material.newPublicKey
    },
    localIsCanonicalA: true,
    senderSeq: "199",
    message
  }), /fresh symmetric key/);
});

test("body is cryptographically bound to the exact rotation frame", async () => {
  const recipient = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipient.publicKey);
  const header = { wrapped_symmetric_key: material.wrappedSymmetricKey, new_public_key: material.newPublicKey };
  const a = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: material.symmetricKey, previousSymmetricKey: bootstrap, rotationHeader: header,
    localIsCanonicalA: true, senderSeq: "200", message
  });
  const b = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: material.symmetricKey, previousSymmetricKey: bootstrap, rotationHeader: header,
    localIsCanonicalA: true, senderSeq: "201", message
  });
  await assert.rejects(decryptPairwiseRotationBodyV2({
    symmetricKey: material.symmetricKey, localIsCanonicalA: false, senderSeq: "200",
    envelope: { ...a, rotation: b.rotation }
  }));
});

test("the complete invitation payload is encrypted and authenticated as one object", async () => {
  const pair = await createPairwiseRsaKeyPair();
  const payload = {
    creator_public_key: pair.publicKey,
    push_subscription_ciphertext: "v1." + "A".repeat(16) + "." + "B".repeat(48)
  };
  const ciphertext = await encryptPairwiseInvitationPayload(bootstrap, payload);
  assert.notEqual(ciphertext, pair.publicKey);
  assert.equal(ciphertext.includes(pair.publicKey), false);
  assert.deepEqual(await decryptPairwiseInvitationPayload(bootstrap, ciphertext), payload);
  await assert.rejects(decryptPairwiseInvitationPayload("B".repeat(43), ciphertext));
  const parts = ciphertext.split(".");
  parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
  const changed = parts.join(".");
  await assert.rejects(decryptPairwiseInvitationPayload(bootstrap, changed));
});

test("envelope and rotation header reject extra or malformed fields", async () => {
  assert.throws(() => validatePairwiseRotationEnvelopeV2({ v: 2, data: "A".repeat(40), extra: true }));
  await assert.rejects(encryptPairwiseRotationEnvelopeV2({
    symmetricKey: bootstrap, localIsCanonicalA: true, message, senderSeq: "1",
    rotationHeader: { wrapped_key: "x", public_key: "y" }, previousSymmetricKey: bootstrap
  }));
  await assert.rejects(encryptPairwiseRotationEnvelopeV2({
    symmetricKey: bootstrap, localIsCanonicalA: true, message, senderSeq: "9223372036854775808"
  }));
});

console.log("PASS: authenticated Pairwise v2 rotation envelope and RSA bootstrap tests.");
