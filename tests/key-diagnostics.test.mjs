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

test("inventory includes only pairwise contacts and issued pairwise invitations", async () => {
  const inventory = await collectKeyInventory({
    pairwiseContacts: [
      { contact_surrogate: "0123456789abcdef", current_outgoing_secret: secretA },
      { contact_surrogate: "fedcba9876543210" }
    ],
    issuedInvitations: [
      { id: "pairwise:one", kind: "pairwise", invitation_id: secretB },
      { id: "legacy-one", secret: secretA }
    ]
  });
  assert.equal(inventory.length, 3);
  assert.equal(inventory.filter(item => item.status === "present").length, 2);
  assert.equal(inventory.filter(item => item.status === "missing").length, 1);
  assert.ok(inventory.every(item => !Object.hasOwn(item, "secret")));
  assert.ok(inventory.every(item => ["pairwise_contacts", "issued_invitations"].includes(item.source)));
  assert.ok(inventory.some(item => item.slot === "current_outgoing_secret" && item.fingerprint));
  assert.ok(inventory.some(item => item.slot === "pairwise_invitation_id" && item.fingerprint));
});
