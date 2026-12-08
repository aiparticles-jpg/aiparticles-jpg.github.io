import test from "node:test";
import assert from "node:assert/strict";
import { sendSupabaseOutboxMessage, flushSupabaseOutboxQueue } from "../js/supabase-outbox-domain.mjs";

const sender = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const secret = "A".repeat(43);
const contact = {
  user_id: peer, invitation_id: secret, name: "peer",
  supabase_contact_accepted_at: "2026-01-01T00:00:00Z"
};
function setup({ failFirst = false } = {}) {
  const records = [];
  const calls = { enqueue: 0, encrypt: 0, submit: [], deleted: [] };
  let sequence = 0;
  return {
    records, calls,
    dependencies: {
      enqueueMessage: async (id, type, body, dedupe) => {
        calls.enqueue++;
        const existing = dedupe ? records.find(item => item.dedupe_key === dedupe) : null;
        if (existing) return existing;
        const item = { id: id + ":" + (++sequence), peer_id: id, sequence: String(sequence), type,
          body: structuredClone(body), status: "preparing", dedupe_key: dedupe };
        records.push(item);
        return item;
      },
      listMessages: async id => records.filter(item => item.peer_id === id)
        .sort((a,b) => Number(a.sequence)-Number(b.sequence)),
      saveEnvelope: async (id, payload, metadata) => {
        const item = records.find(value => value.id === id);
        item.payload = payload; item.key_fingerprint = metadata.keyFingerprint;
        item.key_slot = metadata.keySlot; delete item.body; return item;
      },
      deleteMessage: async id => {
        calls.deleted.push(id);
        const index = records.findIndex(item => item.id === id);
        if (index >= 0) records.splice(index, 1);
        return true;
      },
      encryptMessage: async args => {
        calls.encrypt++;
        return { v: 1, data: "cipher-" + args.message.seq };
      },
      fingerprintSecret: async () => "0123456789abcdef",
      submitMessage: async args => {
        calls.submit.push(args.payload.data);
        if (failFirst && calls.submit.length === 1) return { error: { message: "temporary", status: 503 } };
        return { data: "2026-12-08T00:00:00.000Z", error: null };
      }
    }
  };
}
test("queues, encrypts, submits and deletes only after server confirmation", async () => {
  const store = setup();
  const result = await sendSupabaseOutboxMessage({
    contact, senderId: sender, type: "hello", body: { sid: "call-1" }, ...store.dependencies
  });
  assert.equal(result.sequence, "1");
  assert.equal(result.keySlot, "invitation_id");
  assert.equal(result.outgoingDiagnostics[0].reusedEnvelope, false);
  assert.deepEqual(store.calls.submit, ["cipher-1"]);
  assert.deepEqual(store.calls.deleted, [peer + ":1"]);
  assert.equal(store.records.length, 0);
});
test("retry reuses the persisted ciphertext and dedupe reservation", async () => {
  const store = setup({ failFirst: true });
  const args = { contact, senderId: sender, type: "rotation_response",
    body: { rotation_id: "33333333-3333-4333-8333-333333333333" }, ...store.dependencies };
  await assert.rejects(sendSupabaseOutboxMessage(args), error =>
    error.retryable === true && error.queuedSequence === "1");
  assert.equal(store.records.length, 1);
  const result = await sendSupabaseOutboxMessage(args);
  assert.equal(result.sequence, "1");
  assert.equal(store.calls.enqueue, 2);
  assert.equal(store.calls.encrypt, 1);
  assert.deepEqual(store.calls.submit, ["cipher-1", "cipher-1"]);
  assert.equal(store.records.length, 0);
});
test("rejects invalid sender or unlinked contact before reserving sequence", async () => {
  const store = setup();
  await assert.rejects(sendSupabaseOutboxMessage({
    contact, senderId: "bad", type: "hello", body: { sid: "call" }, ...store.dependencies
  }), TypeError);
  await assert.rejects(sendSupabaseOutboxMessage({
    contact: { ...contact, supabase_contact_accepted_at: null },
    senderId: sender, type: "hello", body: { sid: "call" }, ...store.dependencies
  }), TypeError);
  assert.equal(store.calls.enqueue, 0);
});
test("concurrent sends to one peer are serialized and reserve distinct sequences", async () => {
  const store = setup();
  const [a,b] = await Promise.all([
    sendSupabaseOutboxMessage({ contact, senderId: sender, type: "hello", body: { sid: "one" }, ...store.dependencies }),
    sendSupabaseOutboxMessage({ contact, senderId: sender, type: "hello", body: { sid: "two" }, ...store.dependencies })
  ]);
  assert.deepEqual([a.sequence,b.sequence], ["1","2"]);
  assert.deepEqual(store.calls.submit, ["cipher-1","cipher-2"]);
});


test("flushes an existing pending outbox without creating another sequence", async () => {
  const store = setup();
  await store.dependencies.enqueueMessage(peer, "hello", { sid: "queued-before-online" }, "hello:queued-before-online");
  const result = await flushSupabaseOutboxQueue({
    contact, senderId: sender,
    listMessages: store.dependencies.listMessages,
    saveEnvelope: store.dependencies.saveEnvelope,
    deleteMessage: store.dependencies.deleteMessage,
    encryptMessage: store.dependencies.encryptMessage,
    fingerprintSecret: store.dependencies.fingerprintSecret,
    submitMessage: store.dependencies.submitMessage
  });
  assert.equal(result.sent, 1);
  assert.equal(result.remaining, 0);
  assert.deepEqual(store.calls.submit, ["cipher-1"]);
  assert.equal(store.calls.enqueue, 1);
  assert.equal(store.records.length, 0);
});
