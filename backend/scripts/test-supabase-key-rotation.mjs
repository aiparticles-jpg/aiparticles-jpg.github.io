#!/usr/bin/env node
"use strict";
import assert from "node:assert/strict";
import { createPendingKeyPromotion } from "../../js/supabase-key-rotation.mjs";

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
