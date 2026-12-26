import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseInvitation, inspectPairwiseInvitation, parsePairwiseInvitationPackage, redeemPairwiseInvitation
} from "../js/pairwise-identity-client.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const invitationId="A".repeat(43);
const surrogate="a1b2c3d4e5f60718";
const permission="v2."+"A".repeat(32)+"."+"B".repeat(86);
const signedEncryptedPushTarget="v2."+"B".repeat(16)+"."+"C".repeat(70)+"."+"D".repeat(86);
const calls=[];
const accessToken="eyJhbGciOiJIUzI1NiJ9.test.signature";
const supabase={
  auth:{async getSession(){return {data:{session:{user:{id:"9f80782c-2636-40ef-b62c-78cfb2cd04c9"},access_token:accessToken}},error:null}}},
  functions:{async invoke(name,args){
  calls.push({kind:"function",name,args});
  if(name==="create-pairwise-invitation")return {data:{ok:true},error:null};
  if(name==="redeem-pairwise-invitation"&&args.body.preview===true)return {data:{ok:true,contact_surrogate:surrogate},error:null};
  if(name==="redeem-pairwise-invitation")return {data:{ok:true,contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,permission_ciphertext:permission,creator_public_key:"A".repeat(342)},error:null};
  throw new Error("unexpected_function:"+name);
 }}
};
const pkg=await createPairwiseInvitation(supabase,{display_name:"Damir",signed_encrypted_push_target:signedEncryptedPushTarget});
assert.equal(pkg.version,"2026-12-25");
assert.ok(pkg.invitation_payload_ciphertext.startsWith("v1."));
assert.equal(pkg.invitation_payload_ciphertext.split(".").length,3);assert.equal(Object.keys(pkg).includes("creator_key_material"),false);
assert.ok(pkg.creator_key_material?.privateKey);
const openedPayload=await decryptPairwiseInvitationPayload(pkg.invitation_id,pkg.invitation_payload_ciphertext);
assert.equal(openedPayload.creator_public_key,pkg.creator_key_material.publicKey);
assert.equal(JSON.stringify(calls[0].args.body).includes(pkg.creator_key_material.publicKey),false);
assert.match(pkg.invitation_id,/^[A-Za-z0-9_-]{43}$/);
assert.equal(pkg.display_name,"Damir");
assert.equal(calls[0].kind,"function");
assert.equal(calls[0].name,"create-pairwise-invitation");
assert.deepEqual(Object.keys(calls[0].args.body).sort(),["creator_public_key","invitation_hash","signed_encrypted_push_target"]);
assert.equal(calls[0].args.body.signed_encrypted_push_target,signedEncryptedPushTarget);
assert.equal(calls[0].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pkg.invitation_id))),
    byte=>byte.toString(16).padStart(2,"0")).join(""));
assert.equal(calls[0].args.headers.Authorization,"Bearer "+accessToken);
assert.equal(JSON.stringify(calls[0].args.body).includes(pkg.invitation_id),false);
assert.deepEqual(parsePairwiseInvitationPackage(pkg),pkg);
assert.throws(()=>parsePairwiseInvitationPackage({version:"2026-12-17",invitation_id:invitationId}));
assert.throws(()=>parsePairwiseInvitationPackage({...pkg,user_id:"11111111-1111-4111-8111-111111111111"}));
assert.throws(()=>parsePairwiseInvitationPackage({version:pkg.version,invitation_id:invitationId,push_subscription_id:"secret"}));
const previewSurrogate=await inspectPairwiseInvitation(supabase,pkg);
assert.equal(previewSurrogate,surrogate);
assert.equal(calls[1].name,"redeem-pairwise-invitation");
assert.deepEqual(Object.keys(calls[1].args.body).sort(),["invitation_hash","preview"]);
assert.equal(calls[1].args.body.preview,true);
assert.equal(calls[1].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pkg.invitation_id))),
    byte=>byte.toString(16).padStart(2,"0")).join(""));
assert.equal(JSON.stringify(calls[1].args.body).includes(pkg.invitation_id),false);
const redeemed=await redeemPairwiseInvitation(supabase,pkg);
assert.deepEqual(redeemed,{contact_surrogate:surrogate,local_is_canonical_a:true,pair_created:true,permission_ciphertext:permission,creator_public_key:"A".repeat(342)});
assert.equal(Object.hasOwn(redeemed,"peer_id"),false);
assert.equal(calls[2].name,"redeem-pairwise-invitation");
assert.deepEqual(Object.keys(calls[2].args.body),["invitation_hash"]);
assert.equal(calls[2].args.body.invitation_hash,
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pkg.invitation_id))),
    byte=>byte.toString(16).padStart(2,"0")).join(""));
assert.equal(JSON.stringify(calls[2].args.body).includes(pkg.invitation_id),false);
await assert.rejects(createPairwiseInvitation({rpc:async()=>({data:invitationId,error:null})}));
await assert.rejects(createPairwiseInvitation({...supabase,auth:{async getSession(){return {data:{session:null},error:null}}}}),/supabase_auth_session_unavailable/);
assert.equal(Object.hasOwn(calls[0].args.body,"user_id"),false);
await assert.rejects(redeemPairwiseInvitation(supabase,{version:pkg.version,invitation_id:"bad"}));
console.log("pairwise invitation Edge Function client adapter tests passed");
