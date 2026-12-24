import test from "node:test";
import assert from "node:assert/strict";
import { registerOwnPushCredential, getCachedOwnPushCredential } from "../js/push-credential-client.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
const require=createRequire(import.meta.url);
const { isActiveWebPushSubscription }=require("../backend/onesignal-subscription.js");

const userId="11111111-1111-4111-8111-111111111111";
const accessToken="eyJhbGciOiJIUzI1NiJ9.test.access-token";
const credential="v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB";

test("Render registration sends only the Supabase Auth token and persists opaque credential through IndexedDB adapter",async()=>{
 const entries=new Map();
 let request;
 const result=await registerOwnPushCredential(userId,accessToken,{
  saveCredential:async(id,value)=>entries.set(id,value),
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({ok:true,credential})};
  }
 });
 assert.equal(result,credential);
 assert.equal(request.url,"https://signal-backend-9tai.onrender.com/v2/register");
 assert.equal(request.options.method,"POST");
 assert.equal(request.options.headers.Authorization,"Bearer "+accessToken);
 assert.deepEqual(JSON.parse(request.options.body),{});
 assert.equal(entries.get(userId),credential);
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

test("legacy localStorage credential migrates to IndexedDB and is removed only after successful write",async()=>{
 const legacy=new Map([["voicelink.push-credential.v1:"+userId,credential]]);
 const stored=new Map();
 const result=await getCachedOwnPushCredential(userId,{
  readCredential:async id=>stored.get(id)||null,
  writeCredential:async(id,value)=>stored.set(id,value),
  legacyStorage:{getItem:key=>legacy.get(key)||null,removeItem:key=>legacy.delete(key)}
 });
 assert.equal(result,credential);
 assert.equal(stored.get(userId),credential);
 assert.equal(legacy.has("voicelink.push-credential.v1:"+userId),false);
});

test("legacy credential remains in localStorage if IndexedDB migration fails",async()=>{
 const legacy=new Map([["voicelink.push-credential.v1:"+userId,credential]]);
 await assert.rejects(getCachedOwnPushCredential(userId,{
  readCredential:async()=>null,
  writeCredential:async()=>{throw new Error("indexeddb unavailable");},
  legacyStorage:{getItem:key=>legacy.get(key)||null,removeItem:key=>legacy.delete(key)}
 }),/indexeddb unavailable/);
 assert.equal(legacy.get("voicelink.push-credential.v1:"+userId),credential);
});

test("409 subscription-not-ready does not repeat OneSignal lookup",async()=>{
 let calls=0;
 const result=await registerOwnPushCredential(userId,accessToken,{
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
 const first=registerOwnPushCredential(concurrentUserId,accessToken,{fetchImpl});
 const second=registerOwnPushCredential(concurrentUserId,accessToken,{fetchImpl});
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
 assert.equal(await registerOwnPushCredential(retryUserId,accessToken,{fetchImpl}),null);
 assert.equal(await registerOwnPushCredential(retryUserId,accessToken,{fetchImpl}),null);
 assert.equal(calls,1);
 await registerOwnPushCredential(retryUserId,accessToken,{fetchImpl,retryIfNotReady:true});
 assert.equal(calls,2);
});

test("push registration fails closed without the Supabase identity and access token",async()=>{
 let called=false;
 await assert.rejects(registerOwnPushCredential(userId,"",{fetchImpl:async()=>{called=true;}}),/Supabase Auth identity/);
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
 assert.match(app,/await getCachedOwnPushCredential/);
});

test("Render validates invitation credentials against the invitation owner before redemption",async()=>{
 const server=await readFile(new URL("../backend/server.js",import.meta.url),"utf8");
 const lookup=await readFile(new URL("../backend/onesignal-user-lookup.js",import.meta.url),"utf8");
 const invitation=await readFile(new URL("../supabase/functions/create-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const redemption=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 assert.ok(server.includes('app.post("/v2/register"'));
 assert.ok(lookup.includes("users/by/external_id"));
 assert.ok(server.includes("owner_user_id: auth.user.id.toLowerCase()"));
 assert.ok(server.includes("subscription_id: subscription.id.toLowerCase()"));
 assert.ok(server.includes('app.post("/v2/validate-invitation-credential"'));
 assert.ok(server.includes("owner.owner_user_id.toLowerCase() !== expectedOwnerId.toLowerCase()"));
 assert.equal(invitation.includes("validate-owner-credential"),false);
 assert.equal(invitation.includes("credentialPattern"),false);
 assert.equal(invitation.includes("fetch("),false);
 assert.ok(invitation.includes("invitationPayload=pushCredential===null?{}:{push_credential:pushCredential}"));
 assert.ok(redemption.includes("v2/validate-invitation-credential"));
 assert.ok(redemption.includes("invalidate_pairwise_invitation_for_service_v1"));
 assert.ok(redemption.indexOf("invalidate_pairwise_invitation_for_service_v1") < redemption.indexOf("redeem_pairwise_invitation_for_service_v2"));
 assert.equal(invitation.includes("subscription_id"),false);
});
