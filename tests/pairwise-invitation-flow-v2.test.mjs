import assert from "node:assert/strict";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact,
  resolveCreatedPairwiseContact
} from "../js/pairwise-invitation-flow-v2.mjs";
import { hashPairwiseInvitationId } from "../js/pairwise-identity-client.mjs";

const invitationId = "A".repeat(43);
const surrogate = "a".repeat(64);
const context = "b".repeat(64);
const hash = await hashPairwiseInvitationId(invitationId);
const invitation = { version: "2026-12-17", invitation_id: invitationId, display_name: "Damir" };
const url = encodePairwiseInvitationUrl("https://example.test/voicelink/", invitation);
assert.equal(new URL(url).protocol, "https:");
assert.deepEqual(decodePairwiseInvitationInput(url), invitation);
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash), invitation);
assert.throws(() => encodePairwiseInvitationUrl("http://example.test/", invitation));
assert.throws(() => encodePairwiseInvitationUrl("https://example.test/", { ...invitation, version: "2026-12-16" }));
const insecureUrl = new URL(url); insecureUrl.protocol = "http:";
assert.throws(() => decodePairwiseInvitationInput(insecureUrl.href));
assert.throws(() => decodePairwiseInvitationInput("https://example.test/#contact=broken"));

const contactRow = {
  contact_surrogate: surrogate,
  conversation_context: context,
  local_is_canonical_a: false,
  invitation_key_hash: hash
};
const calls = [];
const supabase = {
  async rpc(name, args) {
    calls.push({ name, args });
    if (name === "redeem_pairwise_invitation_v2") return {
      data: [{ contact_surrogate: surrogate, conversation_context: context, invitation_key_hash: hash }],
      error: null
    };
    if (name === "get_pairwise_contacts_v2") return { data: [contactRow], error: null };
    throw new Error("unexpected_rpc:" + name);
  }
};

const redeemed = await resolveRedeemedPairwiseContact(supabase, url, "Local Damir");
assert.deepEqual(redeemed, {
  contact_surrogate: surrogate,
  conversation_context: context,
  local_is_canonical_a: false,
  shared_secret: invitationId,
  invitation_key_hash: hash,
  display_name: "Local Damir"
});
assert.equal(calls[0].name, "redeem_pairwise_invitation_v2");
assert.deepEqual(calls[0].args, { p_invitation_id: invitationId });
assert.equal(calls[1].name, "get_pairwise_contacts_v2");
assert.equal(JSON.stringify(redeemed).includes("user_id"), false);

const created = await resolveCreatedPairwiseContact({
  rpc: async name => name === "get_pairwise_contacts_v2"
    ? { data: [{ ...contactRow, local_is_canonical_a: true }], error: null }
    : { data: null, error: new Error("unexpected_rpc") }
}, invitation, "Created contact");
assert.equal(created.local_is_canonical_a, true);
assert.equal(created.shared_secret, invitationId);
assert.equal(created.display_name, "Created contact");

await assert.rejects(resolveCreatedPairwiseContact({
  rpc: async () => ({ data: [], error: null })
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact({
  rpc: async name => name === "redeem_pairwise_invitation_v2"
    ? { data: [{ contact_surrogate: surrogate, conversation_context: context, invitation_key_hash: hash }], error: null }
    : { data: [], error: null }
}, invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase, {
  version: "2026-12-17",
  invitation_id: invitationId,
  user_id: "11111111-1111-4111-8111-111111111111"
}));
console.log("pairwise first-contact invitation flow tests passed");
