import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const [migration, projectionMigration, contactLinkedMigration, contactLinkedInboxMigration, store, client, processor, envelope, edge, runtime, app] = await Promise.all([
  read("supabase/migrations/20261221122535_pairwise_transport_and_inbox_sequences_v1.sql"),
  read("supabase/migrations/20261221123451_pairwise_inbox_surrogate_projection_v1.sql"),
  read("supabase/migrations/20261221124117_pairwise_contact_linked_notification_v1.sql"),
  read("supabase/migrations/20261222002915_pairwise_contact_linked_inbox_message_v1.sql"),
  read("js/local-store.js"),
  read("js/pairwise-inbox-client-v2.mjs"),
  read("js/pairwise-sharedworker-inbox-v2.mjs"),
  read("js/pairwise-rotation-envelope-v2.mjs"),
  read("supabase/functions/submit-pairwise-message/index.ts"),
  read("js/sharedworker-inbox-runtime.js"),
  read("js/app.js")
]);

test("clean cutover removes only server test Inbox rows and old counters", () => {
  assert.match(migration, /delete from private\.pairwise_inbox_messages/i);
  assert.match(migration, /delete from private\.pairwise_recipient_counters/i);
  assert.match(migration, /rename column recipient_seq to inbox_seq/i);
  assert.doesNotMatch(migration, /add column legacy_sender_seq|add column transport_v/i);
  assert.match(migration, /drop function if exists public\.submit_pairwise_message_v1\(text, text, bigint, jsonb\)/i);
  assert.match(migration, /sender_seq bigint not null check \(last_sender_seq >= 0\)/i);
});

test("server accepts an arbitrary uint24 first sender sequence and then only last plus one", () => {
  assert.match(migration, /p_sender_seq < 0/);
  assert.match(migration, /p_sender_seq > 16777215/);
  assert.match(migration, /excluded\.last_sender_seq = counters\.last_sender_seq \+ 1/);
  assert.match(migration, /pg_advisory_xact_lock/);
});

