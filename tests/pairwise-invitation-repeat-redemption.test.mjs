import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { inspectPairwiseInvitation } from "../js/pairwise-identity-client.mjs";
import {
  createPairwiseRsaKeyPair,
  encryptPairwiseInvitationPayload
} from "../js/pairwise-rotation-keys-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitation = async id => {
  const creator = await createPairwiseRsaKeyPair();
  return {
    version: "2026-12-25",
    invitation_id: id,
    invitation_payload_ciphertext: await encryptPairwiseInvitationPayload(
      id, { creator_public_key: creator.publicKey }
    )
  };
};
const permission = suffix => "v2." + "A".repeat(32) + "." + suffix.repeat(86);
const alias = n => n.toString(16).padStart(16, "0");
function makeSupabase({ surrogate, role = true, pairCreated = false, permissionCiphertext = permission("B") }) {
  const calls = [];
  return { calls, functions: { invoke: async (name, options) => {
    calls.push({ type: "invoke", name, options });
    if (options.body.preview) {
      return { data: { ok: true, contact_surrogate: pairCreated ? null : surrogate }, error: null };
    }
    return { data: { ok: true, contact_surrogate: surrogate, local_is_canonical_a: role,
      pair_created: pairCreated, permission_ciphertext: permissionCiphertext }, error: null };
  } } };
}
test("repeat redemption preserves the original shared secret and updates push permission", async () => {
  const newId = "N".repeat(43), oldSecret = "O".repeat(43), surrogate = alias(1), next = permission("D");
  const supabase = makeSupabase({ surrogate, role: true, permissionCiphertext: next });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(newId), "Новое имя", [
    { contact_surrogate: surrogate, local_is_canonical_a: true, shared_secret: oldSecret, permission_ciphertext: permission("C") }
  ]);
  assert.equal(result.contact_surrogate, surrogate);
  assert.equal(result.shared_secret, oldSecret);
  assert.equal(result.local_is_canonical_a, true);
  assert.equal(result.permission_ciphertext, next);
  assert.equal(Object.hasOwn(result, "invitation_key_hash"), false);
  assert.equal(supabase.calls.length, 2);
});
test("repeat redemption without a new subscription preserves the old push permission", async () => {
  const secret = "S".repeat(43), surrogate = alias(2), old = permission("E");
  const supabase = makeSupabase({ surrogate, role: false, permissionCiphertext: null });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation("P".repeat(43)), "Контакт", [
    { contact_surrogate: surrogate, local_is_canonical_a: false, shared_secret: secret, permission_ciphertext: old }
  ]);
  assert.equal(result.shared_secret, secret);
  assert.equal(result.permission_ciphertext, old);
});
test("first redemption keeps the invitation secret until Outbox prepares the first directional rotation", async () => {
  const id = "Q".repeat(43), surrogate = alias(3), next = permission("F");
  const supabase = makeSupabase({ surrogate, role: false, pairCreated: true, permissionCiphertext: next });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Новый контакт", []);
  assert.equal(result.contact_surrogate, surrogate);
  assert.equal(result.local_is_canonical_a, false);
  assert.equal(result.shared_secret, id);
  assert.deepEqual(result.peer_proposed_keys, [id]);
  assert.equal(result.current_outgoing_secret, id);
  assert.equal(result.peer_rsa_public_key.length > 300, true);
  assert.equal(result.pending_rotation_secret, undefined);
  assert.equal(result.pending_rotation_header, undefined);
  assert.equal(result.own_rsa_private_key, undefined);
  assert.equal(result.outgoing_rotation_required, true);
  assert.equal(result.permission_ciphertext, next);
});
test("repeat redemption fails closed when the local pair snapshot is stale", async () => {
  const supabase = makeSupabase({ surrogate: alias(4), role: true });
  await assert.rejects(resolveRedeemedPairwiseContact(
    supabase, await invitation("X".repeat(43)), "Контакт", []
  ), /pairwise_existing_contact_local_state_missing/);
  assert.equal(supabase.calls.length, 1, "must not consume the invite if the local existing pair is missing");
});
test("role mismatch in an existing local pair fails closed", async () => {
  const supabase = makeSupabase({ surrogate: alias(5), role: true });
  await assert.rejects(resolveRedeemedPairwiseContact(supabase, await invitation("R".repeat(43)), "Контакт", [
    { contact_surrogate: alias(5), local_is_canonical_a: false, shared_secret: "T".repeat(43) }
  ]), /existing_pairwise_contact_credentials_mismatch/);
});
test("preview returns existing random alias and null for a new pair", async () => {
  const existing = alias(7); let request;
  const supabase = { functions: { invoke: async (name, options) => {
    request = { name, options }; return { data: { ok: true, contact_surrogate: existing }, error: null };
  } } };
  assert.equal(await inspectPairwiseInvitation(supabase, await invitation("V".repeat(43))), existing);
  assert.equal(request.options.body.preview, true);
  const fresh = { functions: { invoke: async () => ({ data: { ok: true, contact_surrogate: null }, error: null }) } };
  assert.equal(await inspectPairwiseInvitation(fresh, await invitation("W".repeat(43))), null);
});
test("redemption returns pair role and creation status after push permission is prepared", async () => {
  const source = await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts", import.meta.url), "utf8");
  const payload = source.indexOf('admin.rpc("get_pairwise_invitation_payload_for_service_v1"');
  const redeem = source.indexOf('admin.rpc("redeem_pairwise_invitation_for_service_v2"');
  const localPermission = source.indexOf("permissionCiphertext=await signPairwisePushPermission(");
  assert.ok(payload < redeem && redeem < localPermission);
  assert.equal(source.includes("/v2/permission"), false);
  assert.equal(source.includes("signal-backend-9tai.onrender.com"), false);
  assert.match(source, /encryptedPushTarget=invitationPayload\.encrypted_push_target/);
  assert.doesNotMatch(source, /ownerSubscriptionCiphertext|await open\(|await seal\(/);
  assert.match(source, /local_is_canonical_a:row\.local_is_canonical_a/);
  assert.match(source, /pair_created:row\.pair_created/);
  assert.doesNotMatch(source, /resolve_pairwise_push_sender_surrogate_v1/);
  assert.match(source, /signPairwisePushPermission\(encryptedPushTarget,row\.redeemer_surrogate_for_owner,user\.id\)/);
  assert.match(source, /row\.redeemer_surrogate_for_owner/);
  assert.match(source, /p_invitation_hash:invitationHash/);
  assert.doesNotMatch(source, /p_invitation_id:|const invitationId=body\?\.invitation_id/);
  assert.doesNotMatch(source, /p_expected_redeemer_surrogate_for_owner/);
  assert.match(source, /\^\[0-9a-f\]\{16\}\$/);
});
