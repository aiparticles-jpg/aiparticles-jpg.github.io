import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseInvitation,
  parsePairwiseInvitationPackage
} from "../js/pairwise-identity-client.mjs";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact
} from "../js/pairwise-invitation-flow-v2.mjs";
import {
  createPairwiseRsaKeyPair,
  decryptPairwiseInvitationPayload,
  encryptPairwiseInvitationPayload
} from "../js/pairwise-rotation-keys-v2.mjs";
if (!globalThis.crypto) globalThis.crypto = webcrypto;

const invitationId = "A".repeat(43);
const surrogate = "0123456789abcdef";
const permission = "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const creatorKeys = await createPairwiseRsaKeyPair();
const payload = {
  creator_public_key: creatorKeys.publicKey,
  push_subscription_ciphertext: permission
};
const payloadCiphertext = await encryptPairwiseInvitationPayload(invitationId,payload);
assert.deepEqual(await decryptPairwiseInvitationPayload(invitationId,payloadCiphertext),payload);
await assert.rejects(decryptPairwiseInvitationPayload("B".repeat(43),payloadCiphertext));
const payloadParts = payloadCiphertext.split(".");\npayloadParts[2] = (payloadParts[2][0] === "A" ? "B" : "A") + payloadParts[2].slice(1);\nconst tampered = payloadParts.join(".");
await assert.rejects(decryptPairwiseInvitationPayload(invitationId,tampered));

// The URL contains only the public invitation package, never the DB payload.
const invitation = { version:"2026-12-23", invitation_id:invitationId, display_name:"Damir" };
const url = encodePairwiseInvitationUrl("https://example.test/voicelink/",invitation);
assert.equal(new URL(url).protocol,"https:");
assert.deepEqual(decodePairwiseInvitationInput(url),invitation);
assert.deepEqual(decodePairwiseInvitationInput(new URL(url).hash),invitation);
assert.equal(url.includes(payloadCiphertext),false);
assert.throws(()=>parsePairwiseInvitationPackage({...invitation,creator_public_key:creatorKeys.publicKey}));
assert.throws(()=>encodePairwiseInvitationUrl("http://example.test/",invitation));
assert.throws(()=>encodePairwiseInvitationUrl("https://example.test/",{...invitation,version:"2026-12-16"}));
const insecure=new URL(url);insecure.protocol="http:";
assert.throws(()=>decodePairwiseInvitationInput(insecure.href));
assert.throws(()=>decodePairwiseInvitationInput("https://example.test/#contact=broken"));

// Creation sends the public key to the trusted Edge Function; it does not put key material in the URL.
let createRequest;
const created=await createPairwiseInvitation({
  functions:{async invoke(name,args){
    createRequest={name,args};
    return {data:{ok:true,invitation_id:args.body.invitation_id},error:null};
  }}
},{display_name:"Damir",subscription_id:"123e4567-e89b-42d3-a456-426614174000"});
assert.equal(createRequest.name,"create-pairwise-invitation");
assert.equal(createRequest.args.body.invitation_id,created.invitation_id);
assert.equal(createRequest.args.body.creator_public_key,created.creator_key_material.publicKey);
assert.equal(Object.hasOwn(createRequest.args.body,"creator_public_key_ciphertext"),false);
assert.equal(Object.hasOwn(created,"creator_key_material"),true);
assert.equal(Object.hasOwn(created,"creator_public_key"),false);

