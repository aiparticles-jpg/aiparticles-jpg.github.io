import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPairwiseSharedWorkerInboxProcessor } from "../js/pairwise-sharedworker-inbox-v2.mjs";
import { reducePairwiseCallSignal } from "../js/pairwise-call-domain-v2.mjs";

const a = "a".repeat(16), b = "b".repeat(16);
const contacts = [{ contact_surrogate: a }, { contact_surrogate: b }];
const stamp = "2026-12-21T10:00:00.000Z";

function fixture(rows, options = {}) {
  let inboxCursor = options.cursor ?? "-1";
  const transport = new Map();
  const inner = new Map();
  const pending = new Map();
  const events = [], deliveries = [], receipts = [], pushPermissions = [], diagnostics = [];
  let fetchCount = 0;
  let failOnce = options.failOnce || false;
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async (_contacts, after) => {
      fetchCount++;
      return options.fetchInbox
        ? options.fetchInbox(_contacts, after, rows)
        : rows.filter(row => options.includeCursorSentinel || BigInt(row.inbox_seq) > BigInt(after));
    },
    listContacts: async () => options.contacts || contacts,
    isContactBlocked: options.isContactBlocked || (() => false),
    isContactDeleted: options.isContactDeleted || (() => false),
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
      if (current == null && value > 16777215n) return "invalid_initial";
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
    persistConversationEvent: async event => {
      if (options.failPersist) throw new Error("conversation store unavailable");
      events.push(event);
    },
    sendDeliveryReceipt: async (contact, messageId) => {
      if (options.failReceipt) throw new Error("receipt submit unavailable");
      receipts.push({ contact: contact.contact_surrogate, messageId });
    },
    updateDelivery: async (...args) => { deliveries.push(args); },
    handlePushPermission: async ({ contact, row }) => {
      pushPermissions.push({ contact: contact.contact_surrogate, permission: row.push_permission_ciphertext });
      if (failOnce) { failOnce = false; throw new Error("permission store unavailable"); }
    },
    handleCallMessage: async () => {},
    onDiagnostic: event => diagnostics.push(event),
    ...(options.handleCallMessage ? { handleCallMessage: options.handleCallMessage } : {}),
    ...(options.decryptMessage ? { decryptMessage: options.decryptMessage } : {}),
    ...(options.resolveUnknownContact ? { resolveUnknownContact: options.resolveUnknownContact } : {}),
    ...(options.handleContactLinked ? { handleContactLinked: options.handleContactLinked } : {}),
    ...(options.onContactLinked ? { onContactLinked: options.onContactLinked } : {})
  });
  return {
    processor, events, deliveries, receipts, pushPermissions, diagnostics, pending, transport, inner,
    get cursor(){return inboxCursor;},
    get fetchCount(){return fetchCount;}
  };
}
function row(inbox_seq, sender_surrogate, sender_seq, innerSeq, body = {}) {
  return { message_id: "m"+inbox_seq, inbox_seq: String(inbox_seq), sender_surrogate,
    sender_seq: String(sender_seq), message: { type: "text", seq: String(innerSeq),
      body: { message_id: "m"+inbox_seq, text: "hello "+inbox_seq, ...body } }, created_at: stamp };
}

test("Realtime INSERT payload is processed directly without an Inbox fetch", async () => {
  const f = fixture([row(0, a, 0, 1)]);
  const result = await f.processor.processRealtimeRows([row(0, a, 0, 1)]);
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 1);
  assert.equal(result.cursor, "0");
  assert.equal(f.fetchCount, 0);
  assert.equal(f.events.length, 1);
  assert.equal(f.pending.size, 0);
});

