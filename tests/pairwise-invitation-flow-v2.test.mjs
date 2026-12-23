import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decodePairwiseInvitationInput, encodePairwiseInvitationUrl, resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { createPairwiseRsaKeyPair, encryptPairwiseInvitationPublicKey } from "../js/pairwise-rotation-keys-v2.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitationId = "A".repeat(43), surrogate = "0123456789abcdef";
const permission = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const creatorKeys = await createPairwiseRsaKeyPair();
const creatorPublicKeyCiphertext = await encryptPairwiseInvitationPublicKey(invitationId, creatorKeys.publicKey);
const invitation = {
  version: "2026-12-23", invitation_id: invitationId,
  creator_public_key_ciphertext: creatorPublicKeyCiphertext, display_name: "Damir"
};
const url = encodePairwiseInvitationUrl("https://example.test/voicelink/", invitation);
assert.equal(new URL(url).protocol, "https:");
assert.deepEqual(decodePairwiseInvitationInput(url), invitation);
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash), invitation);
assert.throws(() => encodePairwiseInvitationUrl("http://example.test/", invitation));
assert.throws(() => encodePairwiseInvitationUrl("https://example.test/", { ...invitation, version: "2026-12-16" }));
const insecure = new URL(url); insecure.protocol = "http:";
assert.throws(() => decodePairwiseInvitationInput(insecure.href));
assert.throws(() => decodePairwiseInvitationInput("https://example.test/#contact=broken"));
const calls = [];
const supabase = {
  functions: { async invoke(name, args) {
    calls.push({ name, args });
    if (args?.body?.preview === true) return { data: { ok: true, contact_surrogate: null }, error: null };
    return { data: { ok: true, contact_surrogate: surrogate, local_is_canonical_a: false,
      pair_created: true, permission_ciphertext: permission }, error: null };
  } }
};
const redeemed = await resolveRedeemedPairwiseContact(supabase, url, "Local Damir");
assert.equal(redeemed.contact_surrogate, surrogate);
assert.equal(redeemed.local_is_canonical_a, false);
assert.equal(redeemed.shared_secret, redeemed.pending_outgoing_secret);
assert.equal(redeemed.current_outgoing_secret, redeemed.pending_outgoing_secret);
assert.equal(redeemed.peer_proposed_keys.length, 1);
assert.equal(redeemed.peer_proposed_keys[0], invitationId);
assert.equal(Object.hasOwn(redeemed, "locally_proposed_keys"), false);
assert.equal(redeemed.peer_rsa_public_key, creatorKeys.publicKey);
assert.equal(redeemed.pending_rotation_secret, invitationId);
assert.equal(redeemed.pending_outgoing_secret.length, 43);
assert.equal(redeemed.pending_outgoing_rsa_private_key.type, "private");
assert.equal(redeemed.own_rsa_private_keys.length, 1);
assert.equal(redeemed.own_rsa_private_keys[0].private_key, redeemed.pending_outgoing_rsa_private_key);
assert.equal(redeemed.pending_rotation_header.new_public_key, redeemed.pending_outgoing_rsa_public_key);
assert.equal(redeemed.permission_ciphertext, permission);
assert.equal(redeemed.display_name, "Local Damir");
assert.equal(calls.length, 2);
assert.equal(calls[0].name, "redeem-pairwise-invitation");
assert.deepEqual(calls[0].args, { body: { invitation_id: invitationId, preview: true } });
assert.equal(calls[1].name, "redeem-pairwise-invitation");
assert.deepEqual(calls[1].args, { body: { invitation_id: invitationId } });
assert.equal(JSON.stringify(redeemed).includes("user_id"), false);

const oldSecret = "B".repeat(43);
const existing = { contact_surrogate: surrogate, local_is_canonical_a: true, shared_secret: oldSecret };
const existingSupabase = { functions: { invoke: async () => ({ data: {
  ok: true, contact_surrogate: surrogate, local_is_canonical_a: true,
  pair_created: false, permission_ciphertext: permission
}, error: null }) } };
const refreshed = await resolveRedeemedPairwiseContact(existingSupabase,
  { ...invitation, invitation_id: "C".repeat(43) }, "Renamed", [existing]);
assert.equal(refreshed.shared_secret, oldSecret);
assert.equal(refreshed.local_is_canonical_a, true);
assert.equal(refreshed.permission_ciphertext, permission);

await assert.rejects(resolveRedeemedPairwiseContact(existingSupabase,
  { ...invitation, invitation_id: "C".repeat(43) }, "Contact", []),
  /pairwise_existing_contact_local_state_missing/);

await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async () => ({ data: { ok: false, error: "failed" }, error: null }) }
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase,
  { ...invitation, user_id: "11111111-1111-4111-8111-111111111111" }));
console.log("pairwise invitation flow tests passed");
