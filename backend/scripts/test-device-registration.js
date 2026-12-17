"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isUuidV4,
  signDeviceAttestation,
  verifyDeviceAttestation,
  MAX_AGE_MS
} = require("../device-registration");

const secret = "test-only-secret-with-at-least-32-bytes";
const userId = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const subscriptionId = "31ebe68c-faa7-4c2e-8363-5003c1556b97";
const nonce = "a15e8b6f-8e32-4f12-9c1d-3b2d4e5f6a70";

test("UUID validator accepts UUIDv4 and rejects other shapes", () => {
  assert.equal(isUuidV4(userId), true);
  assert.equal(isUuidV4(subscriptionId), true);
  assert.equal(isUuidV4("31ebe68c-faa7-7c2e-8363-5003c1556b97"), false);
  assert.equal(isUuidV4("not-a-uuid"), false);
});

test("signed device attestation carries only server-authenticated binding", () => {
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: 1_800_000_000_000, nonce });
  const verified = verifyDeviceAttestation(token, secret, { now: 1_800_000_001_000 });
  assert.deepEqual(verified, {
    v: 1,
    purpose: "voicelink-device-registration",
    aud: "supabase-device-registration",
    user_id: userId,
    subscription_id: subscriptionId,
    issued_at: 1_800_000_000_000,
    nonce
  });
});

test("attestation rejects tampering, a different secret, and malformed tokens", () => {
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: 1_800_000_000_000, nonce });
  const [payload, signature] = token.split(".");
  assert.equal(verifyDeviceAttestation(payload + "." + "A".repeat(signature.length), secret, { now: 1_800_000_000_001 }), null);
  assert.equal(verifyDeviceAttestation(token, secret + "-wrong", { now: 1_800_000_000_001 }), null);
  for (const invalid of ["", ".", "a.b.c", "not-base64.not-signature"]) {
    assert.equal(verifyDeviceAttestation(invalid, secret, { now: 1_800_000_000_001 }), null);
  }
});

test("attestation enforces five-minute lifetime and bounded future clock skew", () => {
  const issued = 1_800_000_000_000;
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: issued, nonce });
  assert.notEqual(verifyDeviceAttestation(token, secret, { now: issued + MAX_AGE_MS }), null);
  assert.equal(verifyDeviceAttestation(token, secret, { now: issued + MAX_AGE_MS + 1 }), null);
  assert.equal(verifyDeviceAttestation(token, secret, { now: issued - 30_001 }), null);
});

test("signing rejects short secrets and non-v4 identities", () => {
  assert.throws(() => signDeviceAttestation({ userId, subscriptionId, secret: "short", now: 1, nonce }), /at least 32 bytes/);
  assert.throws(() => signDeviceAttestation({ userId: "not-a-uuid", subscriptionId, secret, now: 1, nonce }), /UUID v4/);
});