test("Realtime INSERT saves a permission only after the encrypted permissions item is decrypted", async () => {
  const permission = "v2.push_permission." + "A".repeat(44) + "." + "B".repeat(86);
  const incoming = { ...row(0, a, 0, 1), message: undefined, payload: { v: 3, items: [
    { type: "permissions", v: 1, data: "A".repeat(80) },
    { type: "text", v: 1, data: "B".repeat(80) }
  ] } };
  const f = fixture([incoming], {
    decryptMessage: async () => {
      const message = { type: "text", seq: "1", body: { message_id: "m0", text: "hello 0" } };
      Object.defineProperty(message, "__pairwise_permissions", {
        value: [{ type: "push_permission", token: permission }]
      });
      return message;
    }
  });
  const result = await f.processor.processRealtimeRows([incoming]);
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 1);
  assert.deepEqual(f.pushPermissions, [{ contact: a, permission }]);
  assert.equal(f.fetchCount, 0);
  assert.equal(f.pending.size, 0);
});

test("a Realtime sender gap does not trigger an Inbox read", async () => {
  const f = fixture([]);
  const batch = [row(0, a, 20, 1), row(1, a, 22, 2)];
  const first = await f.processor.processRealtimeRows(batch);
  assert.equal(first.status, "pending_gap");
  assert.equal(first.cursor, "-1");
  assert.equal(f.fetchCount, 0);
  assert.equal(f.transport.get(a), "20");
  assert.equal(f.pending.has("1"), true);

  const repeated = await f.processor.processRealtimeRows([batch[1]]);
  assert.equal(repeated.status, "pending_gap");
  assert.equal(f.fetchCount, 0);

  const afterReconnect = await f.processor.processRealtimeRows([batch[1]]);
  assert.equal(afterReconnect.status, "pending_gap");
  assert.equal(f.fetchCount, 0);
});

test("a duplicate Realtime INSERT is idempotent and does not query Inbox", async () => {
  const f = fixture([]);
  const incoming = row(0, a, 0, 1);
  const first = await f.processor.processRealtimeRows([incoming]);
  const duplicate = await f.processor.processRealtimeRows([incoming]);
  assert.equal(first.processed, 1);
  assert.equal(duplicate.status, "ok");
  assert.equal(duplicate.processed, 0);
  assert.equal(f.events.length, 1);
  assert.equal(f.fetchCount, 0);
  assert.equal(f.cursor, "0");
});

test("local pending rows can resume after contact-delete abort without fetching Inbox", async () => {
  let blocked = true;
  const f = fixture([], { isContactBlocked: contact => blocked && contact === a });
  await f.processor.processRealtimeRows([row(0, a, 0, 1)]);
  assert.equal(f.pending.size, 1);
  blocked = false;
  const resumed = await f.processor.processPendingContacts();
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.processed, 1);
  assert.equal(f.fetchCount, 0);
  assert.equal(f.events.length, 1);
  assert.equal(f.pending.size, 0);
});

test("a coalesced Inbox event arriving during a short page forces another durable read", async () => {
  const rows = [row(0, a, 0, 1)];
  let releaseFirstFetch;
  let firstFetchStarted;
  const started = new Promise(resolve => { firstFetchStarted = resolve; });
  let fetchCount = 0;
  const f = fixture(rows, {
    fetchInbox: async (_contacts, after, allRows) => {
      const batch = allRows.filter(item => BigInt(item.inbox_seq) > BigInt(after));
      if (fetchCount++ === 0) {
        firstFetchStarted();
        await new Promise(resolve => { releaseFirstFetch = resolve; });
      }
      return batch;
    }
  });
  const firstDrain = f.processor.drain();
  await started;
  rows.push(row(1, b, 0, 1));
  const coalescedPromise = f.processor.drain();
  releaseFirstFetch();
  const [result, coalesced] = await Promise.all([firstDrain, coalescedPromise]);
  assert.equal(coalesced.status, "ok");
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 2);
  assert.equal(fetchCount, 2);
  assert.equal(f.cursor, "1");
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.inner.get(b), "1");
  assert.equal(f.pending.size, 0);
});

