import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseRotationRequest,
  createPairwiseRotationResponse,
  openPairwiseRotationResponse,
  validatePairwiseRotationRequest,
  validatePairwiseRotationResponse,
  isValidPairwiseRotationSecret
} from "../js/pairwise-key-rotation-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.btoa) globalThis.btoa = value => Buffer.from(value, "binary").toString("base64");
if (!globalThis.atob) globalThis.atob = value => Buffer.from(value, "base64").toString("binary");

test("RSA-OAEP rotation delivers an independent random 256-bit key", async () => {
  const initiated = await createPairwiseRotationRequest();
  const recipient = await createPairwiseRotationResponse(initiated.request);
  const opened = await openPairwiseRotationResponse(
    initiated.privateKey, recipient.response, initiated.request.request_id
  );
  assert.equal(isValidPairwiseRotationSecret(recipient.sharedSecret), true);
  assert.equal(isValidPairwiseRotationSecret(opened), true);
  assert.equal(opened, recipient.sharedSecret);
  assert.notEqual(opened, "A".repeat(43));
  assert.equal(initiated.request.request_id, recipient.response.request_id);
});

test("each rotation generates a fresh independent key", async () => {
  const first = await createPairwiseRotationRequest();
  const firstResponse = await createPairwiseRotationResponse(first.request);
  const second = await createPairwiseRotationRequest();
  const secondResponse = await createPairwiseRotationResponse(second.request);
  assert.notEqual(firstResponse.sharedSecret, secondResponse.sharedSecret);
  assert.notEqual(first.request.request_id, second.request.request_id);
});

test("a response cannot be opened by another rotation private key or request id", async () => {
  const a = await createPairwiseRotationRequest();
  const b = await createPairwiseRotationRequest();
  const response = await createPairwiseRotationResponse(a.request);
  await assert.rejects(
    openPairwiseRotationResponse(b.privateKey, response.response, b.request.request_id)
  );
  await assert.rejects(
    openPairwiseRotationResponse(a.privateKey, response.response, b.request.request_id),
    /does not match/
  );
});

test("rotation request and response reject extra, missing and malformed fields", () => {
  assert.throws(() => validatePairwiseRotationRequest({ ...{}, request_id: "x", public_key: "x" }));
  assert.throws(() => validatePairwiseRotationRequest({
    request_id: "A".repeat(22), public_key: "A".repeat(400), extra: true
  }));
  assert.throws(() => validatePairwiseRotationResponse({
    request_id: "A".repeat(22), encrypted_key: "A".repeat(342), key_version: 2
  }));
  assert.throws(() => validatePairwiseRotationResponse({
    request_id: "A".repeat(22), encrypted_key: "!"
  }));
});

test("rotation wire data contains no key version, epoch or key identifier", async () => {
  const initiated = await createPairwiseRotationRequest();
  const recipient = await createPairwiseRotationResponse(initiated.request);
  assert.deepEqual(Object.keys(initiated.request).sort(), ["public_key", "request_id"]);
  assert.deepEqual(Object.keys(recipient.response).sort(), ["encrypted_key", "request_id"]);
});
