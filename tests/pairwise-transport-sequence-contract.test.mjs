import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const [schema, verify, store, client, processor, runtime, app] = await Promise.all([
  read("supabase/schema.sql"),
  read("supabase/verify-schema.sql"),
  read("js/local-store.js"),
  read("js/pairwise-inbox-client-v2.mjs"),
  read("js/pairwise-sharedworker-inbox-v2.mjs"),
  read("js/sharedworker-inbox-runtime.js"),
  read("js/app.js")
]);

test("the clean-install SQL defines the current pairwise transport and Inbox sequences", () => {
  assert.match(schema, /sender_seq bigint not null/);
  assert.match(schema, /inbox_seq bigint not null/);
  assert.match(schema, /unique \(sender_id, recipient_id, sender_seq\)/);
  assert.match(schema, /unique \(recipient_id, inbox_seq\)/);
  assert.match(schema, /p_after_inbox_seq bigint default '-1'::integer/);
  assert.match(schema, /last_sender_seq = counters\.last_sender_seq \+ 1/);
  assert.match(schema, /last_inbox_seq = counters\.last_inbox_seq \+ 1/);
});

test("Inbox rows are immutable and idempotent retries require the exact same payload", () => {
  const start = schema.indexOf("create or replace function public.submit_pairwise_message_v1");
  const end = schema.indexOf("$function$;", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const submit = schema.slice(start, end);
  assert.match(submit, /if v_existing\.payload is distinct from p_payload then/);
  assert.doesNotMatch(submit, /update\s+private\.pairwise_inbox_messages/i);
  assert.doesNotMatch(submit, /v_existing\.payload\s*-\s*'push_permission_ciphertext'/);
});

test("Realtime broadcasts Inbox INSERT only", () => {
  assert.match(schema, /create trigger pairwise_inbox_messages_broadcast_insert\s+after insert on private\.pairwise_inbox_messages/i);
  assert.doesNotMatch(schema, /after insert or update of payload on private\.pairwise_inbox_messages/i);
  assert.match(verify, /after insert on private\.pairwise_inbox_messages/i);
  assert.doesNotMatch(verify, /after insert or update of payload/i);
});

test("client transport and Inbox processor keep transport sequence separate from inner sequence", () => {
  assert.match(store, /pairwise_transport_sequence/);
  assert.match(store, /outgoing_sender_seq/);
  assert.match(client, /sender_seq: senderSeq/);
  assert.match(client, /seq: queued\.sequence/);
  assert.doesNotMatch(client, /decimal\(queued\.sequence, "sender sequence"/);
  assert.match(processor, /acceptTransportRow\(contactSurrogate/);
  assert.match(processor, /advanceIncomingSequence\(contact\.contact_surrogate, innerSeq\)/);
  assert.match(runtime, /decryptMessage: decryptPairwiseInboxRowV2/);
});

test("Inbox recovery is initiated by Realtime SUBSCRIBED", () => {
  assert.match(runtime, /if \(status === "SUBSCRIBED"\)[\s\S]*?recoverPairwiseInbox\("SUBSCRIBED"\)/);
  assert.match(processor, /fetchInbox/);
});

test("Outbox is queued locally and submitted only by the SUBSCRIBED queue processor", () => {
  assert.match(client, /queued: true,[\s\S]*?submitted: false/);
  assert.match(client, /const record = records\[0\]/);
  assert.match(client, /record\.status === "preparing"[\s\S]*?preparePairwiseOutboxEnvelope\(contact, record\)[\s\S]*?continue;/);
  assert.match(client, /const ambiguous = error\?\.pairwiseSubmitAmbiguous === true/);
  assert.match(client, /status: ambiguous \? "ambiguous" : "blocked"/);
  assert.match(client, /record\.blocked_at/);
  assert.match(runtime, /realtimeStatus !== "SUBSCRIBED"/);
  assert.match(runtime, /drainPairwiseOutboxForContact\(contact, port\)/);
  assert.match(runtime, /outboxAwaitingSubscribe\.set\(key, subscribedGeneration\)/);
  assert.match(runtime, /outboxDefinitiveBlocked\.add\(key\)/);
  assert.match(runtime, /outboxDrainRequested\.add\(key\)/);
  assert.match(runtime, /outboxDrainRequested\.delete\(key\)/);
});

test("Outbox follows pending -> preparing -> sending and preserves plaintext until acknowledgement", () => {
  assert.match(store, /status: "pending", created_at: Date\.now\(\)/);
  assert.match(store, /export async function markPairwiseOutboxPreparing/);
  assert.match(store, /record\.status = "preparing"/);
  assert.match(store, /export async function savePairwiseOutboxEnvelope/);
  const saveStart = store.indexOf("export async function savePairwiseOutboxEnvelope(");
  const sendStart = store.indexOf("export async function markPairwiseOutboxSending(", saveStart);
  const save = store.slice(saveStart, sendStart);
  assert.match(save, /record\.payload = payload/);
  assert.match(save, /record\.status = "preparing"/);
  assert.doesNotMatch(save, /delete record\.body/);
  assert.match(store, /record\.status !== "preparing"/);
  assert.match(store, /record\.status = "sending"/);
  assert.match(client, /markPairwiseOutboxPreparing\(sendRecord\.id\)/);
  assert.match(client, /preparePairwiseOutboxEnvelope\(contact, sendRecord\)/);
  assert.match(client, /markPairwiseOutboxSending\(\s*sendRecord\.id/);
  assert.match(client, /if \(queued\.status !== "sending"\)/);
  assert.match(client, /await markPairwiseOutboxPreparing\(record\.id\)/);
  assert.match(runtime, /item\.status === "ambiguous" \|\| item\.status === "preparing"/);
  assert.doesNotMatch(app, /pushBootstrapSignedEncryptedPushTarget/);
  assert.match(runtime, /PAIRWISE_PUSH_TARGET_REQUEST/);
});
