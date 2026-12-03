import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createSerialTaskQueue } from "../js/supabase-inbox-queue.mjs";
import {
  createHistoricalSecretRecovery,
  createPendingKeyPromotion
} from "../js/supabase-key-rotation.mjs";
import {
  encryptSupabaseMessage,
  decryptSupabaseMessage,
  fingerprintSupabaseSharedSecret
} from "../js/supabase-protocol.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const FIREFOX = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const CHROME = "31ebe68c-faa7-4c2e-8363-5003c1556b97";
const ROTATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RECOVERY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OLD_AT = Date.parse("2026-11-28T10:28:00.936Z");
const NEW_AT = Date.parse("2026-12-03T16:19:54.470Z");

async function fp(secret) {
  return fingerprintSupabaseSharedSecret({ sharedSecret: secret, senderId: CHROME, recipientId: FIREFOX });
}
async function keyFingerprints(contact) {
  const values = [contact.pending_secret, contact.invitation_id, contact.previous_secret, ...(contact.historical_secrets || []).map(item => item.secret)]
    .filter((value, index, all) => typeof value === "string" && value && all.indexOf(value) === index);
  const result = [];
  for (const secret of values) result.push(await fingerprintSupabaseSharedSecret({ sharedSecret: secret, senderId: CHROME, recipientId: FIREFOX }));
  return result.sort();
}
function candidates(contact) {
  return [
    ["pending_secret", contact.pending_secret],
    ["invitation_id", contact.invitation_id],
    ["previous_secret", contact.previous_secret],
    ...(contact.historical_secrets || []).map((item, i) => ["historical_secret_" + i, item.secret])
  ].filter(([, value]) => typeof value === "string" && value);
}
async function row({ secret, seq, recipientSeq, type, body }) {
  return {
    sender_id: FIREFOX,
    recipient_id: CHROME,
    recipient_seq: String(recipientSeq),
    created_at: new Date(NEW_AT).toISOString(),
    payload: await encryptSupabaseMessage({
      sharedSecret: secret,
      senderId: FIREFOX,
      recipientId: CHROME,
      message: { type, seq: String(seq), body }
    })
  };
}
async function decrypt(record, contact) {
  for (const [slot, secret] of candidates(contact)) {
    try {
      return {
        slot,
        message: await decryptSupabaseMessage({
          sharedSecret: secret,
          senderId: record.sender_id,
          recipientId: record.recipient_id,
          envelope: record.payload
        })
      };
    } catch (error) {
      if (error?.name !== "OperationError") throw error;
    }
  }
  return null;
}
function initialState({ pending = false, incoming = "57" } = {}) {
  return {
    contact: {
      invitation_id: A,
      shared_secret_created_at: OLD_AT,
      ...(pending ? { pending_secret: C, pending_rotation_id: ROTATION_ID, rotation_response_id: ROTATION_ID } : {}),
      historical_secrets: [{ secret: B, fingerprint: "0123456789abcdef", recovery_id: RECOVERY_ID, received_at: OLD_AT }]
    },
    senderIncoming: BigInt(incoming),
    recipientCursor: 0n,
    skipped: new Set(),
    quarantine: new Map()
  };
}
async function putQuarantine(state, record, reason) {
  const previous = state.quarantine.get(record.recipient_seq);
  state.quarantine.set(record.recipient_seq, {
    record,
    reason,
    attempts: (previous?.attempts || 0) + 1,
    keyFingerprints: await keyFingerprints(state.contact)
  });
}
function advanceSender(state, seq) {
  if (seq <= state.senderIncoming) return "duplicate";
  if (seq !== state.senderIncoming + 1n) return "gap";
  state.senderIncoming = seq;
  while (state.skipped.has(state.senderIncoming + 1n)) {
    state.senderIncoming++;
    state.skipped.delete(state.senderIncoming);
  }
  return "advanced";
}
async function acceptRecovery(state, message) {
  const payload = message.body;
  const expected = await fp(payload.shared_secret);
  if (payload.fingerprint !== expected) return false;
  const contact = state.contact;
  if (payload.shared_secret === contact.invitation_id ||
      payload.shared_secret === contact.previous_secret ||
      payload.shared_secret === contact.pending_secret ||
      contact.historical_secrets.some(item => item.secret === payload.shared_secret)) return true;
  const patch = createHistoricalSecretRecovery(contact, {
    secret: payload.shared_secret,
    fingerprint: expected,
    recoveryId: payload.recovery_id,
    now: payload.created_at
  });
  if (!patch) return false;
  Object.assign(contact, patch);
  return true;
}

