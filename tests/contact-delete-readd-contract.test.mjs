import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../js/local-store.js", import.meta.url), "utf8");

function functionSource(name, nextName) {
  const start = source.indexOf("export async function " + name + "(");
  const end = source.indexOf("export async function " + nextName + "(", start);
  assert.ok(start >= 0 && end > start, name + " must remain an exported store operation");
  return source.slice(start, end);
}

test("contacts are keyed by stable local identity and re-add overwrites rather than duplicates", () => {
  assert.match(source, /createObjectStore\("contacts",\s*\{\s*keyPath:\s*"user_id"\s*\}\)/);
  const save = functionSource("saveContact", "listContacts");
  assert.match(save, /objectStore\("contacts"\)\.put\(record\)/);
  assert.match(save, /user_id:\s*contact\.user_id|\.{3}contact/);
});

test("local deletion removes the contact and its conversation but does not revoke server grants", () => {
  const remove = functionSource("deleteContact", "addConversationEvent");
  assert.match(remove, /openTransaction\(\["contacts",\s*"conversation"\],\s*"readwrite"\)/);
  assert.match(remove, /objectStore\("contacts"\)\.delete\(userId\)/);
  assert.match(remove, /index\("contact_user_id"\)\.getAll\(IDBKeyRange\.only\(userId\)\)/);
  assert.match(remove, /conversationStore\.delete\(event\.id\)/);
  assert.doesNotMatch(remove, /fetch\(|\.rpc\(|supabase|push_subscription_id|invitation/i,
    "local contact removal must not revoke or mutate server-side relationships and permanent push grants");
});

test("re-adding a deleted contact uses the same identity key", () => {
  const save = functionSource("saveContact", "listContacts");
  const remove = functionSource("deleteContact", "addConversationEvent");
  assert.match(save, /keyPath:\s*"user_id"|objectStore\("contacts"\)\.put\(record\)/);
  assert.match(remove, /delete\(userId\)/);
  assert.match(save, /typeof contact\.user_id !== "string"/);
});
