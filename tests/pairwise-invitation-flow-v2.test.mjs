import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {decodePairwiseInvitationInput,encodePairwiseInvitationUrl,resolveRedeemedPairwiseContact,restoreIssuedPairwiseContactSecrets} from "../js/pairwise-invitation-flow-v2.mjs";
import {derivePairwiseInvitationKeyHash} from "../js/pairwise-identity-client.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitationId="A".repeat(43),surrogate="0123456789abcdef";
const invitationKeyHash=await derivePairwiseInvitationKeyHash(invitationId);
const permission="v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const invitation={version:"2026-12-17",invitation_id:invitationId,display_name:"Damir"};
const url=encodePairwiseInvitationUrl("https://example.test/voicelink/",invitation);
assert.equal(new URL(url).protocol,"https:");
assert.deepEqual(decodePairwiseInvitationInput(url),invitation);
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash),invitation);
assert.throws(()=>encodePairwiseInvitationUrl("http://example.test/",invitation));
assert.throws(()=>encodePairwiseInvitationUrl("https://example.test/",{...invitation,version:"2026-12-16"}));
const insecure=new URL(url);insecure.protocol="http:";assert.throws(()=>decodePairwiseInvitationInput(insecure.href));
assert.throws(()=>decodePairwiseInvitationInput("https://example.test/#contact=broken"));
const contactRow={contact_surrogate:surrogate,local_is_canonical_a:false,invitation_key_hash:invitationKeyHash};
const calls=[];
const supabase={
 async rpc(name,args){calls.push({kind:"rpc",name,args});if(name==="get_pairwise_contacts_v2")return {data:[contactRow],error:null};throw new Error("unexpected_rpc:"+name)},
 functions:{async invoke(name,args){calls.push({kind:"function",name,args});return {data:{ok:true,contact_surrogate:surrogate,permission_ciphertext:permission},error:null}}}
};
const redeemed=await resolveRedeemedPairwiseContact(supabase,url,"Local Damir");
assert.deepEqual(redeemed,{contact_surrogate:surrogate,local_is_canonical_a:false,invitation_key_hash:invitationKeyHash,shared_secret:invitationId,permission_ciphertext:permission,display_name:"Local Damir"});
assert.equal(calls[0].name,"redeem-pairwise-invitation");
assert.deepEqual(calls[0].args,{body:{invitation_id:invitationId}});
assert.equal(calls[1].name,"get_pairwise_contacts_v2");
assert.equal(JSON.stringify(redeemed).includes("user_id"),false);
const inviterContacts=await restoreIssuedPairwiseContactSecrets(supabase,[{invitation_id:invitationId}]);
assert.deepEqual(inviterContacts,[{contact_surrogate:surrogate,local_is_canonical_a:false,invitation_key_hash:invitationKeyHash,shared_secret:invitationId}]);
await assert.rejects(resolveRedeemedPairwiseContact({rpc:async()=>({data:[],error:null}),functions:{invoke:async()=>({data:{ok:false,error:"failed"},error:null})}},invitation));
await assert.rejects(resolveRedeemedPairwiseContact(supabase,{version:"2026-12-17",invitation_id:invitationId,user_id:"11111111-1111-4111-8111-111111111111"}));
console.log("pairwise first-contact invitation flow tests passed");
