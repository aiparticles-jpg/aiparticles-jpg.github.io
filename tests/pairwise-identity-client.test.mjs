import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseInvitation, parsePairwiseInvitationPackage, redeemPairwiseInvitation
} from "../js/pairwise-identity-client.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitationId="A".repeat(43);
const surrogate="a1b2c3d4e5f60718";
const permission="v2."+"A".repeat(32)+"."+"B".repeat(86);
const pushCredential="v2.BBBBBBBBBBBBBBBB.CCCCCCCCCCCCCCCCCCCCCCCC."+"D".repeat(86);
const calls=[];
const accessToken="eyJhbGciOiJIUzI1NiJ9.test.signature";
const supabase={
  auth:{async getSession(){return {data:{session:{user:{id:"9f80782c-2636-40ef-b62c-78cfb2cd04c9"},access_token:accessToken}},error:null}}},
  functions:{async invoke(name,args){
  calls.push({kind:"function",name,args});
  if(name==="create-pairwise-invitation")return {data:{ok:true,invitation_id:invitationId},error:null};
  if(name==="redeem-pairwise-invitation")return {data:{ok:true,contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,permission_ciphertext:permission},error:null};
  throw new Error("unexpected_function:"+name);
 }}
};
const pkg=await createPairwiseInvitation(supabase,{display_name:"Damir",push_credential:pushCredential,user_id:"9f80782c-2636-40ef-b62c-78cfb2cd04c9"});
assert.deepEqual(pkg,{version:"2026-12-17",invitation_id:invitationId,display_name:"Damir"});
assert.deepEqual(calls[0],{kind:"function",name:"create-pairwise-invitation",args:{body:{push_credential:pushCredential},headers:{Authorization:"Bearer "+accessToken}}});
assert.deepEqual(parsePairwiseInvitationPackage(pkg),pkg);
assert.throws(()=>parsePairwiseInvitationPackage({...pkg,user_id:"11111111-1111-4111-8111-111111111111"}));
assert.throws(()=>parsePairwiseInvitationPackage({version:pkg.version,invitation_id:invitationId,push_subscription_id:"secret"}));
const redeemed=await redeemPairwiseInvitation(supabase,pkg);
assert.deepEqual(redeemed,{contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,permission_ciphertext:permission});
assert.equal(Object.hasOwn(redeemed,"peer_id"),false);
assert.deepEqual(calls[1],{kind:"function",name:"redeem-pairwise-invitation",args:{body:{invitation_id:invitationId}}});
await assert.rejects(createPairwiseInvitation({rpc:async()=>({data:invitationId,error:null})}));
await assert.rejects(createPairwiseInvitation({...supabase,auth:{async getSession(){return {data:{session:null},error:null}}}}),/supabase_auth_session_unavailable/);
await assert.rejects(createPairwiseInvitation({...supabase,auth:{async getSession(){return {data:{session:{user:{id:"11111111-1111-4111-8111-111111111111"},access_token:accessToken}},error:null}}}},{user_id:"9f80782c-2636-40ef-b62c-78cfb2cd04c9"}),/supabase_auth_session_unavailable/);
await assert.rejects(redeemPairwiseInvitation(supabase,{version:pkg.version,invitation_id:"bad"}));
console.log("pairwise invitation Edge Function client adapter tests passed");
