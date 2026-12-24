import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require=createRequire(import.meta.url);
const {createOneSignalUserLookup}=require("../backend/onesignal-user-lookup.js");

test("OneSignal user lookups are serialized and spaced across concurrent callers",async()=>{
 let clock=0;
 const starts=[];
 const sleeps=[];
 const lookup=createOneSignalUserLookup({
  minIntervalMs:1100,
  now:()=>clock,
  sleep:async ms=>{sleeps.push(ms);clock+=ms;},
  fetchImpl:async()=>{starts.push(clock);return {status:200,ok:true};}
 });
 await Promise.all([
  lookup.lookup({appId:"app",externalId:"one",apiKey:"key"}),
  lookup.lookup({appId:"app",externalId:"two",apiKey:"key"}),
  lookup.lookup({appId:"app",externalId:"three",apiKey:"key"})
 ]);
 assert.deepEqual(starts,[0,1100,2200]);
 assert.deepEqual(sleeps,[1100,1100]);
});

test("OneSignal 429 honors Retry-After before retrying",async()=>{
 let clock=0;
 const starts=[];
 const events=[];
 let calls=0;
 const lookup=createOneSignalUserLookup({
  minIntervalMs:1100,
  now:()=>clock,
  sleep:async ms=>{clock+=ms;},
  onAttempt:event=>events.push(event),
  fetchImpl:async()=>{
   starts.push(clock);
   calls++;
   return calls===1
    ? {status:429,ok:false,headers:{get:name=>name==="Retry-After"?"3":null}}
    : {status:200,ok:true};
  }
 });
 const response=await lookup.lookup({appId:"app",externalId:"user",apiKey:"key"});
 assert.equal(response.status,200);
 assert.deepEqual(starts,[0,3000]);
 assert.equal(events[0].retryAfterMs,3000);
 assert.equal(events[0].status,429);
});
