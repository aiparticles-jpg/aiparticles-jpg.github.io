import assert from "node:assert/strict";
import {decodePairwiseInvitationInput,encodePairwiseInvitationUrl,resolveRedeemedPairwiseContact,resolveCreatedPairwiseContact} from "../js/pairwise-invitation-flow-v2.mjs";
import {hashPairwiseInvitationId} from "../js/pairwise-identity-client.mjs";
const invitationId="A".repeat(43),surrogate="a".repeat(64),context="b".repeat(64);
const hash=await hashPairwiseInvitationId(invitationId),permission="v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const invitation={version:"2026-12-17",invitation_id:invitationId,display_name:"Damir"};
const url=encodePairwiseInvitationUrl("https://example.test/voicelink/",invitation);
assert.equal(new URL(url).protocol,"https:");
assert.deepEqual(decodePairwiseInvitationInput(url),invitation);
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash),invitation);
assert.throws(()=>encodePairwiseInvitationUrl("http://example.test/",invitation));
assert.throws(()=>encodePairwiseInvitationUrl("https://example.test/",{...invitation,version:"2026-12-16"}));
const insecure=new URL(url);insecure.protocol="http:";assert.throws(()=>decodePairwiseInvitationInput(insecure.href));
assert.throws(()=>decodePairwiseInvitationInput("https://example.test/#contact=broken"));
const contactRow={contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:false,invitation_key_hash:hash};
const calls=[];
const supabase={
 async rpc(name,args){calls.push({kind:"rpc",name,args});if(name==="get_pairwise_contacts_v2")return {data:[contactRow],error:null};throw new Error("unexpected_rpc:"+name)},
 functions:{async invoke(name,args){calls.push({kind:"function",name,args});return {data:{ok:true,contact_surrogate:surrogate,conversation_context:context,invitation_key_hash:hash,permission_ciphertext:permission},error:null}}}
};
const redeemed=await resolveRedeemedPairwiseContact(supabase,url,"Local Damir");
assert.deepEqual(redeemed,{contact_surrogate:surrogate,conversation_context:context,local_is_canonical_a:false,shared_secret:invitationId,invitation_key_hash:hash,permission_ciphertext:permission,display_name:"Local Damir"});
assert.equal(calls[0].name,"redeem-pairwise-invitation");
assert.deepEqual(calls[0].args,{body:{invitation_id:invitationId}});
assert.equal(calls[1].name,"get_pairwise_contacts_v2");
assert.equal(JSON.stringify(redeemed).includes("user_id"),false);
const created=await resolveCreatedPairwiseContact({rpc:async name=>name==="get_pairwise_contacts_v2"?{data:[{...contactRow,local_is_canonical_a:true}],error:null}:{data:null,error:new Error("unexpected_rpc")}},invitation,"Created contact");
assert.equal(created.local_is_canonical_a,true);assert.equal(created.shared_secret,invitationId);assert.equal(created.display_name,"Created contact");
await assert.rejects(resolveCreatedPairwiseContact({rpc:async()=>({data:[],error:null})},invitation));
await assert.rejects(resolveRedeemedPairwiseContact({rpc:async()=>({data:[],error:null}),functions:{invoke:async()=>({data:{ok:false,error:"failed"},error:null})}},invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase,{version:"2026-12-17",invitation_id:invitationId,user_id:"11111111-1111-4111-8111-111111111111"}));
console.log("pairwise first-contact invitation flow tests passed");
