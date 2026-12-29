import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const [schema, verify, createEdge, redeemEdge, submitEdge, permissionEdge] = await Promise.all([
  read("supabase/schema.sql"),
  read("supabase/verify-schema.sql"),
  read("supabase/functions/create-pairwise-invitation/index.ts"),
  read("supabase/functions/redeem-pairwise-invitation/index.ts"),
  read("supabase/functions/submit-pairwise-message/index.ts"),
  read("supabase/functions/create-permission/index.ts")
]);

const functionBlock = name => {
  const start = schema.indexOf("function public." + name);
  assert.notEqual(start, -1, "schema.sql must define " + name);
  const end = schema.indexOf("$function$;", start);
  assert.notEqual(end, -1, name + " must have a complete function body");
  return schema.slice(start, end + "$function$;".length).toLowerCase().replace(/\s+/g, " ");
};

test("invitation creation stores only the hash and opaque payload", () => {
  const create = functionBlock("create_pairwise_invitation_with_payload_v1");
  assert.match(create, /p_invitation_hash text/);
  assert.match(create, /p_invitation_payload jsonb/);
  assert.match(create, /p_invitation_hash !~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(create, /decode\(p_invitation_hash, 'hex'\)/);
  assert.match(create, /insert into private\.pairwise_invitation_bindings \(token_hash, owner_id, invitation_payload\)/);
  assert.doesNotMatch(create, /invitation_id|gen_random_bytes/);
  assert.match(createEdge, /invitation_hash/);
  assert.doesNotMatch(createEdge, /invitation_id\s*:/);
  assert.match(createEdge, /creator_public_key/);
  assert.match(createEdge, /\[A-Za-z0-9_-\]\{342\}/);
  assert.match(createEdge, />512/);
  assert.match(create, /p_invitation_payload::text\) > 512/);
  assert.match(schema, /pairwise_invitation_payload_size_check check \(char_length\(invitation_payload::text\) <= 512\)/);
});

test("preview and redemption accept the hash; redemption consumes it atomically", () => {
  const preview = functionBlock("inspect_pairwise_invitation_for_service_v1");
  const payload = functionBlock("get_pairwise_invitation_payload_for_service_v1");
  const redeem = functionBlock("redeem_pairwise_invitation_for_service_v2");
  for (const fn of [preview, payload, redeem]) {
    assert.match(fn, /p_invitation_hash text/);
    assert.match(fn, /decode\(p_invitation_hash, 'hex'\)/);
    assert.doesNotMatch(fn, /p_invitation_id|convert_to\(p_invitation_id/);
  }
  assert.match(redeem, /for update/);
  assert.match(redeem, /if not found then/);
  assert.match(redeem, /v_pair_created := true/);
  assert.doesNotMatch(redeem, /pairwise_contact_already_exists/);
  assert.match(redeem, /delete from private\.pairwise_invitation_bindings/);
  assert.match(redeem, /gen_random_bytes\(8\)/);
  assert.match(redeem, /redeemer_surrogate_for_owner/);
  assert.match(redeemEdge, /p_invitation_hash:invitationHash/);
  assert.doesNotMatch(redeemEdge, /p_invitation_id/);
});

test("pairwise contact identity uses two independent random 64-bit directional surrogates", () => {
  const contacts = schema.slice(
    schema.indexOf("create table private.pairwise_contacts"),
    schema.indexOf(");", schema.indexOf("create table private.pairwise_contacts")) + 2
  ).toLowerCase();
  assert.match(contacts, /user_a_surrogate_for_b text not null/);
  assert.match(contacts, /user_b_surrogate_for_a text not null/);
  assert.match(contacts, /\[0-9a-f\]\{16\}/);
  assert.match(functionBlock("redeem_pairwise_invitation_for_service_v2"), /gen_random_bytes\(8\)/);
});

test("caller-issued permissions remain encrypted payload items while invitation-issued permissions stay inside redemption", () => {
  const resolver = functionBlock("resolve_pairwise_push_permission_target_v1");
  const submit = functionBlock("submit_pairwise_message_v1");
  assert.match(resolver, /sender_surrogate_for_recipient/);
  assert.match(submit, /v_item_types/);\n  assert.match(submit, /invalid_pairwise_payload_item_order/);
  assert.match(submit, /v_existing\.payload is distinct from p_payload/);
  assert.doesNotMatch(submit, /update private\.pairwise_inbox_messages/);
  assert.doesNotMatch(submitEdge, /extractVerifiedEncryptedPushTarget|signPairwisePushPermission/);
  assert.match(permissionEdge, /verifyTarget/);
  assert.match(permissionEdge, /signPairwisePushPermission/);
  assert.match(permissionEdge, /resolve_pairwise_push_permission_target_v1/);
  assert.match(submitEdge, /payload\\.v!==3/);\n  assert.match(submitEdge, /payload\\.items/);
  assert.match(redeemEdge, /signPairwisePushPermission\(encryptedPushTarget,row\.redeemer_surrogate_for_owner,user\.id\)/);
  assert.doesNotMatch(redeemEdge, /functions\/v1\/create-permission|permission_recipient/);
  assert.match(redeemEdge, /creator_public_key:redeemedPayload\.creator_public_key/);
  assert.match(redeemEdge, /row\.invitation_payload/);
});

test("clean-install verification lists current SQL functions and rejects retired helpers", () => {
  assert.match(verify, /public\.create_pairwise_invitation_with_payload_v1/);
  assert.match(verify, /public\.redeem_pairwise_invitation_for_service_v2/);
  assert.match(verify, /public\.resolve_pairwise_push_permission_target_v1/);
  assert.match(verify, /retired VoiceLink SQL function still exists/);
  assert.match(verify, /get_pairwise_sender_heads_v1/);
});