test("recipient-view sender surrogate is projected from current pairwise_contacts, without storing conversation context", () => {
  assert.match(projectionMigration, /from private\.pairwise_contacts p/);
  assert.match(projectionMigration, /p\.user_a_surrogate_for_b/);
  assert.match(projectionMigration, /p\.user_b_surrogate_for_a/);
  assert.match(projectionMigration, /join private\.pairwise_contacts p/);
  assert.match(projectionMigration, /drop function public\.fetch_pairwise_inbox_v1\(bigint, integer\)/);
  assert.doesNotMatch(projectionMigration, /conversation_context|new\.sender_surrogate|m\.sender_surrogate/);
  assert.match(projectionMigration, /sender_surrogate', v_sender_surrogate/);
});

test("contact-linked control is sent as an encrypted Inbox message after local save", () => {
  assert.match(contactLinkedMigration, /realtime\.send\(/); // historical migration, removed by the next migration
  assert.match(contactLinkedInboxMigration, /drop trigger if exists pairwise_invitation_contact_linked_broadcast/);
  assert.match(contactLinkedInboxMigration, /drop function if exists private\.broadcast_pairwise_contact_linked_v1/);
  assert.match(contactLinkedInboxMigration, /drop column if exists invitation_key_hash/);
  assert.doesNotMatch(contactLinkedInboxMigration, /realtime\.send/);
  assert.doesNotMatch(runtime, /event: "PAIRWISE_CONTACT_LINKED"/);
  assert.match(runtime, /resolveUnlinkedPairwiseContact/);
  assert.match(runtime, /decryptPairwiseRotationHeaderV2/);
  assert.match(runtime, /decryptPairwiseRotationBodyV2/);
  assert.match(app, /publishPairwiseTypedMessageInWorker\(savedContact,"PAIRWISE_CONTACT_LINKED",\{invitation_id:invitationId\},"pairwise-contact-linked:"\+invitationId\)/);
  assert.match(app, /message\.type==="PAIRWISE_CONTACT_LINKED"/); // SharedWorker-to-tab notification only
  assert.doesNotMatch(app, /restoreIssuedPairwiseContactSecrets/);
});

test("server Inbox uses one random uint24 origin per recipient and increments globally", () => {
  assert.match(migration, /v_random := extensions\.gen_random_bytes\(3\)/);
  assert.match(migration, /get_byte\(v_random, 0\)::bigint \* 65536/);
  assert.match(migration, /last_inbox_seq = counters\.last_inbox_seq \+ 1/);
  assert.match(migration, /p_after_inbox_seq bigint default -1/);
});

test("outgoing transport sender_seq is persisted separately from inner message.seq", () => {
  assert.match(store, /pairwise_transport_sequence/);
  assert.match(store, /outgoing_sender_seq/);
  assert.match(store, /current === null && target > 16777215n/);
  assert.match(store, /result = "invalid_initial"/);
  assert.match(store, /sender_seq: senderSeq/);
  assert.match(client, /decimal\(queued\.sender_seq, "sender sequence", true\)/);
  assert.match(client, /seq: queued\.sequence/);
  assert.doesNotMatch(client, /decimal\(queued\.sequence, "sender sequence"/);
  assert.match(client, /ensurePairwiseOutboxTransportSequence/);
  assert.match(client, /return queueAndSubmitPairwiseMessageV2\(/);
  assert.match(client, /export async function decryptPairwiseInboxRowV2/);
  const fetchStart = client.indexOf("export async function fetchPairwiseInboxV2");
  const fetchBody = client.slice(fetchStart);
  assert.doesNotMatch(fetchBody, /decryptPairwiseEnvelopeV2/);
  assert.match(fetchBody, /payload: Object\.freeze/);
  assert.match(processor, /deps\.decryptMessage\(contact, row\)/);
  assert.match(processor, /persistPending\(row\)/);
  assert.match(processor, /transport row and both transport cursors are already durable/);
  assert.match(runtime, /decryptMessage: decryptPairwiseInboxRowV2/);
  assert.doesNotMatch(client, /allocatePairwiseOutgoingTransportSequence/);
});

test("incoming transport acceptance and pending Inbox persistence are independent from inner sequence", () => {
  assert.match(store, /persistPairwiseInboxPending/);
  assert.match(store, /acceptPairwiseInboxTransportRow/);
  assert.match(store, /pairwise_inbox_pending/);
  assert.match(store, /createIndex\("inbox_seq", "inbox_seq"\)/);
  assert.doesNotMatch(store, /recipient_seq|oldVersion|legacy_requires_reencrypt|pairwise_v3_inbox_cursor/);
  assert.match(store, /const DB_NAME = "voicelink-local-pairwise-v2"/);
  assert.match(store, /const DB_VERSION = 1/);
  assert.doesNotMatch(store, /objectStore\("pairwise_sequence"\)\.clear\(\)/);
  assert.match(store, /incoming_sender_seq/);
  assert.match(processor, /persistPending\(row\)/);
  assert.match(processor, /acceptTransportRow\(contact\.contact_surrogate/);
  assert.match(processor, /advanceIncomingSequence\(contact\.contact_surrogate, innerSeq\)/);
  assert.doesNotMatch(processor, /readIncomingSequence|senderSeq\) !== BigInt\(previous/);
  assert.match(runtime, /const DB_VERSION = 1/);
});

test("new AES-GCM AAD binds transport sender_seq but excludes server-assigned Inbox metadata", () => {
  assert.match(envelope, /function associatedData\(\{ direction, senderSeq, purpose/);
  assert.match(envelope, /sender_seq=/);
  assert.match(envelope, /rotation=/);
  assert.doesNotMatch(envelope, /inbox_seq=|created_at=/);
  const aadStart = envelope.indexOf("function associatedData");
  const aadEnd = envelope.indexOf("\n}", aadStart);
  assert.ok(aadStart >= 0 && aadEnd > aadStart);
  assert.doesNotMatch(envelope.slice(aadStart, aadEnd), /message\.seq|inbox_seq|created_at/);
});

test("Edge Function accepts zero as a valid sender transport origin", () => {
  assert.match(edge, /\^\(0\|\[1-9\]\[0-9\]\{0,18\}\)\$/);
  assert.match(edge, /BigInt\(body\.sender_seq\)>9223372036854775807n/);
  assert.match(edge, /inbox_seq:String\(row\.inbox_seq\)/);
});
