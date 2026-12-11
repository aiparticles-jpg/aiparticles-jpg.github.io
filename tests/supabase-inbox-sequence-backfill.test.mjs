import test from "node:test";
import assert from "node:assert/strict";
import { replaySupabaseSenderSequenceBackfill } from "../js/supabase-inbox-sequence-backfill.mjs";

test("replays older durable rows in order until the missing sender sequence is filled", async () => {
  let incoming = 80n;
  const processed = [];
  const rows = [81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91].map(seq => ({
    sender_id: "peer", recipient_seq: String(seq + 100), sender_seq: String(seq)
  }));
  const result = await replaySupabaseSenderSequenceBackfill({
    rows, senderId: "peer", targetSequence: "91",
    readIncomingSequence: async () => incoming.toString(),
    processRecord: async row => {
      processed.push(row.sender_seq);
      if (BigInt(row.sender_seq) === incoming + 1n) incoming++;
      return BigInt(row.sender_seq) === incoming ? true : false;
    }
  });
  assert.deepEqual(processed, ["81","82","83","84","85","86","87","88","89","90"]);
  assert.deepEqual(result, { before: "80", after: "90", attempted: 10, skippedDuplicates: 0, advanced: 10, ready: true });
});

test("does not claim a gap is repaired when the durable history lacks a missing sequence", async () => {
  let incoming = 80n;
  const rows = [{ sender_id: "peer", sender_seq: "82" }, { sender_id: "peer", sender_seq: "91" }];
  const result = await replaySupabaseSenderSequenceBackfill({
    rows, senderId: "peer", targetSequence: "91",
    readIncomingSequence: async () => incoming.toString(),
    processRecord: async row => {
      if (BigInt(row.sender_seq) === incoming + 1n) incoming++;
      return false;
    }
  });
  assert.equal(result.ready, false);
  assert.equal(result.after, "80");
  assert.equal(result.advanced, 0);
  assert.equal(result.skippedDuplicates, 0);
});

test("stops before replaying rows at or beyond the blocked target", async () => {
  let incoming = 4n;
  const processed = [];
  const result = await replaySupabaseSenderSequenceBackfill({
    rows: [{sender_id:"peer",sender_seq:"5"},{sender_id:"peer",sender_seq:"6"}],
    senderId:"peer",targetSequence:"6",
    readIncomingSequence:async()=>incoming.toString(),
    processRecord:async row=>{processed.push(row.sender_seq);incoming++;}
  });
  assert.deepEqual(processed, ["5"]);
  assert.equal(result.ready, true);
});

test("counts already handled durable rows without treating them as failed attempts", async () => {
  let incoming = 80n;
  const rows = [
    { sender_id: "peer", sender_seq: "12" },
    { sender_id: "peer", sender_seq: "80" },
    { sender_id: "peer", sender_seq: "81" },
    { sender_id: "peer", sender_seq: "82" }
  ];
  const result = await replaySupabaseSenderSequenceBackfill({
    rows, senderId: "peer", targetSequence: "83",
    readIncomingSequence: async () => incoming.toString(),
    processRecord: async row => {
      const seq = BigInt(row.sender_seq);
      if (seq <= incoming) return "DUPLICATE";
      if (seq === incoming + 1n) incoming = seq;
      return true;
    }
  });
  assert.deepEqual(result, {
    before: "80", after: "82", attempted: 4,
    skippedDuplicates: 2, advanced: 2, ready: true
  });
});
