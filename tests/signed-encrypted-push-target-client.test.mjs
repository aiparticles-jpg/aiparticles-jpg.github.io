import test from "node:test";
import assert from "node:assert/strict";
import { registerOwnSignedEncryptedPushTarget, getCachedOwnSignedEncryptedPushTarget } from "../js/signed-encrypted-push-target-client.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const { isActiveWebPushSubscription }=require("../backend/onesignal-subscription.js");

const userId="11111111-1111-4111-8111-111111111111";
const signedEncryptedPushTarget="v2.AAAAAAAAAAAAAAAA."+ "B".repeat(70)+"."+ "C".repeat(86);

test("Render registration sends the owner UUID secret without a Supabase access token and persists the opaque credential",async()=>{
 const entries=new Map();
 let request;
 const result=await registerOwnSignedEncryptedPushTarget(userId,{
  saveSignedEncryptedPushTarget:async(id,value)=>entries.set(id,value),
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({ok:true,signed_encrypted_push_target:signedEncryptedPushTarget})};
  }
 });
 assert.equal(result,signedEncryptedPushTarget);
 assert.equal(request.url,"https://signal-backend-9tai.onrender.com/v2/register");
 assert.equal(request.options.method,"POST");
 assert.equal(request.options.headers.Authorization,undefined);
 assert.deepEqual(JSON.parse(request.options.body),{user_id:userId});
 assert.equal(entries.get(userId),signedEncryptedPushTarget);
 assert.doesNotMatch(request.options.body,/subscription_id|PushSubscription/);
});

test("OneSignal browser Web Push subscription types are accepted and other channels are rejected",()=>{
 for(const type of ["Web Push","ChromePush","FirefoxPush","SafariPush","SafariLegacyPush"]){
  assert.equal(isActiveWebPushSubscription({type,enabled:true,notification_types:1,id:"11111111-1111-4111-8111-111111111111"}),true,type);
 }
 for(const type of ["AndroidPush","iOSPush","Email","SMS","ChromeExtensionPush"]){
  assert.equal(isActiveWebPushSubscription({type,enabled:true,notification_types:1,id:"11111111-1111-4111-8111-111111111111"}),false,type);
 }
 assert.equal(isActiveWebPushSubscription({type:"ChromePush",enabled:false,notification_types:1,id:"11111111-1111-4111-8111-111111111111"}),false);
 assert.equal(isActiveWebPushSubscription({type:"FirefoxPush",enabled:true,notification_types:0,id:"11111111-1111-4111-8111-111111111111"}),false);
});

test("cached credential reads only the current IndexedDB value",async()=>{
 const stored=new Map([[userId,signedEncryptedPushTarget]]);
 let localStorageTouched=false;
 const result=await getCachedOwnSignedEncryptedPushTarget(userId,{
  readSignedEncryptedPushTarget:async id=>stored.get(id)||null,
  legacyStorage:{getItem(){localStorageTouched=true;return signedEncryptedPushTarget},removeItem(){localStorageTouched=true}}
 });
 assert.equal(result,signedEncryptedPushTarget);
 assert.equal(localStorageTouched,false);
});

test("409 subscription-not-ready does not repeat OneSignal lookup",async()=>{
 let calls=0;
 const result=await registerOwnSignedEncryptedPushTarget(userId,{
  fetchImpl:async()=>{
   calls++;
   return {ok:false,status:409,json:async()=>({ok:false,error:"web_push_subscription_not_ready"})};
  }
 });
 assert.equal(result,null);
 assert.equal(calls,1);
});

test("concurrent Render registrations for one identity share a single request",async()=>{
 const concurrentUserId="22222222-2222-4222-8222-222222222222";
 let calls=0,release;
 const pending=new Promise(resolve=>{release=resolve});
 const fetchImpl=async()=>{calls++;await pending;return {ok:false,status:409,json:async()=>({ok:false,error:"web_push_subscription_not_ready"})}};
 const first=registerOwnSignedEncryptedPushTarget(concurrentUserId,{fetchImpl});
 const second=registerOwnSignedEncryptedPushTarget(concurrentUserId,{fetchImpl});
 await Promise.resolve();
 assert.equal(calls,1);
 release();
 assert.equal(await first,null);
 assert.equal(await second,null);
});

