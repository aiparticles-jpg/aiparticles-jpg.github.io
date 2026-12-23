import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { createPairwiseRsaKeyPair, encryptPairwiseInvitationPayload } from "../js/pairwise-rotation-keys-v2.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs";
import { inspectPairwiseInvitation } from "../js/pairwise-identity-client.mjs";

const invitation = async id => {
  const rsa = await createPairwiseRsaKeyPair();
  const packageData = {version:"2026-12-23",invitation_id:id};
  const ciphertext = await encryptPairwiseInvitationPayload(id,{creator_public_key:rsa.publicKey});
  return {packageData,ciphertext};
};
const permission = suffix => "v1." + "A".repeat(16) + "." + suffix.repeat(22);
const alias = n => n.toString(16).padStart(16, "0");
function makeSupabase({ surrogate, payloadCiphertext, role = true, pairCreated = false, permissionCiphertext = permission("B") }) {
  const calls = [];
  return { calls, functions: { invoke: async (name, options) => {
    calls.push({ type:"invoke",name,options });
    if (options?.body?.preview === true) {
      return {data:{ok:true,contact_surrogate:pairCreated?null:surrogate,
        invitation_payload_ciphertext:payloadCiphertext},error:null};
    }
    return {data:{ok:true,contact_surrogate:surrogate,local_is_canonical_a:role,
      pair_created:pairCreated,permission_ciphertext:permissionCiphertext},error:null};
  } } };
}
test("repeat redemption preserves the original shared secret and updates push permission", async () => {
  const newId="N".repeat(43),oldSecret="O".repeat(43),surrogate=alias(1),next=permission("D");
  const invite=await invitation(newId);
  const supabase=makeSupabase({surrogate,payloadCiphertext:invite.ciphertext,role:true,permissionCiphertext:next});
  const result=await resolveRedeemedPairwiseContact(supabase,invite.packageData,"Новое имя",[
    {contact_surrogate:surrogate,local_is_canonical_a:true,shared_secret:oldSecret,permission_ciphertext:permission("C")}
  ]);
  assert.equal(result.contact_surrogate,surrogate);
  assert.equal(result.shared_secret,oldSecret);
  assert.equal(result.local_is_canonical_a,true);
  assert.equal(result.permission_ciphertext,next);
  assert.equal(Object.hasOwn(result,"invitation_key_hash"),false);
  assert.equal(supabase.calls.length,2);
  assert.equal(supabase.calls[0].options.body.preview,true);
  assert.equal(supabase.calls[1].options.body.expected_payload_ciphertext,invite.ciphertext);
});
test("repeat redemption without a new subscription preserves the old push permission", async () => {
  const secret="S".repeat(43),surrogate=alias(2),old=permission("E");
  const invite=await invitation("P".repeat(43));
  const supabase=makeSupabase({surrogate,payloadCiphertext:invite.ciphertext,role:false,permissionCiphertext:null});
  const result=await resolveRedeemedPairwiseContact(supabase,invite.packageData,"Контакт",[
    {contact_surrogate:surrogate,local_is_canonical_a:false,shared_secret:secret,permission_ciphertext:old}
  ]);
  assert.equal(result.shared_secret,secret);
  assert.equal(result.permission_ciphertext,old);
});
test("first redemption immediately activates its own key and retains invitation key only for inbound bootstrap", async () => {
  const id="Q".repeat(43),surrogate=alias(3),next=permission("F");
  const invite=await invitation(id);
  const supabase=makeSupabase({surrogate,payloadCiphertext:invite.ciphertext,role:false,pairCreated:true,permissionCiphertext:next});
  const result=await resolveRedeemedPairwiseContact(supabase,invite.packageData,"Новый контакт",[]);
  assert.equal(result.contact_surrogate,surrogate);
  assert.equal(result.local_is_canonical_a,false);
  assert.equal(result.shared_secret,result.pending_outgoing_secret);
  assert.notEqual(result.shared_secret,id);
  assert.deepEqual(result.peer_proposed_keys,[id]);
  assert.equal(Object.hasOwn(result,"locally_proposed_keys"),false);
  assert.equal(result.pending_rotation_secret,id);
  assert.equal(result.pending_outgoing_secret.length,43);
  assert.equal(result.own_rsa_private_keys.length,1);
  assert.equal(result.pending_rotation_header.new_public_key,result.pending_outgoing_rsa_public_key);
  assert.equal(result.permission_ciphertext,next);
});
test("existing server pair without local cryptographic state is rejected before redemption", async () => {
  const invite=await invitation("X".repeat(43));
  const supabase=makeSupabase({surrogate:alias(4),payloadCiphertext:invite.ciphertext,role:true});
  await assert.rejects(resolveRedeemedPairwiseContact(supabase,invite.packageData,"Контакт",[]),
    /pairwise_existing_contact_local_state_missing/);
  assert.equal(supabase.calls.length,1);
  assert.equal(supabase.calls[0].options.body.preview,true);
});
test("role mismatch in an existing local pair fails closed", async () => {
  const invite=await invitation("R".repeat(43));
  const supabase=makeSupabase({surrogate:alias(5),payloadCiphertext:invite.ciphertext,role:true});
  await assert.rejects(resolveRedeemedPairwiseContact(supabase,invite.packageData,"Контакт",[
    {contact_surrogate:alias(5),local_is_canonical_a:false,shared_secret:"T".repeat(43)}
  ]),/existing_pairwise_contact_credentials_mismatch/);
});
test("preview returns existing random alias and null for a new pair", async () => {
  const existing=alias(7);
  const invite=await invitation("V".repeat(43));
  let request;
  const supabase={functions:{invoke:async(name,options)=>{
    request={name,options};
    return {data:{ok:true,contact_surrogate:existing,invitation_payload_ciphertext:invite.ciphertext},error:null};
  }}};
  const inspected=await inspectPairwiseInvitation(supabase,invite.packageData);
  assert.equal(inspected.contact_surrogate,existing);
  assert.equal(inspected.invitation_payload_ciphertext,invite.ciphertext);
  assert.equal(request.options.body.preview,true);
  const freshInvite=await invitation("W".repeat(43));
  const fresh={functions:{invoke:async()=>({data:{ok:true,contact_surrogate:null,
    invitation_payload_ciphertext:freshInvite.ciphertext},error:null})}};
  assert.equal((await inspectPairwiseInvitation(fresh,freshInvite.packageData)).contact_surrogate,null);
});
test("redemption authenticates the full payload and checks the exact ciphertext atomically before consuming it", async () => {
  const source=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
  const payload=source.indexOf('admin.rpc("get_pairwise_invitation_payload_for_service_v1"');
  const decrypt=source.indexOf("await decryptInvitationPayload(invitationId,currentCiphertext)");
  const open=source.indexOf("await openWithServiceKey(");
  const redeem=source.indexOf('admin.rpc("redeem_pairwise_invitation_for_service_v2"');
  const seal=source.indexOf("await sealWithServiceKey(key,permission,");
  assert.ok(payload<decrypt&&decrypt<open&&open<redeem&&redeem<seal);
  assert.match(source,/p_expected_payload_ciphertext:expectedCiphertext/);
  assert.match(source,/local_is_canonical_a:row\\.local_is_canonical_a/);
  assert.match(source,/pair_created:row\\.pair_created/);
  assert.match(source,/sender_surrogate_for_recipient:row\\.redeemer_surrogate_for_owner/);
  assert.doesNotMatch(source,/p_expected_redeemer_surrogate_for_owner/);
  assert.doesNotMatch(source,/creator_public_key_ciphertext/);
});
