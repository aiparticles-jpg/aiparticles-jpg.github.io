// This assertion covers the active pairwise UI; legacy UUID call paths are intentionally excluded.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");

test("outgoing and incoming call UI routes only through pairwise v2 contacts",()=>{
 assert.match(app,/const selectedPeer=isPairwiseUiPeer\(els\.peer\.value\)/);
 assert.match(app,/state\.callPeer=isPairwiseUiPeer\(peerId\)\?peerId:""/);
 const connect=app.slice(app.indexOf("async function connect()"),app.indexOf("async function hangup"));
 assert.match(connect,/resolvePairwiseUiContact\(els\.peer\.value\)/);
 assert.doesNotMatch(connect,/SupabaseSecureSignaling|createSecureSignaling|state\.secure/);
 assert.match(app,/sendSignal:payload=>\{if\(!state\.pairwiseCall\?\.transport\)/);
});

test("microphone recovery supports active pairwise calls without a legacy secure session",()=>{
 assert.match(app,/state\.hangingUp\|\|!state\.peerPresent\|\|!state\.pairwiseCall\|\|!webrtc/);
});


test("busy rejection reuses the call-screen status and exits after the busy cadence",()=>{
 const handler=app.slice(app.indexOf('const busy=message.action==="reject"'),app.indexOf('let incomingCallReconciliation'));
 assert.match(handler,/if\(busy\)\{[\s\S]*?els\.callScreenStatus\.textContent="Занято"/);
 assert.match(handler,/startRinging\("busy"\)/);
 assert.match(handler,/state\.outgoingCallExpiresAt=null/);
 assert.doesNotMatch(handler,/showAppNotice|appNotice/);
 const busyTone=app.slice(app.indexOf('if(kind==="busy")'),app.indexOf('try{\n  const AudioContextClass',app.indexOf('if(kind==="busy")')));
 assert.match(busyTone,/scheduleRingTone\(425,now,0\.48/);
 assert.match(busyTone,/pulses>=5/);
 assert.match(busyTone,/hangup\(\{notifyPeer:false,remote:true,reason:"pairwise-busy-feedback-complete"\}\)/);
 assert.match(busyTone,/if\(state\.ringingKind==="busy"\)/);
 assert.match(app,/async function hangup\(/);
 assert.doesNotMatch(app,/keepRingContext/);
 assert.doesNotMatch(app,/app-notice\{/);
});