// Preview returns the single DB ciphertext. The client authenticates it before redemption.
const calls=[];
const supabase={
  functions:{async invoke(name,args){
    calls.push({name,args});
    if(args?.body?.preview===true) return {data:{
      ok:true,contact_surrogate:null,invitation_payload_ciphertext:payloadCiphertext
    },error:null};
    return {data:{
      ok:true,contact_surrogate:surrogate,local_is_canonical_a:false,
      pair_created:true,permission_ciphertext:permission
    },error:null};
  }}
};
const redeemed=await resolveRedeemedPairwiseContact(supabase,url,"Local Damir");
assert.equal(redeemed.contact_surrogate,surrogate);
assert.equal(redeemed.local_is_canonical_a,false);
assert.equal(redeemed.shared_secret,redeemed.pending_outgoing_secret);
assert.equal(redeemed.current_outgoing_secret,redeemed.pending_outgoing_secret);
assert.equal(redeemed.peer_proposed_keys.length,1);
assert.equal(redeemed.peer_proposed_keys[0],invitationId);
assert.equal(Object.hasOwn(redeemed,"locally_proposed_keys"),false);
assert.equal(redeemed.peer_rsa_public_key,creatorKeys.publicKey);
assert.equal(redeemed.pending_rotation_secret,invitationId);
assert.equal(redeemed.pending_outgoing_secret.length,43);
assert.equal(redeemed.pending_outgoing_rsa_private_key.type,"private");
assert.equal(redeemed.own_rsa_private_keys.length,1);
assert.equal(redeemed.own_rsa_private_keys[0].private_key,redeemed.pending_outgoing_rsa_private_key);
assert.equal(redeemed.pending_rotation_header.new_public_key,redeemed.pending_outgoing_rsa_public_key);
assert.equal(redeemed.permission_ciphertext,permission);
assert.equal(redeemed.display_name,"Local Damir");
assert.equal(calls.length,2);
assert.deepEqual(calls[0],{name:"redeem-pairwise-invitation",args:{body:{invitation_id:invitationId,preview:true}}});
assert.deepEqual(calls[1],{name:"redeem-pairwise-invitation",args:{body:{
  invitation_id:invitationId,expected_payload_ciphertext:payloadCiphertext
}}});
assert.equal(JSON.stringify(redeemed).includes("user_id"),false);

// A substituted ciphertext authenticated under a different invitation secret is rejected before redemption.
let redemptionCalled=false;
const wrongCiphertext=await encryptPairwiseInvitationPayload("C".repeat(43),{
  creator_public_key:(await createPairwiseRsaKeyPair()).publicKey
});
const tamperedSupabase={functions:{async invoke(_name,args){
  if(args.body.preview) return {data:{ok:true,contact_surrogate:null,invitation_payload_ciphertext:wrongCiphertext},error:null};
  redemptionCalled=true;
  return {data:{ok:false,error:"unexpected_redemption"},error:null};
}}};
await assert.rejects(resolveRedeemedPairwiseContact(tamperedSupabase,url));
assert.equal(redemptionCalled,false);

// Reissued invitation for an existing pair preserves its local E2EE secret.
const oldSecret="B".repeat(43);
const existing={contact_surrogate:surrogate,local_is_canonical_a:true,shared_secret:oldSecret};
const refreshedId="D".repeat(43);
const refreshedCiphertext=await encryptPairwiseInvitationPayload(refreshedId,{
  creator_public_key:creatorKeys.publicKey
});
const existingSupabase={functions:{invoke:async(_name,args)=>args.body.preview
  ?({data:{ok:true,contact_surrogate:surrogate,invitation_payload_ciphertext:refreshedCiphertext},error:null})
  :({data:{ok:true,contact_surrogate:surrogate,local_is_canonical_a:true,
      pair_created:false,permission_ciphertext:permission},error:null})}};
const refreshed=await resolveRedeemedPairwiseContact(existingSupabase,
  {...invitation,invitation_id:refreshedId},"Renamed",[existing]);
assert.equal(refreshed.shared_secret,oldSecret);
assert.equal(refreshed.local_is_canonical_a,true);
assert.equal(refreshed.permission_ciphertext,permission);
await assert.rejects(resolveRedeemedPairwiseContact(existingSupabase,
  {...invitation,invitation_id:refreshedId},"Contact",[]),
  /pairwise_existing_contact_local_state_missing/);

console.log("pairwise invitation flow tests passed");
