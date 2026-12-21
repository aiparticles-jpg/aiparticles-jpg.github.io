import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveRedeemedPairwiseContact } from "../js/pairwise-invitation-flow-v2.mjs?v=11";
import { derivePairwiseInvitationKeyHash, inspectPairwiseInvitation } from "../js/pairwise-identity-client.mjs?v=11";

const invitation = id => ({ version: "2026-12-17", invitation_id: id });
const permission = suffix => "v1." + "A".repeat(16) + "." + suffix.repeat(22);
const alias = n => n.toString(16).padStart(16,"0");
function makeSupabase({ surrogate, role = true, invitationKeyHash, permissionCiphertext = permission("B") }) {
 const calls=[];
 return {calls,functions:{invoke:async(name,options)=>{calls.push({type:"invoke",name,options});
  return {data:{ok:true,contact_surrogate:surrogate,permission_ciphertext:permissionCiphertext},error:null};}},
 rpc:async name=>{calls.push({type:"rpc",name});assert.equal(name,"get_pairwise_contacts_v2");
  return {data:[{contact_surrogate:surrogate,local_is_canonical_a:role,invitation_key_hash:invitationKeyHash||"0".repeat(64)}],error:null};}};
}
test("repeat redemption preserves the original shared secret and updates push permission",async()=>{
 const newId="N".repeat(43),oldSecret="O".repeat(43),surrogate=alias(1),next=permission("D");
 const supabase=makeSupabase({surrogate,role:true,invitationKeyHash:await derivePairwiseInvitationKeyHash(oldSecret),permissionCiphertext:next});
 const result=await resolveRedeemedPairwiseContact(supabase,invitation(newId),"Новое имя",[{contact_surrogate:surrogate,local_is_canonical_a:true,shared_secret:oldSecret,permission_ciphertext:permission("C")}]);
 assert.equal(result.contact_surrogate,surrogate);assert.equal(result.invitation_key_hash,await derivePairwiseInvitationKeyHash(oldSecret));assert.equal(result.shared_secret,oldSecret);assert.equal(result.permission_ciphertext,next);
});
test("repeat redemption without a new subscription preserves the old push permission",async()=>{
 const secret="S".repeat(43),surrogate=alias(2),old=permission("E");
 const supabase=makeSupabase({surrogate,role:false,invitationKeyHash:await derivePairwiseInvitationKeyHash(secret),permissionCiphertext:null});
 const result=await resolveRedeemedPairwiseContact(supabase,invitation("P".repeat(43)),"Контакт",[{contact_surrogate:surrogate,local_is_canonical_a:false,shared_secret:secret,permission_ciphertext:old}]);
 assert.equal(result.shared_secret,secret);assert.equal(result.permission_ciphertext,old);
});
test("first redemption accepts a random server alias and invitation ID as shared secret",async()=>{
 const id="Q".repeat(43),surrogate=alias(3),next=permission("F");
 const supabase=makeSupabase({surrogate,role:false,invitationKeyHash:await derivePairwiseInvitationKeyHash(id),permissionCiphertext:next});
 const result=await resolveRedeemedPairwiseContact(supabase,invitation(id),"Новый контакт",[]);
 assert.equal(result.contact_surrogate,surrogate);assert.equal(result.invitation_key_hash,await derivePairwiseInvitationKeyHash(id));assert.equal(result.shared_secret,id);assert.equal(result.permission_ciphertext,next);
});
test("repeat redemption defers secret recovery when the local contact snapshot is stale",async()=>{
 const supabase=makeSupabase({surrogate:alias(4),role:true,invitationKeyHash:await derivePairwiseInvitationKeyHash("Y".repeat(43))});
 const result=await resolveRedeemedPairwiseContact(supabase,invitation("X".repeat(43)),"Контакт",[]);
 assert.equal(Object.hasOwn(result,"shared_secret"),false);assert.equal(result.invitation_key_hash,await derivePairwiseInvitationKeyHash("Y".repeat(43)));
});
test("role mismatch in an existing local pair fails closed",async()=>{
 const supabase=makeSupabase({surrogate:alias(5),role:true});
 await assert.rejects(resolveRedeemedPairwiseContact(supabase,invitation("R".repeat(43)),"Контакт",[{contact_surrogate:alias(5),local_is_canonical_a:false,shared_secret:"T".repeat(43)}]),/existing_pairwise_contact_credentials_mismatch/);
});
test("redemption fails closed when the returned pair is absent from the contact list",async()=>{
 const supabase=makeSupabase({surrogate:alias(6)});supabase.rpc=async()=>({data:[],error:null});
 await assert.rejects(resolveRedeemedPairwiseContact(supabase,invitation("U".repeat(43)),"Контакт",[]),/redeemed_pairwise_contact_not_resolved/);
});
test("preview returns existing random alias and null for a new pair",async()=>{
 const existing=alias(7);let request;
 const supabase={functions:{invoke:async(name,options)=>{request={name,options};return {data:{ok:true,contact_surrogate:existing},error:null};}}};
 assert.equal(await inspectPairwiseInvitation(supabase,invitation("V".repeat(43))),existing);
 assert.equal(request.options.body.preview,true);
 const fresh={functions:{invoke:async()=>({data:{ok:true,contact_surrogate:null},error:null})}};
 assert.equal(await inspectPairwiseInvitation(fresh,invitation("W".repeat(43))),null);
});
test("redemption decrypts invitation payload before consuming and seals permission after receiving random alias",async()=>{
 const source=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const payload=source.indexOf('admin.rpc("get_pairwise_invitation_payload_for_service_v1"');
 const open=source.indexOf("await open(key,ownerSubscriptionCiphertext,");
 const redeem=source.indexOf('admin.rpc("redeem_pairwise_invitation_for_service_v2"');
 const seal=source.indexOf("permissionCiphertext=await seal(key,permission,");
 assert.ok(payload<open&&open<redeem&&redeem<seal);
 assert.match(source,/sender_surrogate_for_recipient:row\.redeemer_surrogate_for_owner/);
 assert.doesNotMatch(source,/p_expected_redeemer_surrogate_for_owner/);
 assert.match(source,/\^\[0-9a-f\]\{16\}\$/);
});
