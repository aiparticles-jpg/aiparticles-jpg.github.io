import test from "node:test";
import assert from "node:assert/strict";
import {
  createInboxRecoveryRetryScheduler,
  runInboxRecoveryPass
} from "../js/supabase-inbox-recovery-retry.mjs";

function fakeTimers() {
  let next=0;
  const tasks=new Map();
  return {
    tasks,
    setTimer(fn,delay){const id=++next;tasks.set(id,{fn,delay});return id;},
    clearTimer(id){tasks.delete(id);},
    fire(id){const item=tasks.get(id);assert.ok(item,"timer must exist");tasks.delete(id);item.fn();}
  };
}
test("recovery retry is deduplicated and runs through the serialized queue", async () => {
  const timers=fakeTimers(); const calls=[];
  const scheduler=createInboxRecoveryRetryScheduler({
    setTimer:timers.setTimer,clearTimer:timers.clearTimer,delayMs:5000,
    enqueue:task=>{calls.push("queued");return task();},
    recover:async()=>calls.push("recovered")
  });
  assert.equal(scheduler.schedule(),true);
  assert.equal(scheduler.schedule(),false);
  assert.equal(timers.tasks.size,1);
  assert.equal([...timers.tasks.values()][0].delay,5000);
  timers.fire(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,["queued","recovered"]);
  assert.equal(scheduler.scheduled,false);
});
test("failed recovery attempt reports error and permits a later retry", async () => {
  const timers=fakeTimers(); const errors=[]; let attempts=0;
  const scheduler=createInboxRecoveryRetryScheduler({
    setTimer:timers.setTimer,clearTimer:timers.clearTimer,
    enqueue:task=>task(),
    recover:async()=>{attempts++;if(attempts===1)throw new Error("processor unavailable");},
    onError:error=>errors.push(error.message)
  });
  scheduler.schedule(); timers.fire(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,["processor unavailable"]);
  assert.equal(scheduler.schedule(),true);
  timers.fire(2);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attempts,2);
  assert.deepEqual(errors,["processor unavailable"]);
});
test("recovery pass schedules retry on processor disconnect or ACK timeout and always finalizes", async () => {
  for (const reason of ["processor disconnected","ACK timeout"]) {
    let retries=0, finalized=0;
    await assert.rejects(runInboxRecoveryPass({
      run:async()=>{throw new Error(reason);},
      scheduleRetry:()=>retries++,
      onFinally:()=>finalized++
    }),new RegExp(reason));
    assert.equal(retries,1);
    assert.equal(finalized,1);
  }
});
test("successful recovery pass does not schedule a retry and still finalizes", async () => {
  let retries=0, finalized=0;
  const value=await runInboxRecoveryPass({
    run:async()=>"cursor:42",
    scheduleRetry:()=>retries++,
    onFinally:()=>finalized++
  });
  assert.equal(value,"cursor:42");
  assert.equal(retries,0);
  assert.equal(finalized,1);
});
test("timer cancellation prevents a stale recovery attempt", () => {
  const timers=fakeTimers(); let queued=0;
  const scheduler=createInboxRecoveryRetryScheduler({
    setTimer:timers.setTimer,clearTimer:timers.clearTimer,
    enqueue:task=>{queued++;return task();},recover:()=>{}
  });
  scheduler.schedule();
  assert.equal(scheduler.cancel(),true);
  assert.equal(scheduler.cancel(),false);
  assert.equal(timers.tasks.size,0);
  assert.equal(queued,0);
});

import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");

// Regression: active recovery retries the pairwise cursor and encrypted outbox only.
test("processor connection retry replays pairwise Inbox and outbox without legacy UUID recovery", () => {
  assert.match(runtime, /recover:\s*async\s*\(\)\s*=>\s*\{\s*await recoverPairwiseInbox\("retry"\);\s*void retryPairwiseOutboxes\(\)\.catch/s);
  assert.match(runtime, /void runPairwiseSenderHeadDiagnostics\(\)\.catch/s);
  assert.doesNotMatch(runtime, /recover:\s*async\s*\(\)\s*=>\s*\{\s*await recoverPairwiseInbox\("retry"\);\s*await retryPairwiseOutboxes\(\);/s);
  assert.doesNotMatch(runtime, /recover:\s*async\s*\(\)\s*=>\s*\{\s*await retryInboxQuarantine\(\);\s*await recoverRows\(\);\s*\}/s);
  assert.match(runtime, /scheduleRecoveryRetry\(\);\s*send\(port, "CONNECTED"/);
  assert.doesNotMatch(runtime, /processorPort|pendingProcessors/);
});
