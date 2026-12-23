import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const storeSource = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

function extractFunction(source, name) {
  const start = source.indexOf(`export async function ${name}(`);
  assert.notEqual(start, -1);
  const open = source.indexOf("{", start);
  assert.notEqual(open, -1);
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}") {
      depth--;
      if (depth === 0) return source.slice(start, index + 1).replace(/^export /, "");
    }
  }
  assert.fail(`Unclosed function: ${name}`);
}
function cursorContext(initialRecords = {}) {
  const records = new Map(Object.entries(initialRecords)), reads = [], writes = [];
  const store = {
    get(key) { reads.push(key); return records.get(key); },
    put(record) { writes.push(record); records.set(record.key, record); }
  };
  const tx = { objectStore: name => { assert.equal(name, "pairwise_meta"); return store; }, abort() {} };
  const context = {
    openTransaction: async (name, mode) => { assert.equal(name, "pairwise_meta"); assert.ok(["readonly","readwrite"].includes(mode)); return tx; },
    transactionDone: async () => {}, requestValue: async value => value,
    validatePairwiseSequence: value => {
      const result = String(value);
      if (!/^(-1|0|[1-9][0-9]{0,19})$/.test(result)) throw new TypeError("invalid cursor");
      return result;
    }
  };
  return { context, records, reads, writes };
}

test("new Inbox cursor ignores every older cursor domain and starts at -1", async () => {
  const { context, reads } = cursorContext({
    inbox_cursor: { key: "inbox_cursor", recipient_seq: "335" },
    pairwise_v2_inbox_cursor: { key: "pairwise_v2_inbox_cursor", recipient_seq: "335" },
    "supabase_inbox_cursor:67a312fc-d135-40f6-9b6c-b958c373e86b": { recipient_seq: "335" }
  });
  const fn = extractFunction(storeSource, "getPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\ngetPairwiseInboxCursor()`, context);
  assert.equal(result, "-1");
  assert.deepEqual(reads, ["pairwise_inbox_cursor"]);
});

test("Inbox cursor stores inbox_seq monotonically and permits zero as first row", async () => {
  const { context, records, writes } = cursorContext();
  const fn = extractFunction(storeSource, "setPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\nsetPairwiseInboxCursor("0")`, context);
  assert.equal(result, "0");
  assert.equal(records.get("pairwise_inbox_cursor").inbox_seq, "0");
  assert.equal(writes[0].key, "pairwise_inbox_cursor");
  assert.equal(writes[0].inbox_seq, "0");
});

test("legacy UUID Inbox cursor is not copied into pairwise metadata", () => {
  assert.doesNotMatch(storeSource, /metaByKey\.get\("supabase_inbox_cursor:"\s*\+\s*localUserId\.toLowerCase\(\)\)/);
  assert.match(storeSource, /pairwise_inbox_cursor/);
});

test("local and SharedWorker IndexedDB versions and cache-bust chain match", () => {
  assert.match(storeSource, /const DB_VERSION = 1/);
  assert.match(storeSource, /pairwise_transport_sequence/);
  assert.match(storeSource, /pairwise_inbox_pending/);
  assert.match(runtime, /const DB_VERSION = 1/);
  assert.match(runtime, /local-store\.js\?v=65/);
  assert.match(runtime, /pairwise-inbox-client-v2\.mjs\?v=26/);
  assert.match(runtime, /pairwise-sharedworker-inbox-v2\.mjs\?v=19/);
  assert.match(runtime, /runPairwiseSenderHeadDiagnostics/);
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=113/);
  assert.match(app, /local-store\.js\?v=65/);
  assert.match(bootstrap, /app\.js\?v=\d+/);
  assert.match(html, /bootstrap\.js\?v=\d+/);
});

test("Replay cursor is stored in the existing metadata store without an IndexedDB version bump", () => {
  assert.match(storeSource, /export async function getPairwiseRealtimeReplayState\(/);
  assert.match(storeSource, /export async function setPairwiseRealtimeReplaySince\(/);
  assert.match(storeSource, /pairwise_realtime_replay_since/);
  assert.match(storeSource, /since_ms/);
  assert.match(storeSource, /const DB_VERSION = 1/);
  assert.doesNotMatch(storeSource, /createObjectStore\(["']pairwise_realtime_replay_since/);
});

test("Replay cursor prefers its persisted timestamp and otherwise bootstraps from the last Inbox sync", async () => {
  const persisted = cursorContext({
    pairwise_realtime_replay_since: { key: "pairwise_realtime_replay_since", since_ms: 123456 },
    pairwise_inbox_cursor: { key: "pairwise_inbox_cursor", inbox_seq: "9", updated_at: 999999 }
  });
  const replayFn = extractFunction(storeSource, "getPairwiseRealtimeReplayState");
  const replayState = await vm.runInNewContext(`${replayFn}\ngetPairwiseRealtimeReplayState()`, persisted.context);
  assert.deepEqual({ since: replayState.since, source: replayState.source }, { since: 123456, source: "realtime_replay" });

  const legacy = cursorContext({
    pairwise_inbox_cursor: { key: "pairwise_inbox_cursor", inbox_seq: "9", updated_at: 999999 }
  });
  const legacyState = await vm.runInNewContext(`${replayFn}\ngetPairwiseRealtimeReplayState()`, legacy.context);
  assert.deepEqual({ since: legacyState.since, source: legacyState.source }, { since: 939999, source: "legacy_inbox_cursor" });
});

test("Replay cursor cannot move backwards and uses the existing pairwise_meta store", async () => {
  const { context, records, writes } = cursorContext({
    pairwise_realtime_replay_since: { key: "pairwise_realtime_replay_since", since_ms: 200000 }
  });
  const fn = extractFunction(storeSource, "setPairwiseRealtimeReplaySince");
  const older = await vm.runInNewContext(`${fn}\nsetPairwiseRealtimeReplaySince(100000)`, context);
  assert.equal(older, 200000);
  assert.equal(writes.length, 0);
  const newer = await vm.runInNewContext(`${fn}\nsetPairwiseRealtimeReplaySince(300000)`, context);
  assert.equal(newer, 300000);
  assert.equal(records.get("pairwise_realtime_replay_since").since_ms, 300000);
  assert.equal(writes[0].key, "pairwise_realtime_replay_since");
});
