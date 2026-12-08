import test from "node:test";
import assert from "node:assert/strict";
import { decryptSupabaseInboxWithLocalKeys } from "../js/supabase-inbox-worker-domain.mjs";
const secretA="A".repeat(43),secretB="B".repeat(43),record={sender_id:"sender"};
test("contact key precedence and no key material in result",async()=>{
 const attempted=[];const result=await decryptSupabaseInboxWithLocalKeys(record,{
  getContact:async()=>({pending_secret:secretA,invitation_id:secretB,previous_secret:"C".repeat(43),historical_secrets:[{secret:"D".repeat(43)}]}),
  listIssuedInvitations:async()=>[],decrypt:async(_r,s)=>{attempted.push(s);if(s!==secretB)throw Object.assign(Error("bad"),{name:"OperationError"});return {type:"text",seq:"2",body:{}}},
  fingerprint:async s=>"fp-"+s[0]});
 assert.deepEqual(attempted,[secretA,secretB]);assert.equal(result.matchedKeySlot,"invitation_id");assert.equal(result.message.type,"text");
 assert.equal(JSON.stringify(result).includes(secretA),false);assert.equal(JSON.stringify(result).includes(secretB),false);
});
test("first-contact invitation resolution returns only invitation id",async()=>{
 const result=await decryptSupabaseInboxWithLocalKeys(record,{getContact:async()=>null,listIssuedInvitations:async()=>[{id:"invite-1",secret:secretA,revoked:false}],decrypt:async()=>({type:"contact_accept",seq:"1",body:{invitation_id:"invite-1"}})});
 assert.equal(result.invitationId,"invite-1");assert.equal(JSON.stringify(result).includes(secretA),false);
});
test("revoked and mismatched invitations are not accepted",async()=>{
 const result=await decryptSupabaseInboxWithLocalKeys(record,{getContact:async()=>null,listIssuedInvitations:async()=>[{id:"revoked",secret:secretA,revoked:true},{id:"active",secret:secretB}],decrypt:async()=>({type:"contact_accept",seq:"1",body:{invitation_id:"other"}})});
 assert.equal(result.message,null);assert.equal(result.failure,"unknown_contact_or_invitation");assert.equal(result.invitationAttempts,1);
});
