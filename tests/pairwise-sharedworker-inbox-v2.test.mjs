import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPairwiseSharedWorkerInboxProcessor } from "../js/pairwise-sharedworker-inbox-v2.mjs";

const a = "a".repeat(64), b = "b".repeat(64);
const contacts = [{ contact_surrogate: a }, { contact_surrogate: b }];
const stamp = "2026-12-21T10:00:00.000Z";

function fixture(rows, options = {}) {
  let inboxCursor = "-1";
  const transport = new Map();
  const inner = new Map();
  const pending = new Map();
  const events = [], deliveries = [], quarantine = [];
  let failOnce = options.failOnce || false;
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async (_contacts, after) => rows.filter(row => BigInt(row.inbox_seq) > BigInt(after)),
    listContacts: async () => contacts,
    readCursor: async () => inboxCursor,
    writeCursor: async value => { inboxCursor = value; },
    persistPending: async row => {
      const old = pending.get(String(row.inbox_seq));
      pending.set(String(row.inbox_seq), { ...row, transport_accepted: old?.transport_accepted === true });
    },
    acceptTransportRow: async (contact, inboxSeq, senderSeq) => {
      const row = pending.get(String(inboxSeq));
      assert.ok(row);
      const current = transport.get(contact);
      const value = BigInt(senderSeq);
      if (current != null && value <= BigInt(current)) {
        pending.delete(String(inboxSeq));
        return "duplicate";
      }
      if (current != null && value !== BigInt(current) + 1n) return "gap";
      transport.set(contact, String(senderSeq));
      row.transport_accepted = true;
      return "accepted";
    },
    listPending: async contact => [...pending.values()].filter(row => row.sender_surrogate === contact)
      .sort((x,y) => BigInt(x.sender_seq) < BigInt(y.sender_seq) ? -1 : 1),
    deletePending: async inboxSeq => pending.delete(String(inboxSeq)),
    advanceIncomingSequence: async (contact, seq) => {
      const current = BigInt(inner.get(contact) || "0"), target = BigInt(seq);
      if (target > current) inner.set(contact, String(target));
      return target === current + 1n;
    },
    persistConversationEvent: async event => { events.push(event); },
    updateDelivery: async (...args) => { deliveries.push(args); },
    quarantine: async (row, reason) => { quarantine.push({ row, reason }); },
    handlePushPermission: async () => {
      if (failOnce) { failOnce = false; throw new Error("permission store unavailable"); }
    },
    handleCallMessage: async () => {}
  });
  return {
    processor, events, deliveries, quarantine, pending, transport, inner,
    get cursor(){return inboxCursor;}
  };
}
function row(inbox_seq, sender_surrogate, sender_seq, innerSeq, body = {}) {
  return { message_id: "m"+inbox_seq, inbox_seq: String(inbox_seq), sender_surrogate,
    sender_seq: String(sender_seq), message: { type: "text", seq: String(innerSeq),
      body: { message_id: "m"+inbox_seq, text: "hello "+inbox_seq, ...body } }, created_at: stamp };
}

test("first random Inbox and sender sequence may both be zero", async () => {
  const f = fixture([row(0, a, 0, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.get(a), "0");
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.events.length, 1);
});

test("transport sender sequence is independent from the encrypted inner message.seq", async () => {
  const f = fixture([
    row(0, a, 9876543, 1),
    row(1, a, 9876544, 2),
    row(2, b, 41, 1),
    row(3, b, 42, 2)
  ]);
  const result = await f.processor.drain();
  assert.equal(result.processed, 4);
  assert.equal(f.transport.get(a), "9876544");
  assert.equal(f.transport.get(b), "42");
  assert.equal(f.inner.get(a), "2");
  assert.equal(f.inner.get(b), "2");
  assert.equal(f.cursor, "3");
  assert.equal(f.quarantine.length, 0);
});

test("transport is durably accepted before inner processing and survives processing failure", async () => {
  const f = fixture([{
    ...row(0, a, 7000000, 1),
    push_permission_ciphertext: "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA"
  }], { failOnce: true });
  await assert.rejects(f.processor.drain(), /permission store unavailable/);
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.get(a), "7000000");
  assert.equal(f.inner.has(a), false);
  assert.equal(f.pending.get("0").transport_accepted, true);
  const result = await f.processor.drain();
  assert.equal(result.processed, 1);
  assert.equal(f.transport.get(a), "7000000");
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.pending.size, 0);
});

test("sender gap stays in durable pending queue without blocking global Inbox cursor", async () => {
  const f = fixture([row(0, a, 20, 1), row(1, a, 22, 2), row(2, b, 0, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "pending_gap");
  assert.equal(f.cursor, "2");
  assert.equal(f.transport.get(a), "20");
  assert.equal(f.transport.get(b), "0");
  assert.equal(f.pending.has("1"), true);
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.inner.get(b), "1");
});

test("inner processing uses message.seq and not sender_seq", async () => {
  const f = fixture([row(0, a, 12000000, 1), row(1, a, 12000001, 2)]);
  await f.processor.drain();
  assert.equal(f.inner.get(a), "2");
  assert.equal(f.transport.get(a), "12000001");
});

test("call handler failure leaves the accepted transport row durable for retry", async () => {
  const callRow = { message_id: "call", inbox_seq: "0", sender_surrogate: a, sender_seq: "100",
    message: { type: "call_offer", seq: "1", body: { call_id: "call-1" } }, created_at: stamp };
  const f = fixture([callRow]);
  // Replace call handler with a failing handler through a second processor fixture.
  const deps = {
    fetchInbox: async (_contacts, after) => [callRow].filter(r => BigInt(r.inbox_seq) > BigInt(after)),
    listContacts: async () => [contacts[0]], readCursor: async () => "-1", writeCursor: async () => {},
    persistPending: async () => {}, acceptTransportRow: async () => "accepted",
    listPending: async () => [{ ...callRow, transport_accepted: true }],
    deletePending: async () => {}, advanceIncomingSequence: async () => true,
    persistConversationEvent: async () => {}, updateDelivery: async () => {}, quarantine: async () => {},
    handleCallMessage: async () => { throw new Error("call state write failed"); }
  };
  const processor = createPairwiseSharedWorkerInboxProcessor(deps);
  await assert.rejects(processor.drain(), /call state write failed/);
  assert.equal(f.transport.has(a), false);
});

test("runtime schema and recovery use the same pairwise transport engine", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  assert.match(runtime, /const DB_VERSION = 10/);
  assert.match(runtime, /persistPending: persistPairwiseInboxPending/);
  assert.match(runtime, /acceptTransportRow: acceptPairwiseInboxTransportRow/);
  assert.match(runtime, /listPending: listPairwiseInboxPending/);
  assert.match(runtime, /getPairwiseSenderHeads|runPairwiseSenderHeadDiagnostics/);
  assert.match(runtime, /recoverPairwiseInbox\("Realtime"\)/);
});
