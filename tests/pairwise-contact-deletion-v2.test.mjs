import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const surrogate = "0123456789abcdef";

test("contact deletion is persisted as a typed local Outbox operation, not a message", async () => {
  const localStore = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  assert.match(localStore, /operation: "delete_contact"/);
  assert.match(localStore, /id: deletionId/);
  assert.match(localStore, /status: "pending"/);
  assert.match(localStore, /if \(existingDeletion\)/);
  assert.match(localStore, /listPairwiseContactDeletionOperations/);
  assert.match(localStore, /markPairwiseContactDeletionSending/);
  assert.match(localStore, /deletePairwiseContactDeletionOperation/);
  const saveStart = localStore.indexOf("export async function savePairwiseContact(");
  const saveEnd = localStore.indexOf("\nexport async function getPairwiseContact", saveStart);
  assert.match(localStore.slice(saveStart, saveEnd), /pairwise_contact_deletion_pending/);
  const deleteStart = localStore.indexOf("export async function deletePairwiseContact(");
  const deleteEnd = localStore.indexOf("\nfunction validatePairwiseSurrogate", deleteStart);
  const deletion = localStore.slice(deleteStart, deleteEnd);
  assert.match(deletion, /const stores = \[.*"pairwise_outbox"/s);
  assert.match(deletion, /if \(existingDeletion\)/);
  assert.match(deletion, /for \(const key of outboxKeys\) outboxStore\.delete\(key\)/);
  assert.doesNotMatch(deletion, /sender_seq|signed_encrypted_push_target|payload:/);
});

test("the SharedWorker sends queued deletions only while SUBSCRIBED and retries the same idempotent RPC", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  assert.match(worker, /listPairwiseContactDeletionOperations/);
  assert.match(worker, /markPairwiseContactDeletionSending/);
  assert.match(worker, /client\.rpc\("delete_pairwise_contact_v1"/);
  assert.match(worker, /deletePairwiseContactDeletionOperation\(key\)/);
  assert.match(worker, /realtimeStatus !== "SUBSCRIBED"/);
  assert.match(worker, /contactDeletionAwaitingGeneration/);
  assert.match(worker, /deletedPairwiseSurrogates\.add\(operation\.contact_surrogate\)/);
  const connect = worker.indexOf("async function connect(port, id, token)");
  const loadPending = worker.indexOf("for (const operation of await listPairwiseContactDeletionOperations())", connect);
  const subscribe = worker.indexOf(".subscribe((status, error) =>", loadPending);
  assert.ok(loadPending >= 0 && subscribe > loadPending,
    "pending deletion barriers must load before Realtime can start Inbox recovery");
});

test("the local deletion handler blocks the contact, erases local data, then leaves server work in Outbox", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const block = worker.indexOf("deletingPairwiseSurrogates.add(contactSurrogate)");
  const erase = worker.indexOf("await deletePairwiseContact(contactSurrogate, sharedSecret, ownInvitationUrlToClear)", block);
  const finalize = worker.indexOf("deletedPairwiseSurrogates.add(contactSurrogate)", erase);
  const schedule = worker.indexOf("retryPairwiseContactDeletions()", finalize);
  assert.ok(block >= 0 && erase > block && finalize > erase && schedule > finalize);
  assert.match(worker, /await enqueue\(async \(\) => \{\}\)/,
    "deletion must wait for Inbox work already queued before erasing local state");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end + 2);
  assert.match(source, /deletePairwiseContactInWorker\(/);
  assert.doesNotMatch(source, /deletePairwiseContactV2|delete_pairwise_contact_v1/);
  assert.ok(source.indexOf("deletePairwiseContactInWorker(") < source.indexOf("refreshContactOptions()"));
});

test("Inbox recovery skips a deleted sender before attempting invitation relinking", async () => {
  const processor = await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
  const start = processor.indexOf("function drain()");
  const end = processor.indexOf("\n  return Object.freeze", start);
  const drain = processor.slice(start, end < 0 ? undefined : end);
  const skip = drain.indexOf("if (deps.isContactDeleted?.(row.sender_surrogate))");
  const resolve = drain.indexOf("if (!contact && typeof deps.resolveUnknownContact === \"function\")");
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
