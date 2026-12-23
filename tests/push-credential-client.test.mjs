import test from "node:test";
import assert from "node:assert/strict";
import { registerOwnPushCredential, getCachedOwnPushCredential } from "../js/push-credential-client.mjs";
import { readFile } from "node:fs/promises";

const userId="11111111-1111-4111-8111-111111111111";
const accessToken="eyJhbGciOiJIUzI1NiJ9.test.access-token";
const credential="v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB";

test("Render registration sends only the Supabase Auth token and stores the opaque credential",async()=>{
 const entries=new Map();
 globalThis.localStorage={getItem:key=>entries.get(key)||null,setItem:(key,value)=>entries.set(key,value)};
 let request;
 const result=await registerOwnPushCredential(userId,accessToken,{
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
 assert.equal(getCachedOwnPushCredential(userId),credential);
 assert.doesNotMatch(request.options.body,/subscription_id|PushSubscription/);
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
});
