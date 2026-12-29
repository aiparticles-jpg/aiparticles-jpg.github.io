import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  encryptPairwisePayloadV3, decryptPairwiseRotationHeaderV3,
  decryptPairwisePayloadItemsV3, validatePairwisePayloadV3
} from "../js/pairwise-rotation-envelope-v2.mjs";
import {
  createPairwiseRsaKeyPair, createPairwiseRotationMaterial, unwrapPairwiseRotationKey
} from "../js/pairwise-rotation-keys-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.btoa) globalThis.btoa = value => Buffer.from(value, "binary").toString("base64");
if (!globalThis.atob) globalThis.atob = value => Buffer.from(value, "base64").toString("binary");

const bootstrap = "A".repeat(43);
const message = { type: "text", seq: "17", body: { message_id: "m-17", text: "hello" } };
const permission = "v2.push_permission." + "A".repeat(44) + "." + "B".repeat(86);

test("ordinary Pairwise v3 payload is a single typed encrypted message item", async () => {
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: bootstrap, localIsCanonicalA: true, message, senderSeq: "987"
  });
  assert.deepEqual(Object.keys(payload).sort(), ["items", "v"]);
  assert.equal(payload.v, 3);
  assert.deepEqual(payload.items.map(item => [item.type, item.v]), [["text", 1]]);
  const opened = await decryptPairwisePayloadItemsV3({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "987", envelope: payload
  });
  assert.deepEqual(opened.message, message);
  assert.deepEqual(opened.permissions, []);
  await assert.rejects(decryptPairwisePayloadItemsV3({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "988", envelope: payload
  }));
  await assert.rejects(decryptPairwisePayloadItemsV3({
    symmetricKey: bootstrap, localIsCanonicalA: true, senderSeq: "987", envelope: payload
  }));
});

test("rotation is first; encrypted permissions are second; message is last and both use the new key", async () => {
  const recipientRsa = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipientRsa.publicKey);
  const rotationHeader = {
    wrapped_symmetric_key: material.wrappedSymmetricKey,
    new_public_key: material.newPublicKey
  };
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: material.symmetricKey, previousSymmetricKey: bootstrap,
    rotationHeader, localIsCanonicalA: true, senderSeq: "1001", message,
    permissions: [{ type: "push_permission", token: permission }]
  });
  validatePairwisePayloadV3(payload);
  assert.deepEqual(payload.items.map(item => item.type), ["rotation", "permissions", "text"]);
  assert.ok(payload.items.every(item => item.v === 1 && typeof item.data === "string"));
  assert.equal(JSON.stringify(payload).includes(permission), false);
  const openedHeader = await decryptPairwiseRotationHeaderV3({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "1001", item: payload.items[0]
  });
  assert.deepEqual(openedHeader, rotationHeader);
  const unwrapped = await unwrapPairwiseRotationKey(recipientRsa.privateKey, openedHeader.wrapped_symmetric_key);
  assert.equal(unwrapped, material.symmetricKey);
  const opened = await decryptPairwisePayloadItemsV3({
    symmetricKey: unwrapped, localIsCanonicalA: false, senderSeq: "1001",
    envelope: payload, rotationCiphertext: payload.items[0].data
  });
  assert.deepEqual(opened.message, message);
  assert.deepEqual(opened.permissions, [{ type: "push_permission", token: permission }]);
  await assert.rejects(decryptPairwisePayloadItemsV3({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "1001",
    envelope: payload, rotationCiphertext: payload.items[0].data
  }));
});

test("permissions without rotation use the current key and remain an ordered typed item", async () => {
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: bootstrap, localIsCanonicalA: true, senderSeq: "1002", message,
    permissions: [{ type: "push_permission", token: permission }]
  });
  assert.deepEqual(payload.items.map(item => item.type), ["permissions", "text"]);
  const opened = await decryptPairwisePayloadItemsV3({
    symmetricKey: bootstrap, localIsCanonicalA: false, senderSeq: "1002", envelope: payload
  });
  assert.deepEqual(opened.permissions, [{ type: "push_permission", token: permission }]);
  assert.deepEqual(opened.message, message);
});

test("rotation must introduce a fresh key", async () => {
  const recipient = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipient.publicKey);
  await assert.rejects(encryptPairwisePayloadV3({
    symmetricKey: bootstrap, previousSymmetricKey: bootstrap,
    rotationHeader: {
      wrapped_symmetric_key: material.wrappedSymmetricKey,
      new_public_key: material.newPublicKey
    },
    localIsCanonicalA: true, senderSeq: "199", message
  }), /fresh symmetric key/);
});

test("payload validator rejects non-canonical order, duplicate elements and malformed versions", () => {
  const item = type => ({ type, v: 1, data: "A".repeat(80) });
  assert.throws(() => validatePairwisePayloadV3({ v: 3, items: [item("text"), item("rotation")] }));
  assert.throws(() => validatePairwisePayloadV3({ v: 3, items: [item("rotation"), item("permissions"), item("permissions")] }));
  assert.throws(() => validatePairwisePayloadV3({ v: 3, items: [item("permissions"), item("rotation"), item("text")] }));
  assert.throws(() => validatePairwisePayloadV3({ v: 3, items: [item("text"), { ...item("permissions"), v: 2 }] }));
  assert.throws(() => validatePairwisePayloadV3({ v: 2, data: "A".repeat(80) }));
});

test("each encrypted item is authenticated to its type, index and rotation frame", async () => {
  const recipient = await createPairwiseRsaKeyPair();
  const material = await createPairwiseRotationMaterial(recipient.publicKey);
  const payload = await encryptPairwisePayloadV3({
    symmetricKey: material.symmetricKey, previousSymmetricKey: bootstrap,
    rotationHeader: {
      wrapped_symmetric_key: material.wrappedSymmetricKey,
      new_public_key: material.newPublicKey
    },
    localIsCanonicalA: true, senderSeq: "200", message,
    permissions: [{ type: "push_permission", token: permission }]
  });
  const unwrapped = await unwrapPairwiseRotationKey(recipient.privateKey, material.wrappedSymmetricKey);
  await assert.rejects(decryptPairwisePayloadItemsV3({
    symmetricKey: unwrapped, localIsCanonicalA: false, senderSeq: "200",
    envelope: { ...payload, items: [payload.items[0], payload.items[2], payload.items[1]] },
    rotationCiphertext: payload.items[0].data
  }));
  await assert.rejects(decryptPairwisePayloadItemsV3({
    symmetricKey: unwrapped, localIsCanonicalA: false, senderSeq: "200",
    envelope: payload, rotationCiphertext: "B".repeat(payload.items[0].data.length)
  }));
});

console.log("PASS: typed encrypted Pairwise payload v3 tests.");
