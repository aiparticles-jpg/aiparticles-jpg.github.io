import test from "node:test";
import assert from "node:assert/strict";
import { createInboxRecoveryRetryScheduler } from "../js/supabase-inbox-recovery-retry.mjs";
import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");

test("recovery retry scheduler coalesces repeated schedules and retries through the serialized queue", async () => {
  const timers = [];
  const calls = [];
  const scheduler = createInboxRecoveryRetryScheduler({
    setTimer: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimer: timer => { timer.cancelled = true; },
    enqueue: async task => { calls.push("enqueue"); return task(); },
    recover: async () => { calls.push("recover"); },
    delayMs: 5000
  });
  assert.equal(scheduler.schedule(), true);
  assert.equal(scheduler.schedule(), false);
  assert.equal(scheduler.scheduled, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 5000);
  timers[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["enqueue", "recover"]);
  assert.equal(scheduler.scheduled, false);
});

test("recovery retry scheduler can cancel a pending retry", () => {
  let cleared = null;
  const scheduler = createInboxRecoveryRetryScheduler({
    setTimer: () => "timer-id",
    clearTimer: id => { cleared = id; },
    enqueue: async task => task(),
    recover: async () => {}
  });
  assert.equal(scheduler.schedule(), true);
  assert.equal(scheduler.cancel(), true);
  assert.equal(cleared, "timer-id");
  assert.equal(scheduler.scheduled, false);
});

test("SharedWorker wires retry to durable pairwise Inbox and outbox recovery", () => {
  assert.match(runtime, /createInboxRecoveryRetryScheduler/);
  assert.match(runtime, /recoverPairwiseInbox\("retry"\)/);
  assert.match(runtime, /retryPairwiseOutboxes\(\)/);
  assert.match(runtime, /function scheduleRecoveryRetry\(\)\s*\{\s*recoveryRetryScheduler\.schedule\(\)/);
});

test("page creates the current pairwise v2 SharedWorker runtime", () => {
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=\d+/);
  assert.match(runtime, /pairwise-inbox-client-v2\.mjs\?v=23/);
  assert.match(runtime, /pairwise-sharedworker-inbox-v2.mjs\?v=\d+/);
  assert.match(runtime, /supabase-inbox-recovery-retry\.mjs/);
  assert.match(runtime, /const DB_VERSION = 1/);
});