// Deterministic model of processSupabaseInboxRecord's relevant durable rules:
// recipient_seq cursor, AES key candidates, sender sequence, key_recovery's
// bounded out-of-order skip, quarantine, and pending-key promotion. The browser
// IndexedDB transactions and Supabase RPC itself are not executed in this model.
async function process(state, record, { replay = false } = {}) {
  const rseq = BigInt(record.recipient_seq);
  if (!replay && rseq <= state.recipientCursor) return true;
  if (!replay && rseq !== state.recipientCursor + 1n) return false;

  const opened = await decrypt(record, state.contact);
  if (!opened) {
    await putQuarantine(state, record, "aes_gcm_decrypt_failed");
    if (rseq > state.recipientCursor) state.recipientCursor = rseq;
    return "QUARANTINED";
  }

  const { slot, message } = opened;
  const seq = BigInt(message.seq);
  if (message.type === "key_recovery") {
    if (!await acceptRecovery(state, message)) {
      await putQuarantine(state, record, "invalid_key_recovery");
      if (rseq > state.recipientCursor) state.recipientCursor = rseq;
      return "QUARANTINED";
    }
    if (seq > state.senderIncoming) {
      if (seq === state.senderIncoming + 1n) advanceSender(state, seq);
      else if (seq - state.senderIncoming <= 64n && (state.skipped.has(seq) || state.skipped.size < 8)) state.skipped.add(seq);
      else {
        await putQuarantine(state, record, "key_recovery_sequence_rejected");
        if (rseq > state.recipientCursor) state.recipientCursor = rseq;
        return "QUARANTINED";
      }
    }
    if (rseq > state.recipientCursor) state.recipientCursor = rseq;
    return true;
  }

  if (seq <= state.senderIncoming) {
    if (rseq > state.recipientCursor) state.recipientCursor = rseq;
    return true;
  }
  if (seq > state.senderIncoming + 1n) {
    await putQuarantine(state, record, "sender_sequence_gap");
    if (rseq > state.recipientCursor) state.recipientCursor = rseq;
    return "QUARANTINED";
  }

  if (message.type === "data" && message.body.rotation_request) {
    if (!state.contact.pending_secret) {
      state.contact.pending_secret = C;
      state.contact.pending_rotation_id = ROTATION_ID;
      state.contact.rotation_response_id = ROTATION_ID;
    }
  }
  if (slot === "pending_secret") {
    const patch = createPendingKeyPromotion(state.contact, NEW_AT);
    if (patch) Object.assign(state.contact, patch);
  }
  advanceSender(state, seq);
  if (rseq > state.recipientCursor) state.recipientCursor = rseq;
  return true;
}

async function retryQuarantine(state) {
  let progressed;
  let passes = 0;
  do {
    progressed = false;
    passes++;
    const items = [...state.quarantine.values()].sort((a, b) =>
      BigInt(a.record.recipient_seq) < BigInt(b.record.recipient_seq) ? -1 : 1
    );
    for (const item of items) {
      const currentFingerprints = await keyFingerprints(state.contact);
      const keySetChanged = JSON.stringify(item.keyFingerprints || []) !== JSON.stringify(currentFingerprints);
      const eligible = item.reason === "sender_sequence_gap" || item.attempts <= 1 || keySetChanged;
      if (!eligible) continue;
      const result = await process(state, item.record, { replay: true });
      if (result === true) {
        state.quarantine.delete(item.record.recipient_seq);
        progressed = true;
      }
    }
  } while (progressed && passes <= 10);
}

