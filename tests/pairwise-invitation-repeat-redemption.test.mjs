import test from "node:test";
import assert from "node:assert/strict";
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs?v=9";
import { derivePairwiseContactSurrogate } from "../js/pairwise-identity-client.mjs?v=9";

const invitation = id => ({ version: "2026-12-17", invitation_id: id });
const permission = suffix => "v1." + "A".repeat(16) + "." + suffix.repeat(22);

function makeSupabase({ surrogate, role = true, permissionCiphertext = permission("B") }) {
  const calls = [];
  return {
    calls,
    functions: {
      invoke: async (name, options) => {
        calls.push({ type: "invoke", name, options });
        return { data: {
          ok: true,
          contact_surrogate: surrogate,
          permission_ciphertext: permissionCiphertext
        }, error: null };
      }
    },
    rpc: async name => {
      calls.push({ type: "rpc", name });
      assert.equal(name, "get_pairwise_contacts_v2");
      return { data: [{ contact_surrogate: surrogate, local_is_canonical_a: role }], error: null };
    }
  };
}

test("repeat redemption reuses the stable contact and old E2EE secret while replacing push permission", async () => {
  const newInvitationId = "N".repeat(43);
  const oldSharedSecret = "O".repeat(43);
  const stableSurrogate = "a".repeat(64);
  const oldPermission = permission("C");
  const nextPermission = permission("D");
  const supabase = makeSupabase({ surrogate: stableSurrogate, role: true, permissionCiphertext: nextPermission });
  const localContacts = [{
    contact_surrogate: stableSurrogate,
    local_is_canonical_a: true,
    shared_secret: oldSharedSecret,
    permission_ciphertext: oldPermission,
    display_name: "Дамир"
  }];

  const result = await resolveRedeemedPairwiseContact(
    supabase, invitation(newInvitationId), "Новое имя", localContacts
  );

  assert.equal(result.contact_surrogate, stableSurrogate);
  assert.equal(result.shared_secret, oldSharedSecret);
  assert.equal(result.local_is_canonical_a, true);
  assert.equal(result.permission_ciphertext, nextPermission);
  assert.equal(result.display_name, "Новое имя");
  assert.equal(supabase.calls.filter(call => call.type === "invoke").length, 1);
});

test("repeat redemption without a new owner subscription keeps the existing push permission", async () => {
  const stableSurrogate = "b".repeat(64);
  const oldPermission = permission("E");
  const supabase = makeSupabase({
    surrogate: stableSurrogate,
    role: false,
    permissionCiphertext: null
  });
  const result = await resolveRedeemedPairwiseContact(
    supabase,
    invitation("P".repeat(43)),
    "Контакт",
    [{
      contact_surrogate: stableSurrogate,
      local_is_canonical_a: false,
      shared_secret: "S".repeat(43),
      permission_ciphertext: oldPermission
    }]
  );
  assert.equal(result.shared_secret, "S".repeat(43));
  assert.equal(result.permission_ciphertext, oldPermission);
  assert.equal(result.local_is_canonical_a, false);
});

test("first redemption derives a new contact and uses its invitation ID as the shared secret", async () => {
  const newInvitationId = "Q".repeat(43);
  const stableSurrogate = await derivePairwiseContactSurrogate(newInvitationId, false);
  const nextPermission = permission("F");
  const supabase = makeSupabase({
    surrogate: stableSurrogate,
    role: false,
    permissionCiphertext: nextPermission
  });
  const result = await resolveRedeemedPairwiseContact(
    supabase, invitation(newInvitationId), "Новый контакт", []
  );
  assert.equal(result.contact_surrogate, stableSurrogate);
  assert.equal(result.shared_secret, newInvitationId);
  assert.equal(result.local_is_canonical_a, false);
  assert.equal(result.permission_ciphertext, nextPermission);
});

test("repeat redemption fails closed when local and server pair roles disagree", async () => {
  const stableSurrogate = "c".repeat(64);
  const supabase = makeSupabase({ surrogate: stableSurrogate, role: true });
  await assert.rejects(
    resolveRedeemedPairwiseContact(
      supabase,
      invitation("R".repeat(43)),
      "Контакт",
      [{
        contact_surrogate: stableSurrogate,
        local_is_canonical_a: false,
        shared_secret: "T".repeat(43)
      }]
    ),
    /existing_pairwise_contact_credentials_mismatch/
  );
});

test("redemption fails closed if the server surrogate is absent from the authenticated pair list", async () => {
  const supabase = makeSupabase({ surrogate: "d".repeat(64) });
  supabase.rpc = async () => ({ data: [], error: null });
  await assert.rejects(
    resolveRedeemedPairwiseContact(
      supabase, invitation("U".repeat(43)), "Контакт", []
    ),
    /redeemed_pairwise_contact_not_resolved/
  );
});
