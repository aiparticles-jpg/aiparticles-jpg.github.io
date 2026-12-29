import test from "node:test";
import assert from "node:assert/strict";
import { registerOwnSignedEncryptedPushTarget, getCachedOwnSignedEncryptedPushTarget } from "../js/signed-encrypted-push-target-client.mjs";
import { readFile } from "node:fs/promises";

const userId="11111111-1111-4111-8111-111111111111";
const subscriptionId="22222222-2222-4222-8222-222222222222";
const otherSubscriptionId="33333333-3333-4333-8333-333333333333";
const signedEncryptedPushTarget="v2.AAAAAAAAAAAAAAAA."+ "B".repeat(70)+"."+ "C".repeat(86);

test("Render registration receives the owner's UUID and browser's own OneSignal Subscription ID",async()=>{
 const entries=new Map();let request;
 const result=await registerOwnSignedEncryptedPushTarget(userId,subscriptionId,{
  saveSignedEncryptedPushTarget:async(owner,sub,value)=>entries.set(owner+":"+sub,value),
  fetchImpl:async(url,options)=>{
   request={url,options};
   return {ok:true,status:200,json:async()=>({ok:true,signed_encrypted_push_target:signedEncryptedPushTarget})};
  }
 });
 assert.equal(result,signedEncryptedPushTarget);
 assert.equal(request.url,"https://signal-backend-9tai.onrender.com/v2/register");
 assert.equal(request.options.method,"POST");
 assert.equal(request.options.headers.Authorization,undefined);
 assert.deepEqual(JSON.parse(request.options.body),{user_id:userId,subscription_id:subscriptionId});
 assert.equal(entries.get(userId+":"+subscriptionId),signedEncryptedPushTarget);
});

test("cached credentials are scoped to the exact owner and OneSignal Subscription ID",async()=>{
 const stored=new Map([[userId+":"+subscriptionId,signedEncryptedPushTarget]]);
 const read=async(owner,sub)=>stored.get(owner+":"+sub)||null;
 assert.equal(await getCachedOwnSignedEncryptedPushTarget(userId,subscriptionId,{readSignedEncryptedPushTarget:read}),signedEncryptedPushTarget);
 assert.equal(await getCachedOwnSignedEncryptedPushTarget(userId,otherSubscriptionId,{readSignedEncryptedPushTarget:read}),null);
 assert.equal(await getCachedOwnSignedEncryptedPushTarget(userId,null,{readSignedEncryptedPushTarget:read}),null);
});

test("concurrent registrations for the same owner and subscription share one request",async()=>{
 let calls=0,release;const pending=new Promise(resolve=>{release=resolve});
 const fetchImpl=async()=>{calls++;await pending;return {ok:true,status:200,json:async()=>({ok:true,signed_encrypted_push_target:signedEncryptedPushTarget})}};
 const saveSignedEncryptedPushTarget=async()=>{};
 const first=registerOwnSignedEncryptedPushTarget(userId,subscriptionId,{fetchImpl,saveSignedEncryptedPushTarget});
 const second=registerOwnSignedEncryptedPushTarget(userId,subscriptionId,{fetchImpl,saveSignedEncryptedPushTarget});
 await Promise.resolve();assert.equal(calls,1);release();
 assert.equal(await first,signedEncryptedPushTarget);assert.equal(await second,signedEncryptedPushTarget);
});

test("different OneSignal subscriptions are registered independently",async()=>{
 let calls=0;
 const fetchImpl=async()=>{calls++;return {ok:true,status:200,json:async()=>({ok:true,signed_encrypted_push_target:signedEncryptedPushTarget})}};
 await registerOwnSignedEncryptedPushTarget(userId,subscriptionId,{fetchImpl,saveSignedEncryptedPushTarget:async()=>{}});
 await registerOwnSignedEncryptedPushTarget(userId,otherSubscriptionId,{fetchImpl,saveSignedEncryptedPushTarget:async()=>{}});
 assert.equal(calls,2);
});

test("registration fails closed without either UUID",async()=>{
 let called=false;const fetchImpl=async()=>{called=true};
 await assert.rejects(registerOwnSignedEncryptedPushTarget("bad",subscriptionId,{fetchImpl}),/Supabase Auth user ID/);
 await assert.rejects(registerOwnSignedEncryptedPushTarget(userId,"bad",{fetchImpl}),/OneSignal Subscription ID/);
 assert.equal(called,false);
});

test("OneSignal change events provide this browser's Subscription ID; Render no longer looks it up",async()=>{
 const oneSignal=await readFile(new URL("../js/onesignal.js",import.meta.url),"utf8");
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const server=await readFile(new URL("../backend/server.js",import.meta.url),"utf8");
 const store=await readFile(new URL("../js/pairwise-signed-encrypted-push-target-store.mjs",import.meta.url),"utf8");
 assert.ok(oneSignal.includes('subscription.addEventListener("change"'));
 assert.ok(oneSignal.includes("subscription.id"));
 assert.ok(oneSignal.includes("subscription.optedIn"));
 assert.ok(app.includes("prepareOneSignalPushSubscription(handleOneSignalSubscriptionReady)"));
 assert.ok(app.includes("getOneSignalSubscriptionId()"));
 assert.ok(store.includes('crypto.subtle.digest("SHA-256"'));
 assert.match(store,/const DB_VERSION = 1/);
 assert.match(store,/await initializeLocalStore\(\)/);
 assert.equal(store.includes("subscription_id:"),false);
 assert.equal(server.includes("createOneSignalUserLookup"),false);
 assert.equal(server.includes("isActiveWebPushSubscription"),false);
});

test("startup starts Render wake, OneSignal preparation and Supabase Auth before awaiting Auth",async()=>{
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const start=app.indexOf("async function initializeApp()");
 const end=app.indexOf("\n}",start);
 const init=app.slice(start,end);
 assert.ok(init.includes("wakeRenderBackend()"));
 assert.ok(init.includes("prepareOneSignalPushSubscription"));
 assert.ok(init.includes("const supabaseIdentityPromise=getSupabaseIdentity()"));
 assert.ok(init.includes("await supabaseIdentityPromise"));
 assert.ok(app.includes("https://signal-backend-9tai.onrender.com/api/health"));
 assert.equal(app.includes("checkPushBackendAvailability"),false);
});

test("Render /v2/register encrypts the supplied Subscription ID and signs it for the owner",async()=>{
 const server=await readFile(new URL("../backend/server.js",import.meta.url),"utf8");
 const start=server.indexOf('app.post("/v2/register"');
 const end=server.indexOf('app.post("/v2/push"',start);
 const route=server.slice(start,end);
 assert.ok(server.includes("subscription_id"));
 assert.ok(route.includes("sealEncryptedPushTarget(subscriptionId,keyHex)"));
 assert.ok(route.includes("signEncryptedPushTarget(encryptedPayload,ownerId)"));
 assert.equal(route.includes("oneSignalUserLookup"),false);
 assert.equal(route.includes("ONESIGNAL_REST_API_KEY"),false);
});
