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
  const end = source.indexOf("\n}", start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 2).replace(/^export /, "");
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
  assert.deepEqual(reads, ["pairwise_v3_inbox_cursor"]);
});

test("Inbox cursor stores inbox_seq monotonically and permits zero as first row", async () => {
  const { context, records, writes } = cursorContext();
  const fn = extractFunction(storeSource, "setPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\nsetPairwiseInboxCursor("0")`, context);
  assert.equal(result, "0");
  assert.equal(records.get("pairwise_v3_inbox_cursor").inbox_seq, "0");
  assert.equal(writes[0].key, "pairwise_v3_inbox_cursor");
  assert.equal(writes[0].inbox_seq, "0");
});

test("fresh local database has no upgrade or data-copy path", () => {
  assert.match(storeSource, /const DB_NAME = "voicelink-pairwise"/);
  assert.match(storeSource, /const DB_VERSION = 1/);
  assert.doesNotMatch(storeSource, /oldVersion|deleteObjectStore|copyAndDropLegacyStores/);
  assert.doesNotMatch(storeSource, /conversation_context|invitation_key_hash|legacy UUID/);
});

test("local and SharedWorker IndexedDB versions and cache-bust chain match", () => {
  assert.match(storeSource, /const DB_VERSION = 1/);
  assert.match(storeSource, /pairwise_transport_sequence/);
  assert.match(storeSource, /pairwise_inbox_pending/);
  assert.match(runtime, /const DB_VERSION = 1/);
  assert.match(runtime, /local-store\.js\?v=63/);
  assert.match(runtime, /pairwise-inbox-client-v2\.mjs\?v=22/);
  assert.match(runtime, /pairwise-sharedworker-inbox-v2\.mjs\?v=12/);
  assert.match(runtime, /runPairwiseSenderHeadDiagnostics/);
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=90/);
  assert.match(app, /local-store\.js\?v=63/);
  assert.match(bootstrap, /app\.js\?v=425/);
  assert.match(html, /bootstrap\.js\?v=76/);
});
