import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../js/local-store.js", import.meta.url), "utf8");

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, startMarker + " section must remain present");
  return source.slice(start, end);
}

test("pairwise contacts are keyed by their directional surrogate", () => {
  assert.match(source, /createObjectStore\("pairwise_contacts",\s*\{\s*keyPath:\s*"contact_surrogate"\s*\}\)/);
  const save = section("export async function savePairwiseContact(", "export async function getPairwiseContact(");
  assert.match(save, /store\.put\(record\)/);
  assert.match(save, /contact_surrogate:\s*contact\.contact_surrogate/);
  assert.match(save, /PAIRWISE_SURROGATE_RE/);
});

test("deleting a pairwise contact removes its local conversation and call state", () => {
  const remove = section("export async function deletePairwiseContact(", "function validatePairwiseSurrogate(");
  assert.match(remove, /openTransaction\(stores,\s*"readwrite"\)/);
  assert.match(remove, /objectStore\("pairwise_contacts"\)/);
  assert.match(remove, /contactStore\.delete\(contactSurrogate\)/);
  assert.match(remove, /pairwise_conversation/);
  assert.match(remove, /pairwise_call_history/);
  assert.match(remove, /pairwise_outbox/);
  assert.match(remove, /pairwise_meta/);
});

test("re-adding the same pairwise contact uses the same storage key", () => {
  const save = section("export async function savePairwiseContact(", "export async function getPairwiseContact(");
  const remove = section("export async function deletePairwiseContact(", "function validatePairwiseSurrogate(");
  assert.match(save, /store\.get\(contact\.contact_surrogate\)/);
  assert.match(save, /store\.put\(record\)/);
  assert.match(remove, /contactStore\.delete\(contactSurrogate\)/);
});