function snapshot(state) {
  const c = state.contact;
  return {
    current: c.invitation_id,
    previous: c.previous_secret || null,
    historical: c.historical_secrets.map(item => item.secret).sort(),
    pending: c.pending_secret || null,
    senderIncoming: state.senderIncoming.toString(),
    recipientCursor: state.recipientCursor.toString(),
    quarantine: [...state.quarantine.keys()].sort((a, b) => Number(a) - Number(b))
  };
}
function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) => permutations(items.filter((_, j) => i !== j)).map(rest => [item, ...rest]));
}

async function makeRows() {
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["encrypt", "decrypt"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64url");
  return [
    await row({
      secret: B, seq: 58, recipientSeq: 1, type: "data",
      body: { sid: ROTATION_ID, signal: { type: "signal", payload: { type: "offer" } }, rotation_request: { rotation_id: ROTATION_ID, public_key: publicKey } }
    }),
    await row({
      secret: C, seq: 59, recipientSeq: 2, type: "key_recovery",
      body: { recovery_id: RECOVERY_ID, shared_secret: B, fingerprint: await fp(B), created_at: NEW_AT }
    }),
    await row({
      secret: C, seq: 60, recipientSeq: 3, type: "data",
      body: { sid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", signal: { type: "signal", payload: { type: "candidate" } } }
    })
  ];
}

test("all Realtime notification orders, duplicates, missed notifications and restart recover to the same durable inbox result", async () => {
  const rows = await makeRows();
  const expected = {
    current: C, previous: A, historical: [B], pending: null,
    senderIncoming: "60", recipientCursor: "3", quarantine: []
  };
  for (const order of permutations(rows)) {
    let state = initialState();
    // Simulate Realtime callbacks arriving in any order. A callback ahead of
    // the durable cursor schedules recovery; it is not processed out of order.
    for (const record of order) {
      if (BigInt(record.recipient_seq) === state.recipientCursor + 1n) {
        await process(state, record);
      }
    }
    // Simulate a browser restart: serialize/restore the durable IndexedDB-like
    // state; only the in-memory callback queue is discarded.
    state = structuredClone(state);
    await retryQuarantine(state);
    for (const record of rows.filter(item => BigInt(item.recipient_seq) > state.recipientCursor)) {
      await process(state, record);
    }
    // Duplicate broadcasts and a second startup recovery must be idempotent.
    for (const record of [...rows].reverse()) await process(state, record);
    await retryQuarantine(state);
    assert.deepEqual(snapshot(state), expected);
  }

  // All notifications missed: startup durable-inbox recovery still processes
  // the database rows in recipient_seq order.
  const missed = initialState();
  for (const record of rows) await process(missed, record);
  await retryQuarantine(missed);
  assert.deepEqual(snapshot(missed), expected);
});

test("quarantined C-envelopes recover after the delayed rotation request changes the key inventory", async () => {
  const [request, recovery, data] = await makeRows();
  const state = initialState();

  // Adversarial server insertion order: sender seq 59 arrives before seq 58.
  // The first C-encrypted control record cannot decrypt yet and is quarantined.
  await process(state, { ...recovery, recipient_seq: "1" });
  assert.equal(state.quarantine.get("1")?.reason, "aes_gcm_decrypt_failed");

  // The delayed seq 58 request decrypts with historical B and persists pending C.
  await process(state, { ...request, recipient_seq: "2" });
  assert.equal(state.contact.pending_secret, C);

  // Seq 60 decrypts with pending C but is quarantined because sender seq 59
  // has not yet been accepted.
  await process(state, { ...data, recipient_seq: "3" });
  assert.equal(state.quarantine.get("3")?.reason, "sender_sequence_gap");

  // Startup quarantine replay sees the changed key fingerprint, restores seq
  // 59 first, then retries seq 60 in order and promotes C.
  await retryQuarantine(state);
  assert.equal(state.contact.invitation_id, C);
  assert.equal(state.contact.previous_secret, A);
  assert.equal(state.senderIncoming, 60n);
  assert.equal(state.quarantine.size, 0);
});

test("a lost rotation request prevents C-encrypted recovery and data from promoting C", async () => {
  const [, recovery, data] = await makeRows();
  const state = initialState();
  // The missing first row was never inserted, so later durable recipient_seq
  // values are contiguous even though sender seq 58 is absent.
  await process(state, { ...recovery, recipient_seq: "1" });
  await process(state, { ...data, recipient_seq: "2" });
  await retryQuarantine(state);
  assert.equal(state.contact.invitation_id, A);
  assert.equal(state.contact.pending_secret, undefined);
  assert.equal(state.quarantine.size, 2);
  assert.equal(state.senderIncoming, 57n);
});

test("a lost key_recovery sequence blocks the later normal data envelope in sender order", async () => {
  const [request, , data] = await makeRows();
  const state = initialState();
  await process(state, request);
  // The lost recovery row was never inserted; the data row gets next inbox seq.
  await process(state, { ...data, recipient_seq: "2" });
  await retryQuarantine(state);
  assert.equal(state.contact.invitation_id, A);
  assert.equal(state.contact.pending_secret, C);
  assert.equal(state.senderIncoming, 58n);
  assert.equal(state.quarantine.get("2")?.reason, "sender_sequence_gap");
});

test("a lost pending-key data envelope leaves Chrome pending even after historical recovery succeeds", async () => {
  const [request, recovery] = await makeRows();
  const state = initialState();
  await process(state, request);
  await process(state, recovery);
  await retryQuarantine(state);
  assert.equal(state.contact.invitation_id, A);
  assert.equal(state.contact.pending_secret, C);
  assert.equal(state.contact.historical_secrets.some(item => item.secret === B), true);
  assert.equal(state.senderIncoming, 59n);
});

test("key_recovery can mark sender seq 59 out of order; arrival of seq 58 then consumes the skip and allows seq 60", async () => {
  const [request, recovery, data] = await makeRows();
  const state = initialState({ pending: true });
  // recipient_seq order deliberately differs from sender seq: a key_recovery
  // control row is seen first while a previously persisted pending key exists.
  const earlyRecovery = { ...recovery, recipient_seq: "1" };
  const delayedRequest = { ...request, recipient_seq: "2" };
  const laterData = { ...data, recipient_seq: "3" };
  await process(state, earlyRecovery);
  assert.equal(state.senderIncoming, 57n);
  assert.equal(state.skipped.has(59n), true);
  await process(state, delayedRequest);
  assert.equal(state.senderIncoming, 59n);
  await process(state, laterData);
  assert.equal(state.contact.invitation_id, C);
  assert.equal(state.senderIncoming, 60n);
  assert.equal(state.quarantine.size, 0);
});

test("a duplicate key_recovery is idempotent and does not add another historical key", async () => {
  const [, recovery] = await makeRows();
  const state = initialState({ pending: true });
  await process(state, recovery);
  await process(state, { ...recovery, recipient_seq: "2" });
  assert.equal(state.contact.historical_secrets.filter(item => item.secret === B).length, 1);
  assert.equal(state.senderIncoming, 57n);
});

test("Realtime processing and quarantine replay share one FIFO and cannot mutate inbox state concurrently", async () => {
  const enqueue = createSerialTaskQueue();
  const events = [];
  let active = 0;
  let maxActive = 0;
  let releaseRealtime;
  const realtimeGate = new Promise(resolve => { releaseRealtime = resolve; });

  const realtime = enqueue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push("realtime:start");
    await realtimeGate;
    events.push("realtime:finish");
    active--;
    return true;
  });
  const replay = enqueue(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    events.push("quarantine-replay:start");
    events.push("quarantine-replay:finish");
    active--;
    return true;
  });

  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(events, ["realtime:start"]);
  assert.equal(maxActive, 1);

  releaseRealtime();
  assert.equal(await realtime, true);
  assert.equal(await replay, true);
  assert.deepEqual(events, [
    "realtime:start",
    "realtime:finish",
    "quarantine-replay:start",
    "quarantine-replay:finish"
  ]);
  assert.equal(maxActive, 1);
});

test("a failed inbox task does not poison the shared queue", async () => {
  const enqueue = createSerialTaskQueue();
  await assert.rejects(enqueue(async () => { throw new Error("transient"); }), /transient/);
  const result = await enqueue(async () => "processed-after-failure");
  assert.equal(result, "processed-after-failure");
});
