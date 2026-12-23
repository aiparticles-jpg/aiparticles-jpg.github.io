import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { createPairwiseRsaKeyPair, encryptPairwiseInvitationPublicKey } from "../js/pairwise-rotation-keys-v2.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { inspectPairwiseInvitation } from "../js/pairwise-identity-client.mjs";

const invitation = async id => {
  const rsa = await createPairwiseRsaKeyPair();
  return { version: "2026-12-23", invitation_id: id,
    creator_public_key_ciphertext: await encryptPairwiseInvitationPublicKey(id, rsa.publicKey) };
};
const permission = suffix => "v1." + "A".repeat(16) + "." + suffix.repeat(22);
const alias = n => n.toString(16).padStart(16, "0");
function makeSupabase({ surrogate, role = true, pairCreated = false, permissionCiphertext = permission("B") }) {
  const calls = [];
  return { calls, functions: { invoke: async (name, options) => {
    calls.push({ type: "invoke", name, options });
    if (options?.body?.preview === true) {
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
  assert.equal(supabase.calls[0].options.body.preview, true);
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
test("first redemption immediately activates its own key and retains invitation key only for inbound bootstrap", async () => {
  const id = "Q".repeat(43), surrogate = alias(3), next = permission("F");
  const supabase = makeSupabase({ surrogate, role: false, pairCreated: true, permissionCiphertext: next });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Новый контакт", []);
  assert.equal(result.contact_surrogate, surrogate);
  assert.equal(result.local_is_canonical_a, false);
  assert.equal(result.shared_secret, result.pending_outgoing_secret);
  assert.notEqual(result.shared_secret, id);
  assert.deepEqual(result.peer_proposed_keys, [id]);
  assert.equal(Object.hasOwn(result, "locally_proposed_keys"), false);
  assert.equal(result.pending_rotation_secret, id);
  assert.equal(result.pending_outgoing_secret.length, 43);
  assert.equal(result.own_rsa_private_keys.length, 1);
  assert.equal(result.pending_rotation_header.new_public_key, result.pending_outgoing_rsa_public_key);
  assert.equal(result.permission_ciphertext, next);
});
test("existing server pair without local cryptographic state is rejected before redemption", async () => {
  const supabase = makeSupabase({ surrogate: alias(4), role: true });
  await assert.rejects(
    resolveRedeemedPairwiseContact(supabase, await invitation("X".repeat(43)), "Контакт", []),
    /pairwise_existing_contact_local_state_missing/
  );
  assert.equal(supabase.calls.length, 1);
  assert.equal(supabase.calls[0].options.body.preview, true);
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
  const open = source.indexOf("await open(key,ownerSubscriptionCiphertext,");
  const redeem = source.indexOf('admin.rpc("redeem_pairwise_invitation_for_service_v2"');
  const seal = source.indexOf("permissionCiphertext=await seal(key,permission,");
  assert.ok(payload < open && open < redeem && redeem < seal);
  assert.match(source, /local_is_canonical_a:row\.local_is_canonical_a/);
  assert.match(source, /pair_created:row\.pair_created/);
  assert.match(source, /sender_surrogate_for_recipient:row\.redeemer_surrogate_for_owner/);
  assert.doesNotMatch(source, /p_expected_redeemer_surrogate_for_owner/);
  assert.match(source, /\^\[0-9a-f\]\{16\}\$/);
});