test("409 suppresses repeated lookups until explicit retry",async()=>{
 const retryUserId="33333333-3333-4333-8333-333333333333";
 let calls=0;
 const fetchImpl=async()=>{calls++;return {ok:false,status:409,json:async()=>({ok:false,error:"web_push_subscription_not_ready"})}};
 assert.equal(await registerOwnSignedEncryptedPushTarget(retryUserId,{fetchImpl}),null);
 assert.equal(await registerOwnSignedEncryptedPushTarget(retryUserId,{fetchImpl}),null);
 assert.equal(calls,1);
 await registerOwnSignedEncryptedPushTarget(retryUserId,{fetchImpl,retryIfNotReady:true});
 assert.equal(calls,2);
});

test("push registration fails closed without the owner UUID secret",async()=>{
 let called=false;
 await assert.rejects(registerOwnSignedEncryptedPushTarget("bad",{fetchImpl:async()=>{called=true;}}),/Supabase Auth user ID/);
 assert.equal(called,false);
});

test("browser code never reads the OneSignal Subscription ID and login precedes opt-in",async()=>{
 const oneSignal=await readFile(new URL("../js/onesignal.js",import.meta.url),"utf8");
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 assert.doesNotMatch(oneSignal,/PushSubscription\.id/);
 assert.doesNotMatch(app,/getOptionalOneSignalSubscriptionId|PushSubscription\.id/);
 assert.match(app,/await loginOneSignalUser\(state\.supabaseUserId\)[\s\S]*?await enableOneSignalPush\(\)/);
 assert.match(app,/let pushPermissionRequestInFlight=null/);
 assert.match(app,/if\(pushPermissionRequestInFlight\)return pushPermissionRequestInFlight/);
 assert.match(app,/await getCachedOwnSignedEncryptedPushTarget/);
});

test("Supabase verifies Render-signed credentials locally and no longer calls Render for invitation or permission issuance",async()=>{
 const server=await readFile(new URL("../backend/server.js",import.meta.url),"utf8");
 const permission=await readFile(new URL("../backend/push-permission.js",import.meta.url),"utf8");
 const invitation=await readFile(new URL("../supabase/functions/create-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const redemption=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.ok(server.includes('app.post("/v2/register"'));
 assert.equal(server.includes("SUPABASE_URL"),false);
 assert.equal(server.includes("/auth/v1/user"),false);
 assert.equal(server.includes("authenticatedSupabaseUser"),false);
 assert.equal(server.includes("req.get(\"Authorization\" )"),false);
 assert.ok(server.includes("PUSH_CREDENTIAL_SIGNING_PRIVATE_KEY"));
 assert.ok(server.includes("signEncryptedPushTarget"));
 assert.ok(server.includes("PUSH_PERMISSION_SIGNING_PUBLIC_KEY"));
 assert.equal(server.includes("PUSH_CREDENTIAL_SIGNING_PUBLIC_KEY"),false);
 assert.ok(invitation.includes("extractVerifiedEncryptedPushTarget(signedEncryptedPushTarget,user.id)"));
 assert.equal(invitation.includes("fetch("),false);
 assert.equal(redemption.includes("verifyEncryptedPushTarget"),false);
 assert.ok(redemption.includes("signPairwisePushPermission(encryptedPushTarget,row.redeemer_surrogate_for_owner,user.id)"));
 assert.ok(redemption.includes("signPairwisePushPermission"));
 assert.equal(redemption.includes("signal-backend-9tai.onrender.com"),false);
 assert.equal(redemption.includes("invalidate_pairwise_invitation_for_service_v1"),false);
 assert.ok(submit.includes("extractVerifiedEncryptedPushTarget(body.signed_encrypted_push_target,user.id)"));
 assert.ok(submit.includes("signPairwisePushPermission"));
 assert.equal(submit.includes("v2/delegate-permission"),false);
 assert.ok(submit.includes("resolve_pairwise_push_permission_target_v1"));
 assert.ok(submit.includes("push_permission_ciphertext:permission"));
 assert.equal(server.includes('app.post("/v2/validate-invitation-credential"'),false);
 assert.equal(server.includes('app.post("/v2/permission"'),false);
 assert.equal(server.includes('app.post("/v2/delegate-permission"'),false);
});
