import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const identity = await readFile(new URL("../js/pairwise-identity-client.mjs", import.meta.url), "utf8");
const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");

test("application identifies each conversation by its directional pairwise surrogate", () => {
  assert.match(app, /function isPairwiseUiPeer\(peerId\)/);
  assert.match(app, /function pairwiseUiPeerId\(contactSurrogate\)\{return "pairwise:"\+contactSurrogate;\}/);
  assert.match(identity, /create-pairwise-invitation/);
  assert.match(identity, /redeem-pairwise-invitation/);
});

test("browser storage is created as a fresh pairwise-only database", () => {
  assert.match(store, /const DB_NAME = "voicelink-pairwise"/);
  assert.match(store, /const DB_VERSION = 1/);
  assert.match(store, /const HISTORY_LIMIT = 10/);
  assert.match(runtime, /const DB_NAME = "voicelink-pairwise"/);
  assert.match(runtime, /const DB_VERSION = 1/);
  assert.match(store, /pairwise_issued_invitations/);
  assert.match(store, /pairwise_contacts/);
  assert.match(store, /pairwise_outbox/);
});
