import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  assert.equal(f.cursor, "1");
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
  assert.equal(f.cursor, "1");
  assert.equal(f.incoming, "0");
  assert.equal(f.quarantine[0].reason, "unsupported_pairwise_message_type");
});


test("pairwise call messages are acknowledged only after the durable call handler succeeds", async () => {
  const rows = [{
    recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
    message: { type: "call_offer", seq: "1", body: { call_id: "call-1" } }, created_at: stamp
  }];
  let cursor = "0", incoming = "0", handled = 0;
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async (_contacts, after) => rows.filter(row => BigInt(row.recipient_seq) > BigInt(after)),
    listContacts: async () => [contact],
    readCursor: async () => cursor,
    writeCursor: async value => { cursor = value; },
    readIncomingSequence: async () => incoming,
    advanceIncomingSequence: async (_peer, value) => { if (BigInt(value) !== BigInt(incoming) + 1n) return false; incoming = value; return true; },
    persistConversationEvent: async () => {},
    updateDelivery: async () => {},
    quarantine: async () => {},
    handleCallMessage: async ({ message, contact: receivedContact }) => {
      assert.equal(message.type, "call_offer");
      assert.equal(receivedContact.contact_surrogate, surrogate);
      handled++;
    }
  });
  const result = await processor.drain();
  assert.equal(result.processed, 1);
  assert.equal(handled, 1);
  assert.equal(incoming, "1");
  assert.equal(cursor, "1");
});

test("pairwise call handler failure leaves both durable sequence cursors unchanged", async () => {
  const rows = [{
    recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
    message: { type: "call_offer", seq: "1", body: { call_id: "call-1" } }, created_at: stamp
  }];
  let cursor = "0", incoming = "0";
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async () => rows,
    listContacts: async () => [contact],
    readCursor: async () => cursor,
    writeCursor: async value => { cursor = value; },
    readIncomingSequence: async () => incoming,
    advanceIncomingSequence: async (_peer, value) => { incoming = value; return true; },
    persistConversationEvent: async () => {},
    updateDelivery: async () => {},
    quarantine: async () => {},
    handleCallMessage: async () => { throw new Error("local call-state persistence failed"); }
  });
  await assert.rejects(processor.drain(), /persistence failed/);
  assert.equal(incoming, "0");
  assert.equal(cursor, "0");
});

test("SharedWorker active transport is pairwise-only and never recovers legacy UUID rows", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  assert.match(runtime, /if \(typeof record\.sender_surrogate !== "string"\)[\s\S]*?Non-pairwise Realtime row ignored/);
  assert.match(runtime, /recover: async \(\) => \{\s*await recoverPairwiseInbox\("retry"\);\s*await retryPairwiseOutboxes\(\);/);
  assert.match(runtime, /if \(status === "SUBSCRIBED"\) \{\s*enqueue\(async \(\) => \{\s*await recoverPairwiseInbox\("SUBSCRIBED"\);\s*await retryPairwiseOutboxes\(\);/);
  assert.match(runtime, /data\.type === "RECOVER"[\s\S]*?recoverPairwiseInbox\("page-request"\)[\s\S]*?retryPairwiseOutboxes\(\)/);
  assert.doesNotMatch(runtime, /enqueue\(\(\) => pairwise \? recoverPairwiseInbox\("Realtime"\) : processRealtimeRecord\(record\)\)/);
});



test("SharedWorker no longer carries unreachable legacy UUID recovery loops", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  assert.equal(runtime.includes("function processRealtimeRecord("), false);
  assert.equal(runtime.includes("function retryInboxQuarantine("), false);
  assert.equal(runtime.includes("const pairwiseInboxProcessor = createPairwiseSharedWorkerInboxProcessor"), true);
});

test("SharedWorker rejects every legacy UUID Inbox command at the port boundary", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const start = runtime.indexOf("const PAIRWISE_CLIENT_REQUESTS = new Set([");
  const end = runtime.indexOf("function handlePortMessage", start);
  assert.ok(start >= 0 && end > start);
  const allowlist = runtime.slice(start, end);
  for (const active of ["CONNECT", "SESSION_UPDATE", "DISCONNECT", "AUTH_UNAVAILABLE", "STATUS", "RECOVER", "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE"]) {
    assert.equal(allowlist.includes('"' + active + '"'), true, "missing active command " + active);
  }
  for (const legacy of [
    "DECRYPT_INBOX_RECORD", "PROCESS_CHAT_INBOX_EVENT", "PROCESS_CONTACT_ACCEPT",
    "PROCESS_SIGNALING_INBOX_EVENT", "PROCESS_HISTORICAL_KEY_RECOVERY",
    "PROCESS_INBOX_KEY_ROTATION", "PUBLISH_OUTBOUND_MESSAGE",
    "PROCESS_SENDER_SEQUENCE", "SAVE_INBOX_QUARANTINE", "VALIDATE_INBOX_GRANT"
  ]) {
    assert.equal(allowlist.includes('"' + legacy + '"'), false, "legacy command still allowed: " + legacy);
  }
  assert.equal(runtime.includes("Unsupported Inbox request; pairwise v2 is the only active transport."), true);
});


test("SharedWorker runtime contains only the pairwise Inbox engine", () => {
  const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  for (const legacy of [
    "decryptSupabaseInboxEnvelope", "resolveSupabaseInboxSenderGrant",
    "processSupabaseInboxKeyRotation", "sendSupabaseOutboxMessage",
    "processSupabaseHistoricalKeyRecovery", "processSupabaseChatInboxEvent",
    "processSignalingInboxRecord", "processContiguous", "recoverRows",
    "requestPageProcessing", "PUBLISH_OUTBOUND_MESSAGE", "PROCESS_INBOX_RECORD",
    "DECRYPT_INBOX_RECORD", "PROCESS_RESULT", "legacy UUID"
  ]) {
    assert.equal(runtime.includes(legacy), false, "legacy runtime residue: " + legacy);
  }
  assert.match(runtime, /createPairwiseSharedWorkerInboxProcessor/);
  assert.match(runtime, /fetchPairwiseInboxV2/);
  assert.match(runtime, /queueAndSubmitPairwiseMessageV2/);
});

test("Page runtime no longer implements legacy UUID Inbox recovery", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  for (const legacy of [
    "processSupabaseInboxRecord", "enqueueSupabaseInboxRecord",
    "recoverSupabaseInbox", "PROCESS_INBOX_RECORD", "PROCESS_RESULT",
    "PUBLISH_OUTBOUND_MESSAGE", "SAVE_INBOX_QUARANTINE",
    "DECRYPT_INBOX_RECORD", "PROCESS_CHAT_INBOX_EVENT",
    "PROCESS_SIGNALING_INBOX_EVENT", "PROCESS_CONTACT_ACCEPT"
  ]) {
    assert.equal(app.includes(legacy), false, "legacy page runtime residue: " + legacy);
  }
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=67/);
  assert.match(app, /PAIRWISE_OUTBOUND_MESSAGE_RESULT/);
});


