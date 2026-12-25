import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const surrogate = "0123456789abcdef";

test("contact deletion keeps only an ambiguous sending head and appends a typed local operation", async () => {
  const localStore = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  assert.match(localStore, /operation: "delete_contact"/);
  assert.match(localStore, /id: deletionId/);
  assert.match(localStore, /status: "pending"/);
  assert.match(localStore, /listPairwiseContactDeletionOperations/);
  assert.match(localStore, /markPairwiseContactDeletionSending/);
  const saveStart = localStore.indexOf("export async function savePairwiseContact(");
  const saveEnd = localStore.indexOf("\nexport async function getPairwiseContact", saveStart);
  assert.match(localStore.slice(saveStart, saveEnd), /pairwise_contact_deletion_pending/);
  const enqueueStart = localStore.indexOf("export async function enqueuePairwiseOutboxMessage(");
  const enqueueEnd = localStore.indexOf("\nexport async function listPairwiseOutboxMessages", enqueueStart);
  assert.match(localStore.slice(enqueueStart, enqueueEnd), /existing\.some\(item => item\.operation === "delete_contact"\)/);
  assert.match(localStore.slice(enqueueStart, enqueueEnd), /pairwise_contact_deletion_pending/);

  const deleteStart = localStore.indexOf("export async function deletePairwiseContact(");
  const deleteEnd = localStore.indexOf("\nfunction validatePairwiseSurrogate", deleteStart);
  const deletion = localStore.slice(deleteStart, deleteEnd);
  assert.match(deletion, /record\.status === "sending" && !record\.blocked_at/);
  assert.match(deletion, /sendingMessages\.length > 1/);
  assert.match(deletion, /delete sending\.body/);
  assert.match(deletion, /for \(const key of outboxKeys\) outboxStore\.delete\(key\)/);
  assert.match(deletion, /outboxStore\.put\(sending\)/);
  assert.match(deletion, /outboxStore\.put\(\{/);
  assert.doesNotMatch(deletion, /sender_seq|signed_encrypted_push_target|payload:/);

  const finalStart = localStore.indexOf("export async function deletePairwiseContactDeletionOperation(");
  const finalEnd = localStore.indexOf("\nexport async function savePairwiseOutboxEnvelope", finalStart);
  const finalCleanup = localStore.slice(finalStart, finalEnd);
  for (const store of ["pairwise_contacts", "pairwise_conversation", "pairwise_call_history",
    "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence",
    "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_meta"]) {
    assert.ok(finalCleanup.includes('"'+store+'"'), "final cleanup must include "+store);
  }
  assert.match(finalCleanup, /for \(const key of outboxKeys\) outbox\.delete\(key\)/);
});

test("contact deletion is dispatched by the ordinary per-contact Outbox processor", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const client = await readFile(new URL("../js/pairwise-inbox-client-v2.mjs", import.meta.url), "utf8");
  assert.match(client, /if \(record\.operation === "delete_contact"\)/);
  assert.match(client, /markPairwiseContactDeletionSending\(contact\.contact_surrogate\)/);
  assert.match(client, /deletePairwiseContactDeletionOperation\(contact\.contact_surrogate\)/);
  assert.match(worker, /client\.rpc\("delete_pairwise_contact_v1"/);
  assert.match(worker, /retryPairwiseOutboxMessagesV2\(/);
  assert.match(worker, /listPairwiseContactDeletionOperations\(\)/);
  assert.doesNotMatch(worker, /retryPairwiseContactDeletions|contactDeletionDrainPromise|contactDeletionAwaitingGeneration/);
  assert.match(worker, /realtimeStatus === "SUBSCRIBED" && !deletingPairwiseSurrogates\.has\(key\)/);
  assert.match(worker, /const outboxAwaitingSubscribe = new Map\(\)/);
  assert.match(worker, /const remainingOutbox = await listPairwiseOutboxMessages\(contactSurrogate\)/);
  assert.match(worker, /if \(!remainingOutbox\.some\(item => item\.operation !== "delete_contact" && item\.status === "sending"\)\) \{\s*outboxAwaitingSubscribe\.delete\(contactSurrogate\)/,
    "discarding a preparing head must not leave a stale retry gate in front of the deletion operation");
  assert.match(worker, /subscribedGeneration <= awaitingGeneration/);
  assert.doesNotMatch(worker, /outboxAwaitingSubscribe\.clear\(\)/,
    "a page reconnect must not retry an ambiguous operation before a newer SUBSCRIBED event");

  const connect = worker.indexOf("async function connect(port, id, token)");
  const loadPending = worker.indexOf("for (const operation of await listPairwiseContactDeletionOperations())", connect);
  const subscribe = worker.indexOf(".subscribe((status, error) =>", loadPending);
  assert.ok(loadPending >= 0 && subscribe > loadPending,
    "pending deletion barriers must load before Realtime can start Inbox recovery");
});

test("deletion locks new sends, waits for the active attempt, then cleans locally before server sync", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const begin = worker.indexOf('if (phase === "begin") deletingPairwiseSurrogates.add(contactSurrogate)');
  const waitInbox = worker.indexOf("await enqueue(async () => {});", begin);
  const waitSend = worker.indexOf("if (activeOutboxDrain) await activeOutboxDrain", waitInbox);
  const erase = worker.indexOf("await deletePairwiseContact(contactSurrogate, symmetricKey, ownInvitationUrlToClear)", waitSend);
  const finalize = worker.indexOf("deletedPairwiseSurrogates.add(contactSurrogate)", erase);
  const schedule = worker.indexOf("drainPairwiseOutboxForContact({ contact_surrogate: contactSurrogate })", finalize);
  assert.ok(begin >= 0 && waitInbox > begin && waitSend > waitInbox && erase > waitSend && finalize > erase && schedule > finalize);
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end + 2);
  assert.match(source, /deletePairwiseContactInWorker\(/);
  assert.doesNotMatch(source, /deletePairwiseContactV2|delete_pairwise_contact_v1/);
  assert.ok(source.indexOf("deletePairwiseContactInWorker(") < source.indexOf("refreshContactOptions()"));
});

test("an already prepared sending message can be retried without the deleted contact secret", async () => {
  const client = await readFile(new URL("../js/pairwise-inbox-client-v2.mjs", import.meta.url), "utf8");
  assert.match(client, /function validateContactAddress\(/);
  assert.match(client, /const contact = validateContactAddress\(contactInput\)/);
  assert.match(client, /if \(queued\.status !== "sending"\)/);
  assert.match(client, /if \(record\.status === "pending" \|\| record\.status === "preparing"\) \{[\s\S]*?validateContact\(sendContact\)/);
  assert.match(client, /if \(!isContactBeingDeleted\(\)\)/,
    "an in-flight send must not recreate contact-local delivery or push state after deletion starts");
  assert.match(client, /const deletionQueued = records\.some\(item => item\.operation === "delete_contact"\)/);
  assert.match(client, /status: "discarded", reason: "definitive_rejection_before_contact_deletion"/);
  assert.match(client, /await markPairwiseContactDeletionSending\(contact\.contact_surrogate\);\s*if \(!isSubscribed\(\)\) break;/);
});

test("Inbox recovery skips a deleted sender before attempting invitation relinking", async () => {
  const processor = await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
  const start = processor.indexOf("function drain()");
  const end = processor.indexOf("\n  return Object.freeze", start);
  const drain = processor.slice(start, end < 0 ? undefined : end);
  const skip = drain.indexOf("if (deps.isContactDeleted?.(row.sender_surrogate))");
  const resolve = drain.indexOf('if (!contact && typeof deps.resolveUnknownContact === "function")');
  assert.ok(skip >= 0 && resolve > skip);
  assert.match(drain.slice(skip, resolve), /await deps\.writeCursor\(cursor\)/);
});

test("the existing server deletion RPC remains idempotent and does not require a new database object", async () => {
  const schema = await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");
  const start = schema.indexOf("create or replace function public.delete_pairwise_contact_v1");
  const end = schema.indexOf("$function$;", start);
  assert.ok(start >= 0 && end > start);
  const fn = schema.slice(start, end);
  assert.match(fn, /if not found then return true; end if;/);
  assert.match(fn, /pg_advisory_xact_lock/);
  assert.match(fn, /delete from private\.pairwise_inbox_messages/);
  assert.match(fn, /delete from private\.pairwise_contacts/);
  assert.doesNotMatch(fn, /create table|create type/);
  assert.equal(surrogate.length, 16);
});
