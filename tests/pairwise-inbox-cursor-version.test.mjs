import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { createPairwiseSharedWorkerInboxProcessor } from "../js/pairwise-sharedworker-inbox-v2.mjs";

const storeSource = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

function extractFunction(source, name) {
  const start = source.indexOf(`export async function ${name}(`);
  assert.notEqual(start, -1, `Missing local-store function: ${name}`);
  const end = source.indexOf("\n}", start);
  assert.notEqual(end, -1, `Missing end of local-store function: ${name}`);
  return source.slice(start, end + 2).replace(/^export /, "");
}

function cursorContext(initialRecords = {}) {
  const records = new Map(Object.entries(initialRecords));
  const reads = [];
  const writes = [];
  const store = {
    get(key) {
      reads.push(key);
      return records.get(key);
    },
    put(record) {
      writes.push(record);
      records.set(record.key, record);
    }
  };
  const tx = {
    objectStore: name => {
      assert.equal(name, "pairwise_meta");
      return store;
    },
    abort() {}
  };
  const context = {
    openTransaction: async (name, mode) => {
      assert.equal(name, "pairwise_meta");
      assert.ok(mode === "readonly" || mode === "readwrite");
      return tx;
    },
    transactionDone: async () => {},
    requestValue: async value => value,
    validatePairwiseSequence: value => {
      const result = String(value);
      if (!/^(0|[1-9][0-9]{0,19})$/.test(result)) throw new TypeError("invalid cursor");
      return result;
    }
  };
  return { context, records, reads, writes };
}

test("pairwise v2 cursor ignores a larger cursor from the retired UUID Inbox", async () => {
  const { context, reads } = cursorContext({
    inbox_cursor: { key: "inbox_cursor", recipient_seq: "335" },
    "supabase_inbox_cursor:67a312fc-d135-40f6-9b6c-b958c373e86b": { recipient_seq: "335" }
  });
  const fn = extractFunction(storeSource, "getPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\ngetPairwiseInboxCursor()`, context);
  assert.equal(result, "0");
  assert.deepEqual(reads, ["pairwise_v2_inbox_cursor"]);
});

test("pairwise v2 cursor commits only to its own versioned key", async () => {
  const { context, records, writes } = cursorContext({
    inbox_cursor: { key: "inbox_cursor", recipient_seq: "335" }
  });
  const fn = extractFunction(storeSource, "setPairwiseInboxCursor");
  const result = await vm.runInNewContext(`${fn}\nsetPairwiseInboxCursor("1")`, context);
  assert.equal(result, "1");
  assert.equal(records.get("inbox_cursor").recipient_seq, "335");
  assert.equal(records.get("pairwise_v2_inbox_cursor").recipient_seq, "1");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, "pairwise_v2_inbox_cursor");
  assert.equal(writes[0].recipient_seq, "1");
});

test("legacy UUID Inbox cursor is not copied into pairwise_meta during contact migration", () => {
  assert.doesNotMatch(storeSource, /metaByKey\.get\("supabase_inbox_cursor:"\s*\+\s*localUserId\.toLowerCase\(\)\)/);
  assert.match(storeSource, /pairwise_v2_inbox_cursor/);
});

test("SharedWorker reports the actual pairwise v2 cursor and uses cache-busted cursor code", () => {
  assert.match(runtime, /const cursor = await getPairwiseInboxCursor\(\)/);
  assert.doesNotMatch(runtime, /async function readCursor\(\)/);
  assert.match(runtime, /local-store\.js\?v=51/);
  assert.match(runtime, /pairwise-inbox-client-v2\.mjs\?v=10/);
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=75/);
  assert.match(app, /local-store\.js\?v=51/);
  assert.match(app, /getPairwiseInboxCursor\(\)/);
  assert.doesNotMatch(app, /getSupabaseInboxCursor/);
  assert.match(bootstrap, /app\.js\?v=397/);
  assert.match(html, /bootstrap\.js\?v=53/);
});

function processorHarness({ incoming = "143" } = {}) {
  let cursor = "0";
  let incomingSequence = incoming;
  const saved = [];
  const quarantined = [];
  const contact = { contact_surrogate: "a".repeat(64), shared_secret: "A".repeat(43), local_is_canonical_a: true };
  const row = {
    message_id: "549",
    recipient_seq: "1",
    sender_surrogate: contact.contact_surrogate,
    sender_seq: "144",
    created_at: "2026-12-20T22:48:14.441Z",
    message: { type: "text", body: { message_id: "chat-144", text: "Привет" } }
  };
  const processor = createPairwiseSharedWorkerInboxProcessor({
    fetchInbox: async (_contacts, after) => {
      assert.equal(after, "0");
      return [row];
    },
    listContacts: async () => [contact],
    readCursor: async () => cursor,
    writeCursor: async value => { cursor = String(value); },
    readIncomingSequence: async () => incomingSequence,
    advanceIncomingSequence: async (_surrogate, value) => {
      if (BigInt(value) !== BigInt(incomingSequence) + 1n) return false;
      incomingSequence = String(value);
      return true;
    },
    persistConversationEvent: async event => { saved.push(event); },
    updateDelivery: async () => {},
    quarantine: async (_row, reason) => { quarantined.push(reason); }
  });
  return { processor, saved, quarantined, get cursor() { return cursor; }, get incomingSequence() { return incomingSequence; } };
}

test("reset cursor recovers the first new message even when sender_seq is already high", async () => {
  const h = processorHarness({ incoming: "143" });
  const result = await h.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 1);
  assert.equal(h.cursor, "1");
  assert.equal(h.incomingSequence, "144");
  assert.equal(h.saved.length, 1);
  assert.equal(h.saved[0].text, "Привет");
  assert.deepEqual(h.quarantined, []);
});

test("reset cursor safely replays a row already committed by sender sequence", async () => {
  const h = processorHarness({ incoming: "144" });
  const result = await h.processor.drain();
  assert.equal(result.status, "ok");
  assert.equal(result.processed, 0);
  assert.equal(h.cursor, "1");
  assert.equal(h.saved.length, 0);
  assert.deepEqual(h.quarantined, []);
});
