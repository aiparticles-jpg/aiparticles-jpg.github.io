import test from "node:test";
import assert from "node:assert/strict";
import { sendSupabaseOutboxMessage, flushSupabaseOutboxQueue, sendSupabaseHistoricalKeyRecovery, prepareSupabaseOutboundMessage } from "../js/supabase-outbox-domain.mjs";

const sender = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const now = 1_800_000_000_000;
const secret = "A".repeat(43);
const grantId = "C".repeat(43);
const contact = {
  user_id: peer, invitation_id: secret, name: "peer",
  supabase_contact_accepted_at: "2026-01-01T00:00:00Z"
};
function setupContact(extra = {}) {
  let current = { ...contact, grant_id: "C".repeat(43), ...extra };
  return {
    getContact: async id => id === peer ? current : null,
    updateContact: async (id, patch) => {
      if (id !== peer) return null;
      current = { ...current, ...patch };
      return current;
    },
    get current() { return current; }
  };
}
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


test("historical key recovery is sent once and its marker is persisted", async () => {
  const store = setupContact({ previous_secret: "P".repeat(43), rotation_id: "33333333-3333-4333-8333-333333333333",
    rotation_public_key: "public-key" });
  const sent = [];
  const sendMessage = async message => { sent.push(message); return { sequence: "17" }; };
  const args = {
    peerId: peer, localUserId: sender,
    getContact: store.getContact,
    updateContact: store.updateContact,
    fingerprintSecret: async () => "fedcba9876543210",
    sendMessage,
    cryptoImpl: { randomUUID: () => "44444444-4444-4444-8444-444444444444" },
    now: 1_800_000_000_000
  };
  const first = await sendSupabaseHistoricalKeyRecovery(args);
  const second = await sendSupabaseHistoricalKeyRecovery(args);
  assert.equal(first.sent, true);
  assert.equal(second.sent, false);
  assert.equal(second.reason, "ALREADY_SENT");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "key_recovery");
  assert.equal(sent[0].body.shared_secret, "P".repeat(43));
  assert.equal(sent[0].body.grant_id, grantId);
  assert.equal(sent[0].body.rotation_request.rotation_id, "33333333-3333-4333-8333-333333333333");
  assert.equal(store.current.previous_secret_recovery_sent_fingerprint, "fedcba9876543210");
});

test("concurrent historical key recovery requests produce only one send", async () => {
  const store = setupContact({ previous_secret: "P".repeat(43) });
  let sends = 0;
  const args = {
    peerId: peer, localUserId: sender,
    getContact: store.getContact,
    updateContact: store.updateContact,
    fingerprintSecret: async () => "fedcba9876543210",
    sendMessage: async () => { sends++; await new Promise(resolve => setTimeout(resolve, 5)); return { sequence: "18" }; },
    cryptoImpl: { randomUUID: () => "55555555-5555-4555-8555-555555555555" },
    now
  };
  const results = await Promise.all([
    sendSupabaseHistoricalKeyRecovery(args),
    sendSupabaseHistoricalKeyRecovery(args)
  ]);
  assert.equal(results.filter(item => item.sent).length, 1);
  assert.equal(sends, 1);
});

test("failed historical key recovery does not persist the sent marker", async () => {
  const store = setupContact({ previous_secret: "P".repeat(43) });
  await assert.rejects(sendSupabaseHistoricalKeyRecovery({
    peerId: peer, localUserId: sender,
    getContact: store.getContact,
    updateContact: store.updateContact,
    fingerprintSecret: async () => "fedcba9876543210",
    sendMessage: async () => { throw new Error("offline"); },
    cryptoImpl: { randomUUID: () => "66666666-6666-4666-8666-666666666666" },
    now
  }), /offline/);
  assert.equal(store.current.previous_secret_recovery_sent_fingerprint, undefined);
});


test("outbound preparation normalizes grants and strips invitation identifiers", async () => {
  const prepared = await prepareSupabaseOutboundMessage({
    contact, type: "hello",
    body: { from: sender, to: peer, invitation_id: grantId, sid: "outbound-1" }, now
  });
  assert.equal(prepared.from, undefined);
  assert.equal(prepared.to, undefined);
  assert.equal(prepared.invitation_id, undefined);
  assert.equal(prepared.grant_id, grantId);
  assert.equal(prepared.sid, "outbound-1");
});

test("outbound preparation initiates overdue rotation and attaches its public request", async () => {
  let initiated = 0;
  const prepared = await prepareSupabaseOutboundMessage({
    contact: { ...contact, shared_secret_created_at: now - 24 * 60 * 60 * 1000 },
    type: "data", body: { signal: { type: "offer" } }, now,
    initiateKeyRotation: async () => {
      initiated++;
      return { ok: true, rotation: {
        rotation_id: "77777777-7777-4777-8777-777777777777", public_key: "public-key"
      } };
    }
  });
  assert.equal(initiated, 1);
  assert.deepEqual(prepared.rotation_request, {
    rotation_id: "77777777-7777-4777-8777-777777777777", public_key: "public-key"
  });
});

test("outbound preparation skips rotation for responses and contacts with pending or previous keys", async () => {
  let initiated = 0;
  const initiateKeyRotation = async () => { initiated++; return { ok: true, rotation: null }; };
  const old = { ...contact, shared_secret_created_at: now - 3 * 24 * 60 * 60 * 1000 };
  for (const [type, value] of [
    ["rotation_response", old],
    ["text", { ...old, pending_secret: "P".repeat(43) }],
    ["text", { ...old, previous_secret: "P".repeat(43) }]
  ]) {
    const result = await prepareSupabaseOutboundMessage({
      contact: value, type, body: {}, now, initiateKeyRotation
    });
    assert.equal(result.rotation_request, undefined);
  }
  assert.equal(initiated, 0);
});

test("outbound preparation preserves an existing request and surfaces initiation failures", async () => {
  let initiated = 0;
  const prepared = await prepareSupabaseOutboundMessage({
    contact: { ...contact, shared_secret_created_at: now - 3 * 24 * 60 * 60 * 1000 },
    type: "text", body: { rotation_request: { rotation_id: "existing", public_key: "existing-key" } },
    now, initiateKeyRotation: async () => { initiated++; return { ok: true, rotation: null }; }
  });
  assert.equal(initiated, 1);
  assert.equal(prepared.rotation_request.rotation_id, "existing");
  await assert.rejects(prepareSupabaseOutboundMessage({
    contact: { ...contact, shared_secret_created_at: now - 3 * 24 * 60 * 60 * 1000 },
    type: "text", body: {}, now,
    initiateKeyRotation: async () => ({ ok: false, code: "CONTACT_UPDATE_FAILED" })
  }), /CONTACT_UPDATE_FAILED/);
});


test("rotation response outbound preparation removes routing fields from the encrypted body", async () => {
  const prepared = await prepareSupabaseOutboundMessage({
    contact, type: "rotation_response",
    body: { from: sender, to: peer, rotation_id: "33333333-3333-4333-8333-333333333333",
      encrypted_key: "encrypted-key" }, now
  });
  assert.equal(prepared.from, undefined);
  assert.equal(prepared.to, undefined);
  assert.equal(prepared.rotation_id, "33333333-3333-4333-8333-333333333333");
  assert.equal(prepared.encrypted_key, "encrypted-key");
  assert.equal(prepared.grant_id, grantId);
});
