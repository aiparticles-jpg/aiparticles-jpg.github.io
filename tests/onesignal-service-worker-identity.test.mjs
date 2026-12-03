import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../OneSignalSDKWorker.js", import.meta.url), "utf8");
const helper = source.match(/function vlIsContactUserId\\(value\\)\\s*\\{[\\s\\S]*?\\n\\}/)?.[0];
assert.ok(helper, "Service Worker must define the shared contact UUID validator");
const isContactUserId = vm.runInNewContext("(" + helper + ")");

test("contact identity validator accepts Supabase Auth UUIDs", () => {
  assert.equal(isContactUserId("67a312fc-d135-40f6-9b6c-b958c373e86b"), true);
  assert.equal(isContactUserId("31ebe68c-faa7-4c2e-8363-5003c1556b97"), true);
});

test("contact identity validator rejects legacy hashes and malformed IDs", () => {
  assert.equal(isContactUserId("a".repeat(64)), false);
  assert.equal(isContactUserId("67a312fc-d135-40f6-9b6c-b958c373e86"), false);
  assert.equal(isContactUserId("not-a-user-id"), false);
  assert.equal(isContactUserId(null), false);
});

test("push name lookup and notification click both use the same UUID validator", () => {
  assert.match(source, /async function vlFindContactName\\(userId\\)\\s*\\{\\s*if\\(!vlIsContactUserId\\(userId\\)\\)return ""/);
  assert.match(source, /data\\.event==="new_message"&&vlIsContactUserId\\(data\\.sender_id\\)/);
});
