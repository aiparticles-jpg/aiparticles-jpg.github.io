import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { fingerprintKeyMaterial, fingerprintPairwiseDerivedKey } from "../js/key-diagnostics.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = "A".repeat(43);

test("shared-secret fingerprints are deterministic and purpose-separated", async () => {
  const first = await fingerprintKeyMaterial(secret);
  const repeated = await fingerprintKeyMaterial(secret);
  const otherPurpose = await fingerprintKeyMaterial(secret, "pairwise-envelope-v2|a-to-b");
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, repeated);
  assert.notEqual(first, otherPurpose);
});

test("derived-key fingerprints match by direction and differ across directions", async () => {
  const ab = await fingerprintPairwiseDerivedKey(secret, "a-to-b");
  const abAgain = await fingerprintPairwiseDerivedKey(secret, "a-to-b");
  const ba = await fingerprintPairwiseDerivedKey(secret, "b-to-a");
  assert.match(ab, /^[0-9a-f]{64}$/);
  assert.equal(ab, abAgain);
  assert.notEqual(ab, ba);
});