test("temporary deletion barrier persists encrypted Inbox rows without processing or receipts, then resumes on abort", async () => {
  let blocked = true;
  const f = fixture([row(0, a, 0, 1)], { isContactBlocked: contact => blocked && contact === a });
  const paused = await f.processor.drain();
  assert.equal(paused.status, "ok");
  assert.equal(paused.processed, 0);
  assert.equal(f.cursor, "0");
  assert.equal(f.pending.size, 1);
  assert.equal(f.events.length, 0);
  assert.equal(f.receipts.length, 0);

  blocked = false;
  const resumed = await f.processor.drain();
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.processed, 1);
  assert.equal(f.pending.size, 0);
  assert.equal(f.events.length, 1);
  assert.deepEqual(f.receipts, [{ contact: a, messageId: "m0" }]);
});

test("durable Inbox recovery skips deleted contacts without relinking or persisting their rows", async () => {
  let resolveCalls = 0;
  const f = fixture([row(0, a, 0, 1)], {
    isContactDeleted: contact => contact === a,
    resolveUnknownContact: async () => { resolveCalls++; return null; }
  });
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 0);
  assert.equal(f.cursor, "0");
  assert.equal(f.pending.size, 0);
  assert.equal(f.events.length, 0);
  assert.equal(f.receipts.length, 0);
  assert.equal(resolveCalls, 0);
});

