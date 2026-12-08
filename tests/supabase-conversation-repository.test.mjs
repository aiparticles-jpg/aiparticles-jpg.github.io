import assert from "node:assert/strict";
import { createSupabaseConversationRepository } from "../js/supabase-conversation-repository.mjs";

const contact = "123e4567-e89b-42d3-a456-426614174000";
const event = {
  id: "123e4567-e89b-42d3-a456-426614174001",
  contact_user_id: contact,
  type: "text",
  direction: "incoming",
  text: "hello",
  created_at: "2026-12-08T10:00:00.000Z"
};

{
  const stored = [];
  const calls = [];
  const repository = createSupabaseConversationRepository({
    addEvent: async value => { calls.push(["add", value.id]); stored.push(value); },
    listEvents: async userId => { calls.push(["list", userId]); return stored; },
    updateDeliveryStatus: async (...args) => { calls.push(["delivery", ...args]); return true; }
  });
  assert.equal(await repository.persistEvent(event), event);
  assert.deepEqual(calls, [["add", event.id], ["list", contact]]);
  assert.equal(await repository.markDelivered({
    contact_user_id: contact, message_id: event.id, delivered_at: event.created_at
  }), true);
  assert.deepEqual(calls.at(-1), ["delivery", contact, event.id, "delivered", event.created_at]);
  await repository.markSent({ contact_user_id: contact, message_id: event.id });
  assert.deepEqual(calls.at(-1), ["delivery", contact, event.id, "sent"]);
}

{
  const repository = createSupabaseConversationRepository({
    addEvent: async () => {},
    listEvents: async () => [],
    updateDeliveryStatus: async () => true
  });
  await assert.rejects(repository.persistEvent(event), /read-after-write verification failed/);
}

{
  const failure = new Error("IndexedDB write failed");
  const repository = createSupabaseConversationRepository({
    addEvent: async () => { throw failure; },
    listEvents: async () => { throw new Error("must not read after failed write"); },
    updateDeliveryStatus: async () => true
  });
  await assert.rejects(repository.persistEvent(event), error => error === failure);
}

{
  const repository = createSupabaseConversationRepository({
    addEvent: async () => {},
    listEvents: async () => [{ ...event, text: "tampered" }],
    updateDeliveryStatus: async () => true
  });
  await assert.rejects(repository.persistEvent(event), /read-after-write verification failed/);
}

assert.throws(() => createSupabaseConversationRepository({}), /storage functions are required/);
console.log("Supabase conversation repository tests passed.");
