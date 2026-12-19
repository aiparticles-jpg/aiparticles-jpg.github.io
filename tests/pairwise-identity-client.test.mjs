import assert from "node:assert/strict";
import {
  createPairwiseInvitation,
  parsePairwiseInvitationPackage,
  redeemPairwiseInvitation,
  issuePairwisePushPermissions,
  loadMyPairwisePushPermissions,
  mapLegacyPairwiseContacts,
  hashPairwiseInvitationId,
  loadMyPairwiseContacts
} from "../js/pairwise-identity-client.mjs";

const invitationId = "A".repeat(43);
const surrogate = "a".repeat(64);
const context = "b".repeat(64);
const permission = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const invitationHash = await hashPairwiseInvitationId(invitationId);

let rpcCalls = [];
const supabase = {
  async rpc(name, args) {
    rpcCalls.push({ name, args });
    if (name === "create_pairwise_invitation_v2") return { data: invitationId, error: null };
    if (name === "redeem_pairwise_invitation_v2") return {
      data: [{ contact_surrogate: surrogate, conversation_context: context, invitation_key_hash: invitationHash }],
      error: null
    };
    if (name === "get_my_push_permissions_v1") return {
      data: [{ contact_surrogate: surrogate, permission_ciphertext: permission }],
      error: null
    };
    if (name === "get_pairwise_contacts_v2") return {
      data: [{ contact_surrogate: surrogate, conversation_context: context,
        local_is_canonical_a: true, invitation_key_hash: invitationHash }],
      error: null
    };
    if (name === "map_legacy_pairwise_contacts_v1") return {
      data: [
        { input_index: 2, is_linked: false, contact_surrogate: null, conversation_context: null, local_is_canonical_a: null },
        { input_index: 1, is_linked: true, contact_surrogate: surrogate, conversation_context: context, local_is_canonical_a: true }
      ],
      error: null
    };
    throw new Error("unexpected_rpc");
  },
  functions: {
    async invoke(name, args) {
      assert.equal(name, "issue-push-permissions");
      assert.deepEqual(args, { body: { contact_surrogate: surrogate } });
      return { data: { ok: true, stored: true }, error: null };
    }
  }
};

const pkg = await createPairwiseInvitation(supabase, { display_name: "Damir" });
assert.deepEqual(pkg, {
  version: "2026-12-17",
  invitation_id: invitationId,
  display_name: "Damir"
});
assert.equal(Object.hasOwn(pkg, "user_id"), false);
assert.equal(Object.hasOwn(pkg, "subscription_id"), false);

assert.deepEqual(parsePairwiseInvitationPackage(pkg), pkg);
assert.throws(() => parsePairwiseInvitationPackage({ ...pkg, user_id: "11111111-1111-4111-8111-111111111111" }));
assert.throws(() => parsePairwiseInvitationPackage({ version: pkg.version, invitation_id: invitationId, push_subscription_id: "secret" }));

const redeemed = await redeemPairwiseInvitation(supabase, pkg);
assert.deepEqual(redeemed, {
  contact_surrogate: surrogate,
  conversation_context: context,
  invitation_key_hash: invitationHash
});
assert.equal(Object.hasOwn(redeemed, "peer_id"), false);
assert.equal(rpcCalls[1].name, "redeem_pairwise_invitation_v2");
assert.deepEqual(rpcCalls[1].args, { p_invitation_id: invitationId });
assert.equal(redeemed.invitation_key_hash, invitationHash);
assert.deepEqual(await loadMyPairwiseContacts(supabase), [{
  contact_surrogate: surrogate, conversation_context: context,
  local_is_canonical_a: true, invitation_key_hash: invitationHash
}]);

assert.deepEqual(await issuePairwisePushPermissions(supabase, surrogate), { ok: true, stored: true });
assert.deepEqual(await loadMyPairwisePushPermissions(supabase), [{
  contact_surrogate: surrogate,
  permission_ciphertext: permission
}]);

const legacyIds = [
  "11111111-1111-4111-8111-111111111111",
  "33333333-3333-4333-8333-333333333333"
];
assert.deepEqual(await mapLegacyPairwiseContacts(supabase, legacyIds), [
  { legacy_user_id: legacyIds[1], is_linked: false },
  { legacy_user_id: legacyIds[0], is_linked: true,
    contact_surrogate: surrogate, conversation_context: context, local_is_canonical_a: true }
]);
assert.deepEqual(rpcCalls.at(-1), {
  name: "map_legacy_pairwise_contacts_v1",
  args: { p_peer_ids: legacyIds }
});
await assert.rejects(mapLegacyPairwiseContacts(supabase, [legacyIds[0], legacyIds[0]]));
await assert.rejects(mapLegacyPairwiseContacts(supabase, ["not-a-uuid"]));
await assert.rejects(mapLegacyPairwiseContacts({
  rpc: async () => ({ data: [{ input_index: 1, is_linked: true,
    contact_surrogate: "bad", conversation_context: context, local_is_canonical_a: true }], error: null })
}, [legacyIds[0]]));

await assert.rejects(createPairwiseInvitation({
  rpc: async () => ({ data: "bad", error: null })
}));
await assert.rejects(redeemPairwiseInvitation(supabase, { version: pkg.version, invitation_id: "bad" }));
await assert.rejects(issuePairwisePushPermissions(supabase, "bad"));
await assert.rejects(loadMyPairwisePushPermissions({
  rpc: async () => ({ data: [{ contact_surrogate: "bad", permission_ciphertext: permission }], error: null })
}));

console.log("pairwise invitation and push client adapter tests passed");
