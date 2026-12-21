import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { collectKeyInventory, fingerprintKeyMaterial, fingerprintPairwiseDerivedKey } from "../js/key-diagnostics.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secretA = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const secretB = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

test("key fingerprints are deterministic, full SHA-256, and purpose separated", async () => {
  const first = await fingerprintKeyMaterial(secretA);
  const again = await fingerprintKeyMaterial(secretA);
  const other = await fingerprintKeyMaterial(secretB);
  const derived = await fingerprintKeyMaterial(secretA, "pairwise-envelope-v2|a-to-b");
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, again);
  assert.notEqual(first, other);
  assert.notEqual(first, derived);
});

test("derived Pairwise key fingerprints match by direction and differ across directions", async () => {
  const ab = await fingerprintPairwiseDerivedKey(secretA, "a-to-b");
  const abAgain = await fingerprintPairwiseDerivedKey(secretA, "a-to-b");
  const ba = await fingerprintPairwiseDerivedKey(secretA, "b-to-a");
  assert.match(ab, /^[0-9a-f]{64}$/);
  assert.equal(ab, abAgain);
  assert.notEqual(ab, ba);
});

test("inventory includes pairwise, legacy, historical and issued keys without exposing secrets", async () => {
  const inventory = await collectKeyInventory({
    pairwiseContacts: [
      { contact_surrogate: "a".repeat(64), shared_secret: secretA },
      { contact_surrogate: "b".repeat(64) }
    ],
    legacyContacts: [{
      user_id: "12345678-1234-4234-8234-123456789012",
      invitation_id: secretB,
      previous_secret: secretA,
      historical_secrets: [{ secret: secretB }, { secret: "not-a-key" }]
    }],
    issuedInvitations: [
      { id: "pairwise:one", kind: "pairwise", invitation_id: secretA },
      { id: "legacy-one", secret: secretB }
    ],
    legacyLocalStorageEntries: [{ key: "legacy_identity", value: JSON.stringify({ privateKey: secretA }) }]
  });
  assert.equal(inventory.length, 9);
  assert.equal(inventory.filter(item => item.status === "present").length, 7);
  assert.equal(inventory.filter(item => item.status === "missing").length, 1);
  assert.equal(inventory.filter(item => item.status === "invalid_format").length, 1);
  assert.ok(inventory.every(item => !Object.hasOwn(item, "secret")));
  assert.ok(inventory.some(item => item.slot === "historical_secret_0" && item.fingerprint));
  assert.ok(inventory.some(item => item.slot === "pairwise_invitation_id" && item.fingerprint));
  assert.ok(inventory.some(item => item.source === "legacy_local_storage" && item.fingerprint));
});
