import assert from "node:assert/strict";
import {
  createPairwiseInvitation, parsePairwiseInvitationPackage, redeemPairwiseInvitation,
  mapLegacyPairwiseContacts, hashPairwiseInvitationId, loadMyPairwiseContacts
} from "../js/pairwise-identity-client.mjs";

const invitationId="A".repeat(43),surrogate="a".repeat(64),context="b".repeat(64);
const permission="v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const invitationHash=await hashPairwiseInvitationId(invitationId);
const calls=[];
const supabase={
 async rpc(name,args){
  calls.push({kind:"rpc",name,args});
  if(name==="get_pairwise_contacts_v2")return {data:[{contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:true,invitation_key_hash:invitationHash}],error:null};
  if(name==="map_legacy_pairwise_contacts_v1")return {data:[
   {input_index:2,is_linked:false,contact_surrogate:null,conversation_context:null,local_is_canonical_a:null},
   {input_index:1,is_linked:true,contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:true}
  ],error:null};
  throw new Error("unexpected_rpc:"+name);
 },
 functions:{async invoke(name,args){
  calls.push({kind:"function",name,args});
  if(name==="create-pairwise-invitation")return {data:{ok:true,invitation_id:invitationId},error:null};
  if(name==="redeem-pairwise-invitation")return {data:{ok:true,contact_surrogate:surrogate,conversation_context:context,invitation_key_hash:invitationHash,permission_ciphertext:permission},error:null};
  throw new Error("unexpected_function:"+name);
 }}
};
const pkg=await createPairwiseInvitation(supabase,{display_name:"Damir",subscription_id:"11111111-1111-4111-8111-111111111111"});
assert.deepEqual(pkg,{version:"2026-12-17",invitation_id:invitationId,display_name:"Damir"});
assert.deepEqual(calls[0],{kind:"function",name:"create-pairwise-invitation",args:{body:{subscription_id:"11111111-1111-4111-8111-111111111111"}}});
assert.deepEqual(parsePairwiseInvitationPackage(pkg),pkg);
assert.throws(()=>parsePairwiseInvitationPackage({...pkg,user_id:"11111111-1111-4111-8111-111111111111"}));
assert.throws(()=>parsePairwiseInvitationPackage({version:pkg.version,invitation_id:invitationId,push_subscription_id:"secret"}));
const redeemed=await redeemPairwiseInvitation(supabase,pkg);
assert.deepEqual(redeemed,{contact_surrogate:surrogate,conversation_context:context,invitation_key_hash:invitationHash,permission_ciphertext:permission});
assert.equal(Object.hasOwn(redeemed,"peer_id"),false);
assert.deepEqual(calls[1],{kind:"function",name:"redeem-pairwise-invitation",args:{body:{invitation_id:invitationId}}});
assert.deepEqual(await loadMyPairwiseContacts(supabase),[{contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:true,invitation_key_hash:invitationHash}]);
const ids=["11111111-1111-4111-8111-111111111111","33333333-3333-4333-8333-333333333333"];
assert.deepEqual(await mapLegacyPairwiseContacts(supabase,ids),[
 {legacy_user_id:ids[1],is_linked:false},
 {legacy_user_id:ids[0],is_linked:true,contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:true}
]);
assert.deepEqual(calls.at(-1),{kind:"rpc",name:"map_legacy_pairwise_contacts_v1",args:{p_peer_ids:ids}});
await assert.rejects(mapLegacyPairwiseContacts(supabase,[ids[0],ids[0]]));
await assert.rejects(mapLegacyPairwiseContacts(supabase,["not-a-uuid"]));
await assert.rejects(createPairwiseInvitation({rpc:async()=>({data:invitationId,error:null})}));
await assert.rejects(redeemPairwiseInvitation(supabase,{version:pkg.version,invitation_id:"bad"}));
console.log("pairwise invitation Edge Function client adapter tests passed");
