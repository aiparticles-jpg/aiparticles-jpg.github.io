import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact
} from "../js/pairwise-invitation-flow-v2.mjs";
import { createPairwiseInvitation } from "../js/pairwise-identity-client.mjs";
import { unwrapPairwiseRotationKey } from "../js/pairwise-rotation-keys-v2.mjs";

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
assert.equal(invitation.version, "2026-12-25");
assert.equal(creationCalls.length, 1);
assert.equal(creationCalls[0].name, "create-pairwise-invitation");
assert.deepEqual(Object.keys(creationCalls[0].args.body).sort(), [
  "invitation_hash", "signed_encrypted_push_target"
]);
assert.equal(JSON.stringify(creationCalls[0].args.body).includes(invitation.invitation_id), false);
assert.equal(JSON.stringify(creationCalls[0].args.body).includes(invitation.creator_key_material.publicKey), false);

const surrogate = "0123456789abcdef";
const permission = "v2." + "A".repeat(32) + "." + "B".repeat(86);
const url = encodePairwiseInvitationUrl("https://example.test/voicelink/", invitation);
assert.equal(new URL(url).protocol, "https:");
assert.deepEqual(decodePairwiseInvitationInput(url), {
  version: invitation.version,
  invitation_id: invitation.invitation_id,
  invitation_payload_ciphertext: invitation.invitation_payload_ciphertext,
  display_name: "Damir"
});
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash), decodePairwiseInvitationInput(url));
assert.throws(() => encodePairwiseInvitationUrl("http://example.test/", invitation));
assert.throws(() => encodePairwiseInvitationUrl("https://example.test/", { ...invitation, version: "2026-12-17" }));
const insecure = new URL(url); insecure.protocol = "http:";
assert.throws(() => decodePairwiseInvitationInput(insecure.href));
assert.throws(() => decodePairwiseInvitationInput("https://example.test/#contact=broken"));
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
      pair_created: true, permission_ciphertext: permission
    }, error: null };
  } }
};
const redeemed = await resolveRedeemedPairwiseContact(supabase, url, "Local Damir");
assert.equal(redeemed.contact_surrogate, surrogate);
assert.equal(redeemed.local_is_canonical_a, false);
assert.notEqual(redeemed.shared_secret, invitation.invitation_id);
assert.match(redeemed.shared_secret, /^[A-Za-z0-9_-]{43}$/);
assert.equal(redeemed.current_outgoing_secret, redeemed.shared_secret);
assert.deepEqual(redeemed.peer_proposed_keys, [invitation.invitation_id]);
assert.equal(redeemed.pending_rotation_secret, invitation.invitation_id);
assert.equal(redeemed.outgoing_rotation_required, true);
assert.equal(redeemed.peer_rsa_public_key, invitation.creator_key_material.publicKey);
assert.equal(redeemed.pending_rotation_header.new_public_key, redeemed.own_rsa_public_key);
assert.equal(redeemed.own_rsa_private_keys.length, 1);
assert.equal(redeemed.own_rsa_private_keys[0].private_key, redeemed.own_rsa_private_key);
assert.equal(redeemed.permission_ciphertext, permission);
assert.equal(redeemed.display_name, "Local Damir");
const creatorCanUnwrap = await unwrapPairwiseRotationKey(
  invitation.creator_key_material.privateKey,
  redeemed.pending_rotation_header.wrapped_symmetric_key
);
assert.equal(creatorCanUnwrap, redeemed.shared_secret);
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
assert.equal(JSON.stringify(redeemed).includes("user_id"), false);

const { invitation: repeatInvitation } = await createInvite();
const oldSecret = "B".repeat(43);
const existing = {
  contact_surrogate: surrogate,
  local_is_canonical_a: true,
  shared_secret: oldSecret,
  own_rsa_public_key: "existing-public-key-marker",
  peer_proposed_keys: ["C".repeat(43)]
};
const existingCalls = [];
const existingSupabase = { functions: { invoke: async (name, args) => {
  existingCalls.push({ name, args });
  return { data: args.body.preview
    ? { ok: true, contact_surrogate: surrogate }
    : { ok: true, contact_surrogate: surrogate, local_is_canonical_a: true,
        pair_created: false, permission_ciphertext: permission }, error: null };
} } };
const refreshed = await resolveRedeemedPairwiseContact(
  existingSupabase, repeatInvitation, "Renamed", [existing]
);
assert.equal(refreshed.shared_secret, oldSecret);
assert.equal(refreshed.local_is_canonical_a, true);
assert.equal(refreshed.own_rsa_public_key, "existing-public-key-marker");
assert.deepEqual(refreshed.peer_proposed_keys, ["C".repeat(43)]);
assert.equal(refreshed.permission_ciphertext, permission);
assert.equal(existingCalls.length, 2);

let missingExistingCalls = 0;
const missingExistingSupabase = { functions: { invoke: async (name, args) => {
  missingExistingCalls++;
  return { data: args.body.preview
    ? { ok: true, contact_surrogate: surrogate }
    : { ok: true, contact_surrogate: surrogate, local_is_canonical_a: true,
        pair_created: false, permission_ciphertext: permission }, error: null };
} } };
await assert.rejects(resolveRedeemedPairwiseContact(
  missingExistingSupabase, repeatInvitation, "Contact", []
), /pairwise_existing_contact_local_state_missing/);
assert.equal(missingExistingCalls, 1, "missing local state must be detected before consuming the invite");

const payloadParts = invitation.invitation_payload_ciphertext.split(".");
payloadParts[2] = (payloadParts[2][0] === "A" ? "B" : "A") + payloadParts[2].slice(1);
const tampered = { ...invitation, invitation_payload_ciphertext: payloadParts.join(".") };
let tamperedRedeemCalls = 0;
await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async (name, args) => {
    if (args.body.preview) return { data: { ok: true, contact_surrogate: null }, error: null };
    tamperedRedeemCalls++;
    return { data: { ok: true }, error: null };
  } }
}, tampered));
assert.equal(tamperedRedeemCalls, 0, "payload authentication must happen before one-time redemption");

await assert.rejects(resolveRedeemedPairwiseContact({
  functions: { invoke: async () => ({ data: { ok: false, error: "failed" }, error: null }) }
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase, {
  ...invitation, user_id: "11111111-1111-4111-8111-111111111111"
}));
console.log("pairwise invitation flow and directional bootstrap tests passed");
