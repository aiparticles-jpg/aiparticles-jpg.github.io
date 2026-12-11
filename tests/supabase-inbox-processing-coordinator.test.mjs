import test from "node:test";
import assert from "node:assert/strict";
import { awaitInboxProcessorAckAndCommit } from "../js/supabase-inbox-processing-coordinator.mjs";

function fixture() {
  const writes = [];
  let cursor = 40n;
  return {
    writes,
    get cursor() { return cursor.toString(); },
    run: args => awaitInboxProcessorAckAndCommit({
      sequenceInspection: {status:"next"}, senderId:"peer", senderSequence:"9",
      recipientSequence:"41",
      advanceSenderSequence: async (...v) => { writes.push(["sender",...v]); return "advanced"; },
      commitRecipientCursor: async seq => { writes.push(["cursor",seq]); cursor = BigInt(seq); },
      readRecipientCursor: async () => cursor.toString(),
      ...args
    })
  };
}
test("waits for page ACK before advancing sender sequence and recipient cursor", async () => {
  const f=fixture();
  const result=await f.run({result:null,requestPageProcessing:async()=>{
    assert.deepEqual(f.writes,[]);
    return true;
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(f.writes,[["sender","peer","9"],["cursor","41"]]);
});
test("Worker-side success still waits for page ACK before either cursor advances", async () => {
  const f=fixture();
  let requested = false;
  const result=await f.run({result:true,requestPageProcessing:async()=>{
    requested = true;
    assert.deepEqual(f.writes,[]);
    return false;
  }});
  assert.equal(requested,true);
  assert.deepEqual(result,{ok:false,reason:"not-accepted"});
  assert.deepEqual(f.writes,[]);
  assert.equal(f.cursor,"40");
});
test("out-of-order historical sequence is recorded only after page ACK", async () => {
  const f=fixture();
  const order=[];
  const result=await f.run({
    result:true,
    sequenceInspection:{status:"gap"},
    requestPageProcessing:async()=>{order.push("ack");return true;},
    commitSenderSequence:async()=>{order.push("sender-sequence");return "deferred";}
  });
  assert.equal(result.ok,true);
  assert.deepEqual(order,["ack","sender-sequence"]);
  assert.deepEqual(f.writes,[["cursor","41"]]);
});
test("processor timeout or disconnect rejection leaves both cursors unchanged", async () => {
  for (const error of [new Error("processor disconnected"),new Error("ACK timeout")]) {
    const f=fixture();
    await assert.rejects(f.run({result:null,requestPageProcessing:async()=>{throw error;}}),error);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.cursor,"40");
  }
});
test("negative ACK does not advance either cursor", async () => {
  const f=fixture();
  const result=await f.run({result:false,requestPageProcessing:async()=>false});
  assert.deepEqual(result,{ok:false,reason:"not-accepted"});
  assert.deepEqual(f.writes,[]);
  assert.equal(f.cursor,"40");
});
test("sender sequence failure stops recipient cursor commit", async () => {
  const f=fixture();
  const result=await f.run({result:true,requestPageProcessing:async()=>true,
    advanceSenderSequence:async(...v)=>{f.writes.push(["sender",...v]);return "blocked";}});
  assert.equal(result.reason,"sender-sequence-not-advanced");
  assert.equal(f.writes.length,1);
  assert.equal(f.cursor,"40");
});
test("quarantine replay that is still blocked is not reported as restored", async () => {
  const f=fixture();
  const result=await f.run({result:"QUARANTINED",quarantineReplay:true});
  assert.deepEqual(result,{ok:false,reason:"still-quarantined"});
  assert.deepEqual(f.writes,[]);
  assert.equal(f.cursor,"40");
});
test("successfully replayed quarantine record is accepted without rewriting recipient cursor", async () => {
  const f=fixture();
  const result=await f.run({result:true,quarantineReplay:true,requestPageProcessing:async()=>true});
  assert.equal(result.ok,true);
  assert.deepEqual(f.writes,[["sender","peer","9"]]);
  assert.equal(f.cursor,"40");
});
test("cursor write is verified before processing is reported complete", async () => {
  const f=fixture();
  const result=await f.run({result:true,requestPageProcessing:async()=>true,
    commitRecipientCursor:async()=>f.writes.push(["cursor-write-failed"])});
  assert.equal(result.reason,"recipient-cursor-not-committed");
});
