import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseInvitation, parsePairwiseInvitationPackage, redeemPairwiseInvitation
} from "../js/pairwise-identity-client.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const surrogate="a1b2c3d4e5f60718";
const permission="v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAA";
const expectedPayloadCiphertext="v1.AAAAAAAAAAAAAAAA."+ "B".repeat(120);
const calls=[];
const supabase={
  functions:{async invoke(name,args){
    calls.push({kind:"function",name,args});
    if(name==="create-pairwise-invitation") return {data:{ok:true,invitation_id:args.body.invitation_id},error:null};
    if(name==="redeem-pairwise-invitation") return {data:{
      ok:true,contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,
      permission_ciphertext:permission
    },error:null};
    throw new Error("unexpected_function:"+name);
  }}
};
const pkg=await createPairwiseInvitation(supabase,{
  display_name:"Damir",subscription_id:"11111111-1111-4111-8111-111111111111"
});
assert.equal(pkg.version,"2026-12-23");
assert.match(pkg.invitation_id,/^[A-Za-z0-9_-]{43}$/);
assert.equal(pkg.display_name,"Damir");
assert.equal(pkg.creator_key_material.privateKey.type,"private");
assert.equal(pkg.creator_key_material.publicKey.length>300,true);
assert.equal(Object.hasOwn(pkg,"creator_public_key_ciphertext"),false);
assert.deepEqual(calls[0],{
  kind:"function",name:"create-pairwise-invitation",args:{body:{
    invitation_id:pkg.invitation_id,
    creator_public_key:pkg.creator_key_material.publicKey,
    subscription_id:"11111111-1111-4111-8111-111111111111"
  }}
});
assert.deepEqual(parsePairwiseInvitationPackage(pkg),{
  version:pkg.version,invitation_id:pkg.invitation_id,display_name:"Damir"
});
assert.throws(()=>parsePairwiseInvitationPackage({...pkg,user_id:"11111111-1111-4111-8111-111111111111"}));
assert.throws(()=>parsePairwiseInvitationPackage({version:pkg.version,invitation_id:pkg.invitation_id,push_subscription_id:"secret"}));
const redeemed=await redeemPairwiseInvitation(supabase,pkg,expectedPayloadCiphertext);
assert.deepEqual(redeemed,{
  contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,permission_ciphertext:permission
});
assert.equal(Object.hasOwn(redeemed,"peer_id"),false);
assert.deepEqual(calls[1],{
  kind:"function",name:"redeem-pairwise-invitation",args:{body:{
    invitation_id:pkg.invitation_id,expected_payload_ciphertext:expectedPayloadCiphertext
  }}
});
await assert.rejects(createPairwiseInvitation({rpc:async()=>({data:pkg.invitation_id,error:null})}));
await assert.rejects(redeemPairwiseInvitation(supabase,{version:pkg.version,invitation_id:"bad"},expectedPayloadCiphertext));
await assert.rejects(redeemPairwiseInvitation(supabase,pkg));
console.log("pairwise invitation Edge Function client adapter tests passed");
