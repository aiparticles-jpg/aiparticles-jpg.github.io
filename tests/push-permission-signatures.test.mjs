import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { validatePushPermissionRequest } from "../backend/push-permission.js";

const ownerId="11111111-1111-4111-8111-111111111111";
const senderId="22222222-2222-4222-8222-222222222222";
const subscriptionId="33333333-3333-4333-8333-333333333333";
const callId="44444444-4444-4444-8444-444444444444";
const aesKey=Buffer.alloc(32,0x5a).toString("hex");
const render=crypto.generateKeyPairSync("ed25519");
const supabase=crypto.generateKeyPairSync("ed25519");
const b64url=value=>Buffer.from(value).toString("base64url");

function makeEncryptedPushTarget(){
 const iv=crypto.randomBytes(12);
 const cipher=crypto.createCipheriv("aes-256-gcm",Buffer.from(aesKey,"hex"),iv);
 cipher.setAAD(Buffer.from("voicelink:owner-push-credential:v2","utf8"));
 const payload={o:ownerId,s:subscriptionId};
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(payload),"utf8"),cipher.final(),cipher.getAuthTag()]);
 const ivText=iv.toString("base64url"),encryptedText=encrypted.toString("base64url");
 const signed="voicelink:owner-push-credential:v2:"+ownerId+":"+ivText+"."+encryptedText;
 const signature=crypto.sign(null,Buffer.from(signed,"utf8"),render.privateKey);
 return "v2."+ivText+"."+encryptedText+"."+signature.toString("base64url");
}
function makePermission(encryptedPushTarget,allowedSender=senderId){
 const payload={v:2,encrypted_push_target:encryptedPushTarget,sender_surrogate_for_recipient:"0123456789abcdef"};
 const encoded=JSON.stringify(payload);
 const signature=crypto.sign(null,Buffer.from("voicelink:push-permission:v2:"+allowedSender.toLowerCase()+":"+encoded,"utf8"),supabase.privateKey);
 return "v2."+b64url(encoded)+"."+signature.toString("base64url");
}
function request(permission,now=Date.now()){
 return {v:2,user_id:senderId,timestamp:now,event:"new_message",call_id:callId,permission,expires_at:now+30000};
}
test("Render verifies Supabase permission and nested Render credential signatures before decrypting",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 assert.ok(encryptedPushTarget.length<350,"signed encrypted push target stays within the 384-byte invitation payload budget");
 assert.ok(Buffer.byteLength(JSON.stringify({encrypted_push_target:encryptedPushTarget}).replace(/:/g,": "))<=384);
 const permission=makePermission(encryptedPushTarget);
 const permissionPayload=JSON.parse(Buffer.from(permission.split(".")[1],"base64url").toString("utf8"));
 assert.deepEqual(Object.keys(permissionPayload).sort(),["encrypted_push_target","sender_surrogate_for_recipient","v"]);
 const now=Date.now();
 const result=validatePushPermissionRequest(request(permission,now),now,
  supabase.publicKey.export({type:"spki",format:"pem"}),
  render.publicKey.export({type:"spki",format:"pem"}),aesKey);
 assert.deepEqual(result,{
  user_id:senderId,event:"new_message",call_id:callId,
  recipient_subscription_id:subscriptionId,sender_surrogate:"0123456789abcdef",expires_at:now+30000
 });
});
test("Render rejects a permission when the sender UUID changes",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 const permission=makePermission(encryptedPushTarget,senderId);
 const body=request(permission);
 body.user_id="55555555-5555-4555-8555-555555555555";
 assert.equal(validatePushPermissionRequest(body,body.timestamp,
  supabase.publicKey.export({type:"spki",format:"pem"}),
  render.publicKey.export({type:"spki",format:"pem"}),aesKey),null);
});
test("Render rejects tampered nested encrypted push targets",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 const parts=encryptedPushTarget.split(".");
 parts[2]=(parts[2][0]==="A"?"B":"A")+parts[2].slice(1);
 const permission=makePermission(parts.join("."));
 const body=request(permission);
 assert.equal(validatePushPermissionRequest(body,body.timestamp,
  supabase.publicKey.export({type:"spki",format:"pem"}),
  render.publicKey.export({type:"spki",format:"pem"}),aesKey),null);
});
