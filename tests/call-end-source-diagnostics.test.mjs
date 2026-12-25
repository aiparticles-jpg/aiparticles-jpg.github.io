import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("every call termination records its initiating source", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.match(app, /async function hangup\(\{[^}]*reason\s*=\s*"unknown"/);
  assert.match(app, /\[call-end\] source=/);
  assert.match(app, /els\.hangup\.addEventListener\("click",\s*\(\)\s*=>\s*hangup\(\{\s*reason:\s*"user-button"/);
  assert.match(app, /reason:\s*"pairwise-no-answer"/);
  assert.match(app, /reason:\s*"ice-failed"/);
  assert.match(app, /reason:\s*"connection-disconnected-timeout"/);
  assert.match(app, /reason:\s*"remote-p2p-hangup"/);
});


test("pre-answer outgoing cancellation uses the pairwise call protocol", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.match(app, /const type=pairwiseCall\.role==="outgoing"&&!state\.peerPresent\?"call_cancel"/);
  assert.match(app, /pairwiseCall\.transport\?\.sendControl\(type,/);
  assert.doesNotMatch(app, /const pushEvent=type==="call_reject"\?"call_ignored":"call_ended"/);
  assert.doesNotMatch(app, /sendPairwisePush\(pairwiseCall\.contact/);
  assert.match(app, /message\.messageType==="call_cancel"[\s\S]*?queuePairwiseCallPush\(contact,"call_cancelled",message\.callId/);
  assert.doesNotMatch(app, /state\.secure|cancelCall\(\)/);
});
