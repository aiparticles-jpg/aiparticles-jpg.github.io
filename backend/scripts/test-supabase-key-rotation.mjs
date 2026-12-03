#!/usr/bin/env node
"use strict";
import assert from "node:assert/strict";
import { createPendingKeyPromotion, createHistoricalSecretRecovery } from "../../js/supabase-key-rotation.mjs";

const oldKey = "A".repeat(43);
const newKey = "B".repeat(43);
const rotationId = "00000000-0000-4000-8000-000000000007";
const contact = {
  invitation_id: oldKey,
  pending_secret: newKey,
  pending_rotation_id: rotationId,
  rotation_response_id: rotationId,
  rotation_response_ciphertext: "encrypted-response"
};

const patch = createPendingKeyPromotion(contact, 1800000000000);
assert.deepEqual(patch, {
  previous_secret: oldKey,
  previous_secret_at: 1800000000000,
  invitation_id: newKey,
  shared_secret_created_at: 1800000000000,
  pending_secret: null,
  pending_rotation_id: null,
  rotation_response_id: null,
  rotation_response_ciphertext: null
});
assert.equal(contact.invitation_id, oldKey, "helper must not mutate the stored contact");
assert.equal(createPendingKeyPromotion({ ...contact, rotation_response_id: "00000000-0000-4000-8000-000000000008" }), null);
assert.equal(createPendingKeyPromotion({ ...contact, previous_secret: "C".repeat(43) }), null);
assert.equal(createPendingKeyPromotion({ ...contact, pending_secret: oldKey }), null);
assert.equal(createPendingKeyPromotion({ ...contact, pending_rotation_id: "bad" }), null);
console.log("PASS: pending key promotion is gated by matching rotation metadata and preserves the previous key.");

const recoveredKey = "C".repeat(43);
const recoveryId = "00000000-0000-4000-8000-000000000009";
const historicalPatch = createHistoricalSecretRecovery({
  invitation_id: newKey,
  previous_secret: "D".repeat(43),
  pending_secret: null
}, {
  secret: recoveredKey,
  fingerprint: "0123456789abcdef",
  recoveryId,
  now: 1800000001000
});
assert.deepEqual(historicalPatch, {
  historical_secrets: [{
    secret: recoveredKey,
    fingerprint: "0123456789abcdef",
    recovery_id: recoveryId,
    received_at: 1800000001000
  }]
});
assert.equal(createHistoricalSecretRecovery({ invitation_id: recoveredKey }, {
  secret: recoveredKey, fingerprint: "0123456789abcdef", recoveryId
}), null, "must not duplicate the current key");
assert.equal(createHistoricalSecretRecovery({ historical_secrets: [{ secret: recoveredKey, fingerprint: "0123456789abcdef", recovery_id: recoveryId, received_at: 1 }] }, {
  secret: recoveredKey, fingerprint: "0123456789abcdef", recoveryId
}), null, "must not duplicate a recovered key");
assert.equal(createHistoricalSecretRecovery({}, {
  secret: recoveredKey, fingerprint: "bad", recoveryId
}), null, "must reject malformed fingerprints");
console.log("PASS: historical recovery adds a verified key without replacing current, previous, or pending slots.");
