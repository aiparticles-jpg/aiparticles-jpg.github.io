import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const worker = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const serviceWorker = readFileSync(new URL("../OneSignalSDKWorker.js", import.meta.url), "utf8");

test("incoming call UI is restored from the latest SharedWorker call state on activation", () => {
  assert.match(worker, /"GET_PAIRWISE_CALL_STATE"/);
  assert.match(worker, /data\.type === "GET_PAIRWISE_CALL_STATE"/);
  assert.match(worker, /getPairwiseCallState\(contactSurrogate\)/);
  assert.match(worker, /acknowledgement\.type === "call_cancel"/);
  assert.match(app, /message\.messageType==="call_cancel"/);
  assert.match(app, /queuePairwiseCallPush\(contact,"call_cancelled",message\.callId/);
  assert.match(app, /pairwiseOutboxNotificationQueue=pairwiseOutboxNotificationQueue\.then\(async\(\)=>/);
  assert.match(app, /async function requestPairwiseCallStateFromWorker\(contactSurrogate\)/);
  assert.match(app, /async function reconcileIncomingPairwiseCall\(reason\)/);
  assert.match(app, /const callState=callStateResult\?\.state\|\|null/);
  assert.match(app, /isRestorableIncomingCallState\(callState,Date\.now\(\)\)/);
  assert.match(app, /isRestorableIncomingCallState\(callState,Date\.now\(\)\)/);
  assert.match(app, /reconcileIncomingPairwiseCall\("visibilitychange"\)/);
  assert.match(app, /reconcileIncomingPairwiseCall\("pageshow"\)/);
  assert.match(app, /reconcileIncomingPairwiseCall\("focus"\)/);
  assert.match(app, /notificationEvent==="incoming_call"&&document\.visibilityState==="visible"[\s\S]*?reconcileIncomingPairwiseCall\("notification-click"\)/);
});

test("call cancellation push silently closes only the matching incoming-call notification", () => {
  const branch = serviceWorker.match(/if\(data\.event==="call_cancelled"\)\{[\s\S]*?\n   \}/)?.[0];
  assert.ok(branch, "call_cancelled control branch must exist");
  assert.match(branch, /getNotifications\(\{tag\}\)/);
  assert.match(branch, /notification\.data\?\.call_id===data\.call_id/);
  assert.match(branch, /notification\.close\(\)/);
  assert.doesNotMatch(branch, /showNotification/);
});
