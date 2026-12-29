import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact,
  redeemExistingPairwiseInvitation
} from "../js/pairwise-invitation-flow-v2.mjs";
import { createPairwiseInvitation, hashPairwiseInvitationId } from "../js/pairwise-identity-client.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

async function createInvite() {
  const calls = [];
  const supabase = {
    auth: { async getSession() { return { data: { session: {
      access_token: "a".repeat(32),
      user: { id: "11111111-1111-4111-8111-111111111111" }
    } }, error: null }; } },
    functions: { async invoke(name, args) {
      calls.push({ name, args });
      return { data: { ok: true }, error: null };
    } }
  };
  return { invitation: await createPairwiseInvitation(supabase, { display_name: "Damir" }), calls };
}

const { invitation, calls: creationCalls } = await createInvite();
assert.match(invitation.invitation_id, /^[A-Za-z0-9_-]{43}$/);
assert.equal(invitation.version, "2026-12-26");
assert.equal(creationCalls.length, 1);
assert.equal(creationCalls[0].name, "create-pairwise-invitation");
assert.deepEqual(Object.keys(creationCalls[0].args.body).sort(), [
  "creator_public_key", "invitation_hash", "signed_encrypted_push_target"
]);
assert.equal(JSON.stringify(creationCalls[0].args.body).includes(invitation.invitation_id), false);
assert.equal(creationCalls[0].args.body.creator_public_key, invitation.creator_key_material.compactPublicKey);
assert.equal(JSON.stringify(creationCalls[0].args.body).includes(invitation.creator_key_material.publicKey), false);

const surrogate = "0123456789abcdef";
const permission = "v2.push_permission." + "A".repeat(32) + "." + "B".repeat(86);
const url = encodePairwiseInvitationUrl("https://example.test/voicelink/", invitation);
assert.equal(new URL(url).protocol, "https:");
assert.equal(new URL(url).hash.startsWith("#invitation="), true, "generated links use the invitation parameter");
assert.equal(new URL(url).hash.includes("contact="), false, "generated links never use the legacy contact parameter");
assert.throws(() => decodePairwiseInvitationInput(url.replace("#invitation=", "#contact=")), /invalid_invitation_link/,
  "legacy contact parameter links are rejected");
assert.deepEqual(decodePairwiseInvitationInput(url), {
  version: invitation.version,
  invitation_id: invitation.invitation_id,
  display_name: "Damir"
});
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash), decodePairwiseInvitationInput(url));
assert.throws(() => encodePairwiseInvitationUrl("http://example.test/", invitation));
assert.throws(() => encodePairwiseInvitationUrl("https://example.test/", { ...invitation, version: "2026-12-17" }));
const insecure = new URL(url); insecure.protocol = "http:";
assert.deepEqual(decodePairwiseInvitationInput(insecure.href), decodePairwiseInvitationInput(url), "HTTP invitation URLs are accepted when extracting a pasted link");
assert.throws(() => decodePairwiseInvitationInput("https://example.test/#invitation=broken"));
assert.throws(() => decodePairwiseInvitationInput(encodeURIComponent(JSON.stringify({
  version: "2026-12-17", invitation_id: "A".repeat(43)
}))));

const calls = [];
const supabase = {
  functions: { async invoke(name, args) {
    calls.push({ name, args });
    if (args.body.preview === true) return { data: { ok: true, contact_surrogate: null }, error: null };
    return { data: {
      ok: true, contact_surrogate: surrogate, local_is_canonical_a: false,
      pair_created: true, permission_ciphertext: permission,
      creator_public_key: "A".repeat(342)
    }, error: null };
  } }
};
const redeemed = await resolveRedeemedPairwiseContact(supabase, url, "Local Damir");
assert.equal(redeemed.contact_surrogate, surrogate);
assert.deepEqual(redeemed.invitation_hashes, [await hashPairwiseInvitationId(invitation.invitation_id)]);
assert.equal(redeemed.local_is_canonical_a, false);
assert.equal(redeemed.current_outgoing_secret, invitation.invitation_id);
assert.equal(redeemed.current_outgoing_secret, invitation.invitation_id);
assert.deepEqual(redeemed.peer_proposed_keys, [invitation.invitation_id]);
assert.equal(redeemed.pending_rotation_secret, undefined);
assert.equal(redeemed.pending_rotation_header, undefined);
assert.equal(redeemed.own_rsa_private_keys, undefined);
assert.equal(redeemed.outgoing_rotation_required, true);
assert.equal(redeemed.peer_rsa_public_key, "A".repeat(342));
assert.equal(redeemed.permission_ciphertext, permission);
assert.equal(redeemed.display_name, "Local Damir");
assert.equal(calls.length, 2);
assert.equal(calls[0].name, "redeem-pairwise-invitation");
assert.deepEqual(Object.keys(calls[0].args.body).sort(), ["invitation_hash", "preview"]);
assert.equal(calls[0].args.body.preview, true);
assert.equal(calls[1].name, "redeem-pairwise-invitation");
assert.deepEqual(Object.keys(calls[1].args.body), ["invitation_hash"]);
assert.equal(calls[1].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(invitation.invitation_id))),
    byte => byte.toString(16).padStart(2, "0")).join(""));
assert.equal(JSON.stringify(calls[1].args.body).includes(invitation.invitation_id), false);
assert.equal(JSON.stringify(url).includes(invitation.creator_key_material.compactPublicKey), false);
assert.equal(JSON.stringify(redeemed).includes("user_id"), false);

