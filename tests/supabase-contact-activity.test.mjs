import test from "node:test";
import assert from "node:assert/strict";
import { sortContactsByActivity } from "../js/supabase-contact-activity.mjs";

test("sorts contacts by most recent activity first", () => {
  const contacts = [
    { user_id: "older", name: "Older", last_interaction_at: "2026-01-01T00:00:00.000Z" },
    { user_id: "newer", name: "Newer", last_interaction_at: "2026-02-01T00:00:00.000Z" }
  ];
  assert.deepEqual(sortContactsByActivity(contacts).map(x => x.user_id), ["newer", "older"]);
});

test("uses contact name as deterministic tie-breaker for equal or missing timestamps", () => {
  const contacts = [
    { user_id: "z", name: "Zulu" },
    { user_id: "b", name: "Beta", last_interaction_at: "not-a-date" },
    { user_id: "a", name: "Alpha", last_interaction_at: null }
  ];
  assert.deepEqual(sortContactsByActivity(contacts).map(x => x.user_id), ["a", "b", "z"]);
});

test("does not mutate the source contacts array", () => {
  const contacts = [
    { user_id: "a", name: "A", last_interaction_at: "2026-01-01T00:00:00.000Z" },
    { user_id: "b", name: "B", last_interaction_at: "2026-02-01T00:00:00.000Z" }
  ];
  const originalOrder = contacts.map(x => x.user_id);
  sortContactsByActivity(contacts);
  assert.deepEqual(contacts.map(x => x.user_id), originalOrder);
});

test("rejects non-array input", () => {
  assert.throws(() => sortContactsByActivity(null), /array/);
});
