import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const identity = await readFile(new URL("../js/pairwise-identity-client.mjs", import.meta.url), "utf8");
const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");

test("application startup is pairwise-only and never runs UUID contact migration", () => {
  assert.doesNotMatch(app, /migrateContactsToSupabaseIdentity|migrateAllLegacyContactsToPairwise|migrateLegacyDataToPairwise|mapLegacyPairwiseContacts/);
  assert.match(app, /function isPairwiseUiPeer\(peerId\).*\{16\}/);
});

test("legacy UUID-to-pairwise migration and mapping RPC are removed", () => {
  assert.doesNotMatch(identity, /map_legacy_pairwise_contacts_v1|mapLegacyPairwiseContacts/);
  assert.doesNotMatch(store, /migrateContactsToSupabaseIdentity|migrateLegacyDataToPairwise/);
});
