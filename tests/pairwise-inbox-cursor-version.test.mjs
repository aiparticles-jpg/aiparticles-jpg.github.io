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
function cursorContext() {
  const records = new Map(), reads = [], writes = [];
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

test("pairwise Inbox cursor starts empty at -1", async () => {
  const { context, reads } = cursorContext();
  const fn = extractFunction(storeSource, "getPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\ngetPairwiseInboxCursor()`, context);
  assert.equal(result, "-1");
  assert.deepEqual(reads, ["pairwise_v3_inbox_cursor"]);
});

test("pairwise Inbox cursor advances monotonically and permits zero as first row", async () => {
  const { context, records, writes } = cursorContext();
  const fn = extractFunction(storeSource, "setPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\nsetPairwiseInboxCursor("0")`, context);
  assert.equal(result, "0");
  assert.equal(records.get("pairwise_v3_inbox_cursor").inbox_seq, "0");
  assert.equal(writes[0].key, "pairwise_v3_inbox_cursor");
  assert.equal(writes[0].inbox_seq, "0");
});

test("local storage is a fresh pairwise database with no upgrade path", () => {
  assert.match(storeSource, /const DB_NAME = "voicelink-pairwise"/);
  assert.match(storeSource, /const DB_VERSION = 1/);
  assert.doesNotMatch(storeSource, /oldVersion|deleteObjectStore|openCursor\(\)/);
  assert.match(runtime, /const DB_NAME = "voicelink-pairwise"/);
  assert.match(runtime, /const DB_VERSION = 1/);
});

test("app, worker and harness cache versions are aligned", () => {
  assert.match(runtime, /local-store\.js\?v=64/);
  assert.match(runtime, /pairwise-inbox-client-v2\.mjs\?v=22/);
  assert.match(runtime, /pairwise-sharedworker-inbox-v2\.mjs\?v=12/);
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=91/);
  assert.match(app, /local-store\.js\?v=64/);
  assert.match(bootstrap, /app\.js\?v=426/);
  assert.match(html, /bootstrap\.js\?v=76/);
});
