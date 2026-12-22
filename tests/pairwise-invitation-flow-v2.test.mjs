import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decodePairwiseInvitationInput, encodePairwiseInvitationUrl, resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitationId = "A".repeat(43), surrogate = "0123456789abcdef";
const permission = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const invitation = { version: "2026-12-17", invitation_id: invitationId, display_name: "Damir" };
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
    return { data: { ok: true, contact_surrogate: surrogate, local_is_canonical_a: false,
      pair_created: true, permission_ciphertext: permission }, error: null };
  } }
};
const redeemed = await resolveRedeemedPairwiseContact(supabase, url, "Local Damir");
assert.deepEqual(redeemed, { contact_surrogate: surrogate, local_is_canonical_a: false,
  shared_secret: invitationId, permission_ciphertext: permission, display_name: "Local Damir" });
assert.equal(calls.length, 1);
assert.equal(calls[0].name, "redeem-pairwise-invitation");
assert.deepEqual(calls[0].args, { body: { invitation_id: invitationId } });
assert.equal(JSON.stringify(redeemed).includes("user_id"), false);

const oldSecret = "B".repeat(43);
const existing = { contact_surrogate: surrogate, local_is_canonical_a: true, shared_secret: oldSecret };
const existingSupabase = { functions: { invoke: async () => ({ data: {
  ok: true, contact_surrogate: surrogate, local_is_canonical_a: false,
  pair_created: false, permission_ciphertext: permission
}, error: null }) } };
const refreshed = await resolveRedeemedPairwiseContact(existingSupabase,
  { ...invitation, invitation_id: "C".repeat(43) }, "Renamed", [existing]);
assert.equal(refreshed.shared_secret, oldSecret);
assert.equal(refreshed.local_is_canonical_a, true);
assert.equal(refreshed.permission_ciphertext, permission);

const missingExisting = await resolveRedeemedPairwiseContact(existingSupabase,
  { ...invitation, invitation_id: "C".repeat(43) }, "Contact", []);
assert.equal(missingExisting.shared_secret, undefined);
assert.equal(missingExisting.pair_created, undefined);

await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async () => ({ data: { ok: false, error: "failed" }, error: null }) }
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase,
  { ...invitation, user_id: "11111111-1111-4111-8111-111111111111" }));
console.log("pairwise invitation flow tests passed");