test("active call UI has no UUID secure-signaling fallback", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  for (const legacy of [
    "state.secure", "createSecureSignaling", "onSecureReady",
    "showIncomingCall", "startWebRtcOffer", "cancelCall()",
    "sendSecureHangup", "PROCESS_SIGNALING_INBOX_EVENT"
  ]) {
    assert.equal(app.includes(legacy), false, "legacy call path residue: " + legacy);
  }
  assert.match(app, /async function connect\(\)[\s\S]*?if\(!state\.pairwiseCall\)[\s\S]*?startPairwiseCall/);
  assert.match(app, /async function rejectIncoming\(\)[\s\S]*?call_reject/);
  assert.match(app, /async function hangup\([\s\S]*?call_cancel/);
});

test("pairwise SharedWorker consumes a reverse push bootstrap before committing the Inbox cursor", async () => {
  const rows = [{
    message_id: "81", recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
    has_push_bootstrap: true,
    message: { type: "text", seq: "1", body: { message_id: "m-bootstrap", text: "hello" } }, created_at: stamp
  }];
  let cursor = "0", incoming = "0", consumed = 0;
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async () => rows, listContacts: async () => [contact],
    readCursor: async () => cursor, writeCursor: async value => { cursor = value; },
    readIncomingSequence: async () => incoming,
    advanceIncomingSequence: async (_peer, value) => { incoming = value; return true; },
    persistConversationEvent: async () => {}, updateDelivery: async () => {}, quarantine: async () => {},
    handlePushBootstrap: async ({ row, contact: received }) => {
      assert.equal(row.message_id, "81");
      assert.equal(received.contact_surrogate, surrogate);
      consumed++;
    }
  });
  await processor.drain();
  assert.equal(consumed, 1);
  assert.equal(incoming, "1");
  assert.equal(cursor, "1");
});

test("pairwise SharedWorker leaves the cursor uncommitted if reverse push bootstrap processing fails", async () => {
  const rows = [{
    message_id: "82", recipient_seq: "1", sender_surrogate: surrogate, conversation_context: context, sender_seq: "1",
    has_push_bootstrap: true,
    message: { type: "text", seq: "1", body: { message_id: "m-bootstrap-fail", text: "hello" } }, created_at: stamp
  }];
  let cursor = "0", incoming = "0";
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async () => rows, listContacts: async () => [contact],
    readCursor: async () => cursor, writeCursor: async value => { cursor = value; },
    readIncomingSequence: async () => incoming,
    advanceIncomingSequence: async (_peer, value) => { incoming = value; return true; },
    persistConversationEvent: async () => {}, updateDelivery: async () => {}, quarantine: async () => {},
    handlePushBootstrap: async () => { throw new Error("Edge consume unavailable"); }
  });
  await assert.rejects(processor.drain(), /Edge consume unavailable/);
  assert.equal(incoming, "0");
  assert.equal(cursor, "0");
});
