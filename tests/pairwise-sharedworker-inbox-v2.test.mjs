import test from "node:test";
import assert from "node:assert/strict";
import { createPairwiseSharedWorkerInboxProcessor } from "../js/pairwise-sharedworker-inbox-v2.mjs";

const surrogate = "a".repeat(64);
const context = "b".repeat(64);
const contact = { contact_surrogate: surrogate, conversation_context: context };
const stamp = "2026-12-19T10:00:00.000Z";

function fixture(rows) {
  let cursor = "0";
  let incoming = "0";
  const events = [];
  const deliveries = [];
  const quarantine = [];
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async (_contacts, after) => rows.filter(row => BigInt(row.recipient_seq) > BigInt(after)),
    listContacts: async () => [contact],
    readCursor: async () => cursor,
    writeCursor: async value => { cursor = value; },
    readIncomingSequence: async () => incoming,
    advanceIncomingSequence: async (_peer, value) => {
      if (BigInt(value) !== BigInt(incoming) + 1n) return false;
      incoming = value;
      return true;
    },
    persistConversationEvent: async event => { events.push(event); },
    updateDelivery: async (...args) => { deliveries.push(args); },
    quarantine: async (row, reason) => { quarantine.push({ row, reason }); }
  });
  return { processor, events, deliveries, quarantine, get cursor() { return cursor; }, get incoming() { return incoming; } };
}

test("pairwise SharedWorker persists incoming text and delivery receipts before advancing durable cursor", async () => {
  const rows = [
    { recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
      message: { type: "text", seq: "1", body: { message_id: "m1", text: "hello" } }, created_at: stamp },
    { recipient_seq: "2", sender_surrogate: surrogate, conversation_context: context, sender_seq: "2",
      message: { type: "delivered", seq: "2", body: { message_id: "out1" } }, created_at: stamp }
  ];
  const f = fixture(rows);
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 2);
  assert.equal(f.cursor, "2");
  assert.equal(f.incoming, "2");
  assert.equal(f.events[0].contact_surrogate, surrogate);
  assert.equal(f.events[0].text, "hello");
  assert.deepEqual(f.deliveries[0].slice(0, 3), [surrogate, "out1", "delivered"]);
  assert.equal(f.quarantine.length, 0);
});

test("pairwise SharedWorker quarantines sender gaps without advancing recipient cursor", async () => {
  const rows = [{
    recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "2",
    message: { type: "text", seq: "2", body: { message_id: "m2", text: "gap" } }, created_at: stamp
  }];
  const f = fixture(rows);
  await f.processor.drain();
  assert.equal(f.cursor, "0");
  assert.equal(f.incoming, "0");
  assert.equal(f.quarantine[0].reason, "sender_sequence_gap");
});

test("pairwise SharedWorker does not silently consume unsupported signaling types", async () => {
  const rows = [{
    recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
    message: { type: "hello", seq: "1", body: {} }, created_at: stamp
  }];
  const f = fixture(rows);
  await f.processor.drain();
  assert.equal(f.cursor, "0");
  assert.equal(f.incoming, "0");
  assert.equal(f.quarantine[0].reason, "unsupported_pairwise_message_type");
});
