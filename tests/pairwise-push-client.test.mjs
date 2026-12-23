import test from "node:test";
import assert from "node:assert/strict";
import { sendPairwisePushEvent } from "../js/pairwise-push-client.mjs";

const userId="11111111-1111-4111-8111-111111111111";
const accessToken="eyJhbGciOiJIUzI1NiJ9.test.access-token";
const callId="22222222-2222-4222-8222-222222222222";
const permission="v1."+ "A".repeat(16)+"."+ "B".repeat(24);

test("sends only the v2 permission envelope to Render",async()=>{
 let request;
 const result=await sendPairwisePushEvent({
  userId,accessToken,permissionCiphertext:permission,event:"new_message",callId,
  expiresAt:200000,senderName:"Damir",now:100000,
  fetchImpl:async(url,options)=>{request={url,options};return {ok:true,status:200,json:async()=>({ok:true})};}
 });
 assert.deepEqual(result,{ok:true,event:"new_message",call_id:callId});
 assert.equal(request.url,"https://signal-backend-9tai.onrender.com/v2/push");
 assert.equal(request.options.method,"POST");
 assert.equal(request.options.headers.Authorization,"Bearer "+accessToken);
 const body=JSON.parse(request.options.body);
 assert.deepEqual(body,{v:2,user_id:userId,timestamp:100000,event:"new_message",call_id:callId,permission,expires_at:200000,sender_name:"Damir"});
});

test("supports pairwise incoming call push and rejects malformed or legacy identities",async()=>{
 let request;
 await sendPairwisePushEvent({userId,accessToken,permissionCiphertext:permission,event:"incoming_call",callId,expiresAt:200000,now:100000,
  fetchImpl:async(_url,options)=>{request=JSON.parse(options.body);return {ok:true,json:async()=>({})};}});
 assert.equal(request.event,"incoming_call");
 await assert.rejects(sendPairwisePushEvent({userId:"bad",accessToken,permissionCiphertext:permission,event:"new_message",callId,expiresAt:200000,now:100000,fetchImpl:async()=>({ok:true,json:async()=>({})})}));
 await assert.rejects(sendPairwisePushEvent({userId,accessToken,permissionCiphertext:permission,event:"legacy",callId,expiresAt:200000,now:100000,fetchImpl:async()=>({ok:true,json:async()=>({})})}));
});

test("propagates Render rejection without claiming delivery",async()=>{
 await assert.rejects(sendPairwisePushEvent({userId,accessToken,permissionCiphertext:permission,event:"new_message",callId,expiresAt:200000,now:100000,
  fetchImpl:async()=>({ok:false,status:403,json:async()=>({error:"permission_rejected"})})}),/HTTP 403: permission_rejected/);
});
