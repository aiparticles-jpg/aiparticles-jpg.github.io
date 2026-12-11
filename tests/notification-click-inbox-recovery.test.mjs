import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");

test("opening a call notification triggers durable inbox recovery", () => {
  const match = app.match(/const notificationEvent=event\.data\.data\?\.event;([\s\S]*?)if\(event\.data\.data\?\.event==="new_message"\)/);
  assert.ok(match, "notification click handler must route call events before returning");
  assert.match(match[1], /\["incoming_call","call_answered","call_cancelled","call_ignored","call_ended"\]\.includes\(notificationEvent\)/);
  assert.match(match[1], /requestSupabaseInboxRecovery\("notificationclick: "\+notificationEvent\)/);
});
