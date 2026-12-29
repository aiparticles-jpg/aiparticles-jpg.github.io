import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { hashPairwiseInvitationId } from "../js/pairwise-identity-client.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitation = async id => ({ version: "2026-12-26", invitation_id: id });
const creatorPublicKey = "A".repeat(342);
const alias = n => n.toString(16).padStart(16, "0");
function mockSupabase({ previewSurrogate = null, redemption = null } = {}) {
  const calls = [];
  return { calls, functions: { invoke: async (_name, options) => {
    calls.push(options.body);
    if (options.body.preview) return { data: { ok: true, contact_surrogate: previewSurrogate }, error: null };
    return redemption || { data: { ok: true, contact_surrogate: alias(9), local_is_canonical_a: true, pair_created: true, creator_public_key: creatorPublicKey }, error: null };
  } } };
}

test("an invitation for an existing server pair reconstructs a missing local contact", async () => {
  const id = "N".repeat(43);
  const supabase = mockSupabase({
    previewSurrogate: alias(1),
    redemption: { data: { ok: true, contact_surrogate: alias(1), local_is_canonical_a: false,
      pair_created: false, creator_public_key: creatorPublicKey }, error: null }
  });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Имя", []);
  assert.equal(result.contact_surrogate, alias(1));
  assert.equal(result.pair_created, false);
  assert.equal(result.current_outgoing_secret, id);
  assert.deepEqual(result.peer_proposed_keys, [id]);
  assert.equal(result.peer_rsa_public_key, creatorPublicKey);
  assert.equal(result.outgoing_rotation_required, true);
  assert.equal(supabase.calls.length, 2);
  assert.equal(supabase.calls[0].preview, true);
  assert.equal(supabase.calls[1].preview, undefined);
});

test("an invitation preview resolving to a local pair is redeemed and returned as an association", async () => {
  const id = "P".repeat(43);
  const contact = { contact_surrogate: alias(3), invitation_hashes: [] };
  const supabase = mockSupabase({
    previewSurrogate: alias(3),
    redemption: { data: { ok: true, contact_surrogate: alias(3), local_is_canonical_a: true, pair_created: false, creator_public_key: creatorPublicKey }, error: null }
  });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Ignored name", [contact]);
  assert.equal(result.contact_surrogate, alias(3));
  assert.equal(result.invitation_hash, await hashPairwiseInvitationId(id));
  assert.equal(result.pair_created, false);
  assert.equal(supabase.calls.length, 2);
  assert.equal(supabase.calls[1].preview, undefined);
});

test("an invitation matching a local fingerprint is rejected even after key rotation", async () => {
  const id = "O".repeat(43), supabase = mockSupabase();
  await assert.rejects(resolveRedeemedPairwiseContact(supabase, await invitation(id), "Имя", [
    { contact_surrogate: alias(2), current_outgoing_secret: "rotated-key", invitation_hashes: [await hashPairwiseInvitationId(id)], local_is_canonical_a: true }
  ]), /pairwise_contact_already_exists/);
  assert.equal(supabase.calls.length, 0);
});

test("a new invitation creates a new pair and retains the first-message rotation bootstrap", async () => {
  const id = "Q".repeat(43), supabase = mockSupabase();
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Новый контакт", []);
  assert.equal(result.contact_surrogate, alias(9));
  assert.equal(result.current_outgoing_secret, id);
  assert.deepEqual(result.peer_proposed_keys, [id]);
  assert.equal(result.current_outgoing_secret, id);
  assert.equal(result.outgoing_rotation_required, true);
  assert.equal(result.peer_rsa_public_key, creatorPublicKey);
  assert.equal(supabase.calls.length, 2);
});

test("an atomic redemption race also reconstructs the local half when preview saw no pair", async () => {
  const id = "R".repeat(43);
  const supabase = mockSupabase({ redemption: { data: { ok: true, contact_surrogate: alias(2),
    local_is_canonical_a: true, pair_created: false, creator_public_key: creatorPublicKey }, error: null } });
  const result = await resolveRedeemedPairwiseContact(supabase, await invitation(id), "Имя", []);
  assert.equal(result.contact_surrogate, alias(2));
  assert.equal(result.pair_created, false);
  assert.equal(result.current_outgoing_secret, id);
  assert.equal(result.peer_rsa_public_key, creatorPublicKey);
  assert.equal(supabase.calls.length, 2);
  assert.equal(supabase.calls[0].preview, true);
  assert.equal(supabase.calls[1].preview, undefined);
});

test("the redemption Edge Function does not issue a second push permission for an existing pair", async () => {
  const source = await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts", import.meta.url), "utf8");
  assert.match(source, /redeem_pairwise_invitation_for_service_v2/);
  assert.match(source, /if\(row\.pair_created&&encryptedPushTarget!==null\)/);
  assert.doesNotMatch(source, /pairwise_contact_already_exists/);
});