test("first random Inbox and sender sequence may both be zero", async () => {
  const f = fixture([row(0, a, 0, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.get(a), "0");
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.events.length, 1);
});

test("Inbox record sequence cannot use the -1 cursor sentinel", async () => {
  const f = fixture([row(-1, a, 0, 1)], { includeCursorSentinel: true });
  await assert.rejects(f.processor.drain(), /Invalid pairwise sequence/);
  assert.equal(f.cursor, "-1");
  assert.equal(f.pending.size, 0);
});

test("malformed sender sequence leaves the server row in place and does not advance the Inbox cursor", async () => {
  const f = fixture([row(0, a, -1, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "pending_gap");
  assert.equal(f.cursor, "-1");
  assert.equal(f.transport.has(a), false);
  assert.equal(f.pending.size, 0);
});

test("global Inbox cursor skips holes left by permanent pair deletion", async () => {
  const f = fixture([row(16777216, b, 0, 1)], { cursor: "16777214" });
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(f.cursor, "16777216");
  assert.equal(f.transport.get(b), "0");
  assert.equal(f.inner.get(b), "1");
  assert.equal(f.events.length, 1);
});

test("first surviving Inbox row may be above uint24 after earlier pair rows were deleted", async () => {
  const f = fixture([row(16777216, b, 0, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(f.cursor, "16777216");
  assert.equal(f.transport.get(b), "0");
  assert.equal(f.inner.get(b), "1");
  assert.equal(f.events.length, 1);
});

test("invalid initial sender sequence remains pending and blocks later processing", async () => {
  const f = fixture([row(0, a, 16777216, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.status, "pending_gap");
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.has(a), false);
  assert.equal(f.pending.size, 1);
  assert.equal(f.pending.has("0"), true);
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
});

test("transport is durably accepted before inner processing and survives processing failure", async () => {
  const message = row(0, a, 7000000, 1);
  Object.defineProperty(message.message, "__pairwise_permissions", {
    value: [{ type: "push_permission", token: "v2.push_permission." + "A".repeat(44) + "." + "B".repeat(86) }]
  });
  const f = fixture([message], { failOnce: true });
  const first = await f.processor.drain();
  assert.equal(first.processed, 0);
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.get(a), "7000000");
  assert.equal(f.inner.has(a), false);
  assert.equal(f.pending.get("0").transport_accepted, true);
  assert.equal(f.pending.has("0"), true);
  const result = await f.processor.drain();
  assert.equal(result.processed, 1);
  assert.equal(f.transport.get(a), "7000000");
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.pending.size, 0);
});

test("Realtime malformed sender sequence does not persist the row or advance the cursor", async () => {
  const f = fixture([]);
  const result = await f.processor.processRealtimeRows([row(0, a, -1, 1)]);
  assert.equal(result.status, "pending_gap");
  assert.equal(f.cursor, "-1");
  assert.equal(f.pending.size, 0);
});

test("a failed message stops processing later messages for the same contact", async () => {
  const f = fixture([row(0, a, 0, 1), row(1, a, 1, 2)], { failPersist: true });
  const result = await f.processor.drain();
  assert.equal(result.processed, 0);
  assert.equal(f.inner.has(a), false);
  assert.equal(f.pending.size, 2);
  assert.equal(f.pending.has("0"), true);
  assert.equal(f.pending.has("1"), true);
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

test("decryption failure leaves raw encrypted row pending after transport acceptance", async () => {
  let failDecrypt = true;
  const rawRow = {
    message_id: "encrypted-1", inbox_seq: "0", sender_surrogate: a, sender_seq: "16700000",
    payload: { v: 3, items: [{ type: "text", v: 1, data: "A".repeat(80) }] }, created_at: stamp
  };
  const f = fixture([rawRow], {
    decryptMessage: async () => {
      if (failDecrypt) throw Object.assign(new Error("AES-GCM OperationError"), { code: "pairwise_inbox_decrypt_failed" });
      return { type: "text", seq: "1", body: { message_id: "decrypted-1", text: "restored" } };
    }
  });
  const first = await f.processor.drain();
  assert.equal(first.processed, 0);
  assert.equal(f.cursor, "0");
  assert.equal(f.transport.get(a), "16700000");
  assert.equal(f.inner.has(a), false);
  assert.equal(f.pending.get("0").transport_accepted, true);

  failDecrypt = false;
  const second = await f.processor.drain();
  assert.equal(second.processed, 1);
  assert.equal(f.inner.get(a), "1");
  assert.equal(f.pending.size, 0);
});

test("call handler failure leaves the accepted transport row durable for retry", async () => {
  const callRow = { message_id: "call", inbox_seq: "0", sender_surrogate: a, sender_seq: "100",
    message: { type: "call_offer", seq: "1", body: { call_id: "call-1" } }, created_at: stamp };
  let pending = false, cursor = "-1", accepted = false;
  const deps = {
    fetchInbox: async (_contacts, after) => [callRow].filter(r => BigInt(r.inbox_seq) > BigInt(after)),
    listContacts: async () => [contacts[0]],
    readCursor: async () => cursor,
    writeCursor: async value => { cursor = value; },
    persistPending: async () => { pending = true; },
    acceptTransportRow: async () => { accepted = true; return "accepted"; },
    listPending: async () => pending ? [{ ...callRow, transport_accepted: accepted }] : [],
    deletePending: async () => { pending = false; },
    advanceIncomingSequence: async () => true,
    persistConversationEvent: async () => {},
    sendDeliveryReceipt: async () => {},
    updateDelivery: async () => {},
    handleCallMessage: async () => { throw new Error("call state write failed"); }
  };
  const processor = createPairwiseSharedWorkerInboxProcessor(deps);
  const result = await processor.drain();
  assert.equal(result.processed, 0);
  assert.equal(cursor, "0");
  assert.equal(accepted, true);
  assert.equal(pending, true);
});
test("unknown sender rows are retained until the encrypted contact-linked message bootstraps the contact", async () => {
  const sender = "c".repeat(16);
  const rawRows = [
    { message_id: "older-1", inbox_seq: "0", sender_surrogate: sender, sender_seq: "9000000",
      payload: { v: 3, items: [{ type: "text", v: 1, data: "A".repeat(80) }] }, created_at: stamp },
    { message_id: "link-1", inbox_seq: "1", sender_surrogate: sender, sender_seq: "9000001",
      payload: { v: 3, items: [{ type: "PAIRWISE_CONTACT_LINKED", v: 1, data: "B".repeat(80) }] }, created_at: stamp }
  ];
  const saved = { contact_surrogate: sender, current_outgoing_secret: "A".repeat(43), local_is_canonical_a: false };
  let linked = null, resolved = 0;
  const f = fixture(rawRows, {
    contacts: [],
    resolveUnknownContact: async row => {
      resolved++;
      if (row.inbox_seq === "0") return null;
      return saved;
    },
    decryptMessage: async (_contact, row) => row.inbox_seq === "0"
      ? { type: "text", seq: "1", body: { message_id: "older-1", text: "earlier message" } }
      : { type: "PAIRWISE_CONTACT_LINKED", seq: "2", body: { invitation_id: "b".repeat(43) } },
    handleContactLinked: async ({ contact, message }) => {
      assert.equal(contact.contact_surrogate, sender);
      assert.deepEqual(message.body, { invitation_id: "b".repeat(43) });
      linked = contact.contact_surrogate;
      return true;
    },
    onContactLinked: ({ contact, invitationId }) => { linked = contact.contact_surrogate; assert.equal(invitationId, "b".repeat(43)); }
  });
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 2);
  assert.equal(resolved, 2);
  assert.equal(linked, sender);
  assert.equal(f.cursor, "1");
  assert.equal(f.transport.get(sender), "9000001");
  assert.equal(f.inner.get(sender), "2");
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].text, "earlier message");
  assert.equal(f.pending.size, 0);
});

test("contact-linked messages accept the responder public display name", async () => {
  const sender = "d".repeat(16);
  const invitationId = "i".repeat(43);
  const responseDisplayName = "Имя B для A";
  let handled = null;
  let linked = null;
  const incoming = {
    message_id: "named-link",
    inbox_seq: "0",
    sender_surrogate: sender,
    sender_seq: "10",
    message: {
      type: "PAIRWISE_CONTACT_LINKED",
      seq: "1",
      body: { invitation_id: invitationId, display_name: responseDisplayName }
    },
    created_at: stamp
  };
  const f = fixture([incoming], {
    contacts: [{ contact_surrogate: sender }],
    handleContactLinked: async ({ contact, message }) => {
      handled = { contact: contact.contact_surrogate, body: message.body };
      return true;
    },
    onContactLinked: ({ contact, invitationId: linkedInvitationId }) => {
      linked = { contact: contact.contact_surrogate, invitationId: linkedInvitationId };
    }
  });
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 1);
  assert.deepEqual(handled, {
    contact: sender,
    body: { invitation_id: invitationId, display_name: responseDisplayName }
  });
  assert.deepEqual(linked, { contact: sender, invitationId });
  assert.equal(f.pending.size, 0);
});

test("contact-linked messages reject malformed responder display names", async () => {
  const incoming = {
    message_id: "bad-named-link",
    inbox_seq: "0",
    sender_surrogate: a,
    sender_seq: "10",
    message: {
      type: "PAIRWISE_CONTACT_LINKED",
      seq: "1",
      body: { invitation_id: "b".repeat(43), display_name: " Имя" }
    },
    created_at: stamp
  };
  const f = fixture([incoming], { handleContactLinked: async () => true });
  await f.processor.drain();
  assert.equal(f.pending.size, 1);
});

test("contact-linked messages with extra body fields remain pending", async () => {
  const f = fixture([{
    message_id: "bad-link", inbox_seq: "0", sender_surrogate: a, sender_seq: "10",
    message: { type: "PAIRWISE_CONTACT_LINKED", seq: "1",
      body: { invitation_id: "b".repeat(43), extra: "not-allowed" } }, created_at: stamp
  }], { handleContactLinked: async () => true });
  await f.processor.drain();
  assert.equal(f.pending.size, 1);
});

test("runtime uses SUBSCRIBED as the only Inbox recovery trigger", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const processor = readFileSync(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
  assert.match(runtime, /const DB_VERSION = 1/);
  assert.match(runtime, /persistPending: row => deletedPairwiseSurrogates\.has/);
  assert.match(runtime, /decryptMessage: decryptPairwiseInboxRowV2/);
  assert.match(runtime, /acceptTransportRow: acceptPairwiseInboxTransportRow/);
  assert.match(runtime, /handlePairwiseRealtimeInsert/);
  assert.match(runtime, /processRealtimeRows\(\[row\]\)/);
  assert.match(runtime, /if \(status === "SUBSCRIBED"\)[\s\S]*?recoverPairwiseInbox\("SUBSCRIBED"\)/);
  assert.doesNotMatch(runtime, /replay|onHeartbeat|visibilitychange|pageshow|setInterval|scheduleRecoveryRetry|runPairwiseSenderHeadDiagnostics/i);
  assert.equal((runtime.match(/pairwiseInboxProcessor\.drain\(\)/g) || []).length, 1);
  assert.match(processor, /let runningPromise = null/);
  assert.doesNotMatch(processor, /needsRecovery|resetGapRecoveryAttempts|commitInboxCursor/);
  assert.doesNotMatch(runtime, /event: "PAIRWISE_CONTACT_LINKED"/);
  assert.match(runtime, /resolveUnlinkedPairwiseContact/);
});

test("a persisted incoming text sends one delivery receipt with the original message id", async () => {
  const f = fixture([row(0, a, 0, 1)]);
  const result = await f.processor.drain();
  assert.equal(result.processed, 1);
  assert.deepEqual(f.receipts, [{ contact: a, messageId: "m0" }]);
  assert.equal(f.events.length, 1);
  assert.equal(f.pending.size, 0);
});

test("delivery receipt is not sent when conversation persistence fails", async () => {
  const f = fixture([row(0, a, 0, 1)], { failPersist: true });
  const result = await f.processor.drain();
  assert.equal(result.processed, 0);
  assert.equal(f.receipts.length, 0);
  assert.equal(f.pending.size, 1);
  assert.equal(f.inner.has(a), false);
});

test("a delivered receipt updates outgoing delivery without sending another receipt", async () => {
  const delivered = { message_id: "receipt-row", inbox_seq: "0", sender_surrogate: a,
    sender_seq: "0", message: { type: "delivered", seq: "1", body: { message_id: "outgoing-id" } },
    created_at: stamp };
  const f = fixture([delivered]);
  const result = await f.processor.drain();
  assert.equal(result.processed, 1);
  assert.deepEqual(f.deliveries, [[a, "outgoing-id", "delivered", stamp]]);
  assert.equal(f.receipts.length, 0);
  assert.equal(f.pending.size, 0);
});

test("receipt submission failure retains the incoming row and retries receipt processing", async () => {
  let fail = true;
  let pending = true;
  let receiptAttempts = 0;
  const incoming = row(0, a, 0, 1);
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async () => [],
    listContacts: async () => [contacts[0]],
    readCursor: async () => "0",
    writeCursor: async () => {},
    persistPending: async () => {},
    acceptTransportRow: async () => "accepted",
    listPending: async () => pending ? [{ ...incoming, transport_accepted: true }] : [],
    deletePending: async () => { pending = false; },
    advanceIncomingSequence: async () => {},
    persistConversationEvent: async () => {},
    sendDeliveryReceipt: async () => {
      receiptAttempts++;
      if (fail) throw new Error("receipt submit unavailable");
    },
    updateDelivery: async () => {},
  });
  const first = await processor.drain();
  assert.equal(first.processed, 0);
  assert.equal(pending, true);
  fail = false;
  const second = await processor.drain();
  assert.equal(second.processed, 1);
  assert.equal(pending, false);
  assert.equal(receiptAttempts, 2);
});


test("expired incoming call offer is consumed and does not block the next message", async () => {
  const expiredOffer = {
    message_id: "expired-offer", inbox_seq: "0", sender_surrogate: a, sender_seq: "0",
    message: { type: "call_offer", seq: "1", body: {
      call_id: "123e4567-e89b-42d3-a456-426614174000",
      expires_at: 1_799_999_999_999,
      description: { type: "offer", sdp: "v=0\\r\\n" }, video: false
    } }, created_at: stamp
  };
  const following = row(1, a, 1, 2);
  const f = fixture([expiredOffer, following], {
    handleCallMessage: async ({ contact, message }) => reducePairwiseCallSignal({
      state: null, type: message.type, body: message.body, direction: "incoming",
      localIsCanonicalA: false, now: 1_800_000_000_000
    })
  });
  const result = await f.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 2);
  assert.equal(f.pending.size, 0);
  assert.equal(f.inner.get(a), "2");
  assert.equal(f.events.length, 1);
  assert.ok(f.diagnostics.some(event => event.event === "call_handler_completed" &&
    event.message_type === "call_offer" && event.action === "ignore" &&
    event.reason === "offer_expired"));
});
