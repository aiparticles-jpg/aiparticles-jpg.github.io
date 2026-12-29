import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { validatePushPermissionRequest } from "../backend/push-permission.js";

const senderId="22222222-2222-4222-8222-222222222222";
const subscriptionId="33333333-3333-4333-8333-333333333333";
const callId="44444444-4444-4444-8444-444444444444";
const aesKey=Buffer.alloc(32,0x5a).toString("hex");
const supabase=crypto.generateKeyPairSync("ed25519");
const b64url=value=>Buffer.from(value).toString("base64url");

function makeEncryptedPushTarget(){
 const iv=crypto.randomBytes(12);
 const cipher=crypto.createCipheriv("aes-256-gcm",Buffer.from(aesKey,"hex"),iv);
 cipher.setAAD(Buffer.from("voicelink:encrypted-push-target:v2","utf8"));
 const encrypted=Buffer.concat([cipher.update(subscriptionId,"utf8"),cipher.final(),cipher.getAuthTag()]);
 const ivText=iv.toString("base64url"),encryptedText=encrypted.toString("base64url");
 return "v1."+ivText+"."+encryptedText;
}
function makePermission(encryptedPushTarget,allowedSender=senderId){
 const payload={v:2,encrypted_push_target:encryptedPushTarget,sender_surrogate_for_recipient:"0123456789abcdef"};
 const encoded=JSON.stringify(payload);
 const signature=crypto.sign(null,Buffer.from("voicelink:push-permission:v2:"+allowedSender.toLowerCase()+":"+encoded,"utf8"),supabase.privateKey);
 return "v2.push_permission."+b64url(encoded)+"."+signature.toString("base64url");
}
function request(permission,now=Date.now()){
 return {v:2,user_id:senderId,timestamp:now,event:"new_message",call_id:callId,permission,expires_at:now+30000};
}
const supabasePublicKey=supabase.publicKey.export({type:"spki",format:"pem"});
test("Render verifies the Supabase permission and decrypts only the Subscription ID",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 assert.equal(encryptedPushTarget.split(".").length,3,"permission contains only the unsigned encrypted target");
 assert.ok(Buffer.byteLength(JSON.stringify({encrypted_push_target:encryptedPushTarget}))<=384);
 const permission=makePermission(encryptedPushTarget);
 const permissionPayload=JSON.parse(Buffer.from(permission.split(".")[2],"base64url").toString("utf8"));
 assert.deepEqual(Object.keys(permissionPayload).sort(),["encrypted_push_target","sender_surrogate_for_recipient","v"]);
 const now=Date.now();
 const result=validatePushPermissionRequest(request(permission,now),now,supabasePublicKey,aesKey);
 assert.deepEqual(result,{
  user_id:senderId,event:"new_message",call_id:callId,
  recipient_subscription_id:subscriptionId,sender_surrogate:"0123456789abcdef",expires_at:now+30000
 });
});
test("Render rejects a permission when the sender UUID changes",()=>{
 const permission=makePermission(makeEncryptedPushTarget(),senderId);
 const body=request(permission);
 body.user_id="55555555-5555-4555-8555-555555555555";
 assert.equal(validatePushPermissionRequest(body,body.timestamp,supabasePublicKey,aesKey),null);
});
test("Render rejects a modified push target when the Supabase permission signature no longer matches",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 const permission=makePermission(encryptedPushTarget);
 const payload=JSON.parse(Buffer.from(permission.split(".")[1],"base64url").toString("utf8"));
 const parts=payload.encrypted_push_target.split(".");
 parts[2]=(parts[2][0]==="A"?"B":"A")+parts[2].slice(1);
 payload.encrypted_push_target=parts.join(".");
 const changedPayload=JSON.stringify(payload);
 const changedPermission="v2.push_permission."+b64url(changedPayload)+"."+permission.split(".")[3];
 assert.equal(validatePushPermissionRequest(request(changedPermission),Date.now(),supabasePublicKey,aesKey),null);
});

test("Render accepts a previously stored untyped permission for local compatibility",()=>{
 const encryptedPushTarget=makeEncryptedPushTarget();
 const typed=makePermission(encryptedPushTarget);
 const parts=typed.split(".");
 const legacy="v2."+parts[2]+"."+parts[3];
 const now=Date.now();
 const result=validatePushPermissionRequest(request(legacy,now),now,supabasePublicKey,aesKey);
 assert.equal(result.recipient_subscription_id,subscriptionId);
});
