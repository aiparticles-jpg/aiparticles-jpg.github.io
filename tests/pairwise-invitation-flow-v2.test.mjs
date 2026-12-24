import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decodePairwiseInvitationInput, encodePairwiseInvitationUrl, resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { createPairwiseInvitation } from "../js/pairwise-identity-client.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const creationCalls = [];
const createdPackage = await createPairwiseInvitation({
  auth: { async getSession() { return { data: { session: {
    access_token: "a".repeat(32), user: { id: "11111111-1111-4111-8111-111111111111" }
  } }, error: null }; } },
  functions: { async invoke(name, args) {
    creationCalls.push({ name, args });
    return { data: { ok: true }, error: null };
  } }
});
assert.match(createdPackage.invitation_id, /^[A-Za-z0-9_-]{43}$/);
assert.equal(creationCalls.length, 1);
assert.equal(creationCalls[0].name, "create-pairwise-invitation");
assert.deepEqual(Object.keys(creationCalls[0].args.body).sort(), ["invitation_hash", "signed_encrypted_push_target"]);
assert.equal(creationCalls[0].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(createdPackage.invitation_id))),
    byte => byte.toString(16).padStart(2, "0")).join(""));
assert.equal(JSON.stringify(creationCalls[0].args.body).includes(createdPackage.invitation_id), false);
assert.equal(creationCalls[0].args.headers.Authorization, "Bearer " + "a".repeat(32));

const invitationId = "A".repeat(43), surrogate = "0123456789abcdef";
const permission = "v2."+"A".repeat(32)+"."+"B".repeat(86);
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
assert.deepEqual(Object.keys(calls[0].args.body), ["invitation_hash"]);
assert.equal(calls[0].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(invitationId))),
    byte => byte.toString(16).padStart(2, "0")).join(""));
assert.equal(JSON.stringify(calls[0].args.body).includes(invitationId), false);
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
