import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");

test("push notification delivery and clicks do not request a durable Inbox read", () => {
  assert.doesNotMatch(app, /requestSupabaseInboxRecovery/);
  assert.doesNotMatch(app, /type:\s*"RECOVER"/);
  assert.match(app, /VL_PUSH_EVENTS/);
  assert.match(app, /VL_PUSH_RECEIVED/);
  assert.match(app, /openChatFromNotification/);
});

test("visibility, pageshow and online events do not request a durable Inbox read", () => {
  assert.doesNotMatch(app, /visibilitychange[\s\S]{0,800}RECOVER/);
  assert.doesNotMatch(app, /pageshow[\s\S]{0,800}RECOVER/);
  assert.doesNotMatch(app, /addEventListener\(["']online["'][\s\S]{0,300}RECOVER/);
});
