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

test("stale contact keys fall back to a matching newly issued invitation",async()=>{
 const stale="S".repeat(43),fresh="F".repeat(43),attempted=[];
 const result=await decryptSupabaseInboxWithLocalKeys(record,{
  getContact:async()=>({pending_secret:stale,invitation_id:stale,previous_secret:""}),
  listIssuedInvitations:async()=>[{id:"fresh-invite",secret:fresh,revoked:false}],
  decrypt:async(_r,s)=>{
   attempted.push(s);
   if(s!==fresh)throw Object.assign(Error("authentication failed"),{name:"OperationError"});
   return {type:"contact_accept",seq:"1",body:{invitation_id:"fresh-invite"}};
  }
 });
 assert.deepEqual(attempted,[stale,fresh]);
 assert.equal(result.contactFound,false);
 assert.equal(result.invitationId,"fresh-invite");
 assert.equal(result.staleContactKeyFallback,true);
 assert.equal(result.message.type,"contact_accept");
 assert.equal(JSON.stringify(result).includes(fresh),false);
});

test("stale contact fallback rejects invitation payloads with a mismatched invitation id",async()=>{
 const result=await decryptSupabaseInboxWithLocalKeys(record,{
  getContact:async()=>({invitation_id:secretA}),
  listIssuedInvitations:async()=>[{id:"fresh-invite",secret:secretB,revoked:false}],
  decrypt:async(_r,s)=>{
   if(s===secretA||s===secretB)throw Object.assign(Error("authentication failed"),{name:"OperationError"});
  }
 });
 assert.equal(result.contactFound,true);
 assert.equal(result.message,null);
 assert.equal(result.failure,"aes_gcm_decrypt_failed");
});


test("legacy issued invitation with id-only key decrypts stale-contact contact_accept",async()=>{
 const stale="S".repeat(43),fresh="F".repeat(43),attempted=[];
 const result=await decryptSupabaseInboxWithLocalKeys(record,{
  getContact:async()=>({pending_secret:stale,invitation_id:stale,previous_secret:""}),
  // Older local-store rows predate the explicit secret property. In this
  // protocol the raw 256-bit invitation id is also the shared secret.
  listIssuedInvitations:async()=>[{id:fresh,revoked:false}],
  decrypt:async(_record,secret)=>{
   attempted.push(secret);
   if(secret!==fresh)throw Object.assign(Error("authentication failed"),{name:"OperationError"});
   return {type:"contact_accept",seq:"1",body:{invitation_id:fresh}};
  }
 });
 assert.deepEqual(attempted,[stale,fresh]);
 assert.equal(result.contactFound,false);
 assert.equal(result.invitationId,fresh);
 assert.equal(result.staleContactKeyFallback,true);
 assert.equal(JSON.stringify(result).includes(fresh),false);
});
