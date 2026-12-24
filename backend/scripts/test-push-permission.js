"use strict";
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const {validatePushPermissionRequest}=require("../push-permission");
const ownerId="11111111-1111-4111-8111-111111111111";
const senderId="22222222-2222-4222-8222-222222222222";
const subscriptionId="33333333-3333-4333-8333-333333333333";
const aesKey=crypto.randomBytes(32),aesKeyHex=aesKey.toString("hex");
const render=crypto.generateKeyPairSync("ed25519"),supabase=crypto.generateKeyPairSync("ed25519");
function makeCredential(){
 const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",aesKey,iv);
 cipher.setAAD(Buffer.from("voicelink:owner-push-credential:v2","utf8"));
 const payload={v:2,purpose:"voicelink-owner-push-credential",aud:"voicelink-render-push",owner_user_id:ownerId,subscription_id:subscriptionId};
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(payload),"utf8"),cipher.final(),cipher.getAuthTag()]);
 const ivText=iv.toString("base64url"),encryptedText=encrypted.toString("base64url");
 const signed="voicelink:owner-push-credential:v2:"+ownerId+":"+ivText+"."+encryptedText;
 const signature=crypto.sign(null,Buffer.from(signed,"utf8"),render.privateKey);
 return "v2."+ivText+"."+encryptedText+"."+signature.toString("base64url");
}
function makePermission(ownerCredential){
 const payload={v:2,purpose:"voicelink-push-permission",aud:"voicelink-render-push",owner_user_id:ownerId,
  owner_credential:ownerCredential,allowed_sender_user_id:senderId,sender_surrogate_for_recipient:"0123456789abcdef"};
 const encoded=JSON.stringify(payload);
 const signature=crypto.sign(null,Buffer.from("voicelink:push-permission:v2:"+encoded,"utf8"),supabase.privateKey);
 return "v2."+Buffer.from(encoded).toString("base64url")+"."+signature.toString("base64url");
}
const now=Date.now(),permission=makePermission(makeCredential());
const request={v:2,user_id:senderId,timestamp:now,event:"new_message",call_id:"44444444-4444-4444-8444-444444444444",permission,expires_at:now+30000};
const event=validatePushPermissionRequest(request,now,
 supabase.publicKey.export({type:"spki",format:"pem"}),
 render.publicKey.export({type:"spki",format:"pem"}),aesKeyHex);
assert.equal(event.recipient_subscription_id,subscriptionId);
assert.equal(event.sender_surrogate,"0123456789abcdef");
assert.equal(event.user_id,senderId);
assert.equal(Object.hasOwn(event,"permission"),false);
assert.equal(validatePushPermissionRequest({...request,user_id:"55555555-5555-4555-8555-555555555555"},now,
 supabase.publicKey.export({type:"spki",format:"pem"}),render.publicKey.export({type:"spki",format:"pem"}),aesKeyHex),null);
const badPermission=permission.slice(0,-1)+(permission.endsWith("A")?"B":"A");
assert.equal(validatePushPermissionRequest({...request,permission:badPermission},now,
 supabase.publicKey.export({type:"spki",format:"pem"}),render.publicKey.export({type:"spki",format:"pem"}),aesKeyHex),null);
console.log("signed push permission and nested credential verification tests passed");