const existingPairWithoutLocalContactCalls = [];
const existingPairWithoutLocalContactSupabase = { functions: { invoke: async (name, args) => {
  existingPairWithoutLocalContactCalls.push({ name, args });
  if (args.body.preview === true) return { data: { ok: true, contact_surrogate: null }, error: null };
  return { data: { ok: true, contact_surrogate: "fedcba9876543210",
    local_is_canonical_a: true, pair_created: false, permission_ciphertext: null,
    creator_public_key: "C".repeat(342) }, error: null };
} } };
const recovered = await resolveRedeemedPairwiseContact(
  existingPairWithoutLocalContactSupabase, invitation, "Recovered contact", [], "fedcba9876543210"
);
assert.equal(recovered.contact_surrogate, "fedcba9876543210");
assert.deepEqual(recovered.invitation_hashes, [await hashPairwiseInvitationId(invitation.invitation_id)]);
assert.equal(recovered.local_is_canonical_a, true);
assert.equal(recovered.current_outgoing_secret, invitation.invitation_id);
assert.deepEqual(recovered.peer_proposed_keys, [invitation.invitation_id]);
assert.equal(recovered.peer_rsa_public_key, "C".repeat(342));
assert.equal(recovered.outgoing_rotation_required, true);
assert.equal(recovered.pair_created, false);
assert.equal(Object.keys(recovered).includes("pair_created"), false,
  "server-only redemption metadata must not become a persisted contact field");
assert.equal(recovered.permission_ciphertext, undefined);
assert.equal(recovered.display_name, "Recovered contact");
assert.equal(existingPairWithoutLocalContactCalls.length, 1);
assert.equal(existingPairWithoutLocalContactCalls[0].name, "redeem-pairwise-invitation");

const dedupeCalls = [];
const dedupeSupabase = { functions: { invoke: async (name, args) => {
  dedupeCalls.push({ name, args });
  return { data: { ok: true, contact_surrogate: "fedcba9876543210", local_is_canonical_a: false,
    pair_created: true, permission_ciphertext: permission, creator_public_key: "A".repeat(342) }, error: null };
} } };
await resolveRedeemedPairwiseContact(dedupeSupabase, invitation, "No duplicate preview", [], null);
assert.equal(dedupeCalls.length, 1, "a preview already obtained by the Add Contact UI must not be requested again");
assert.deepEqual(Object.keys(dedupeCalls[0].args.body), ["invitation_hash"]);

const { invitation: repeatInvitation } = await createInvite();
const repeatInvitationHash = await hashPairwiseInvitationId(repeatInvitation.invitation_id);
const existing = {
  contact_surrogate: surrogate,
  local_is_canonical_a: true,
  current_outgoing_secret: "B".repeat(43),
  invitation_hashes: [repeatInvitationHash],
  own_rsa_public_key: "existing-public-key-marker"
};
const existingCalls = [];
const existingSupabase = { functions: { invoke: async (name, args) => {
  existingCalls.push({ name, args });
  return { data: { ok: true, contact_surrogate: surrogate }, error: null };
} } };
await assert.rejects(resolveRedeemedPairwiseContact(
  existingSupabase, repeatInvitation, "Renamed", [existing]
), /pairwise_contact_already_exists/);
assert.equal(existingCalls.length, 0, "a locally known invitation fingerprint must reject the repeat before any server request");

const freshRepeat = await createInvite();
const freshRepeatHash = await hashPairwiseInvitationId(freshRepeat.invitation.invitation_id);
const existingPairContact = { contact_surrogate: surrogate, invitation_hashes: [repeatInvitationHash] };
const standardRedemptionCalls = [];
const existingPairSupabase = { functions: { invoke: async (name, args) => {
  standardRedemptionCalls.push({ name, args });
  return { data: { ok: true, contact_surrogate: surrogate, local_is_canonical_a: true,
    pair_created: false, permission_ciphertext: null, creator_public_key: "A".repeat(342) }, error: null };
} } };
const association = await redeemExistingPairwiseInvitation(existingPairSupabase, freshRepeat.invitation, existingPairContact);
assert.equal(association.contact_surrogate, surrogate);
assert.equal(association.invitation_hash, freshRepeatHash);
assert.equal(association.alreadyKnown, false);
assert.equal(standardRedemptionCalls.length, 1);
assert.equal(standardRedemptionCalls[0].name, "redeem-pairwise-invitation");
assert.deepEqual(Object.keys(standardRedemptionCalls[0].args.body), ["invitation_hash"]);
assert.equal(JSON.stringify(association).includes("permission"), false);

const rotatedInvitationHash = repeatInvitationHash;
const rotatedExisting = { ...existing, current_outgoing_secret: "C".repeat(43), invitation_hashes: [rotatedInvitationHash] };
const consumedInviteCalls = [];
await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async (...args) => { consumedInviteCalls.push(args); throw new Error("invitation_invalid_or_already_used"); } }
}, repeatInvitation, "Renamed", [rotatedExisting]), /pairwise_contact_already_exists/);
assert.equal(consumedInviteCalls.length, 0,
  "a contact must still match its original invitation after its bootstrap secret has rotated");

assert.ok(url.length < 120, "compact invitation URL should remain below 120 characters");

assert.throws(() => decodePairwiseInvitationInput("#invitation=" + "A".repeat(43) + "&payload=" + "x".repeat(400)),
  "invitation URLs must not accept embedded payload fields");

await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async () => ({ data: { ok: false, error: "failed" }, error: null }) }
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase, {
  ...invitation, user_id: "11111111-1111-4111-8111-111111111111"
}));
console.log("pairwise invitation flow and directional bootstrap tests passed");
