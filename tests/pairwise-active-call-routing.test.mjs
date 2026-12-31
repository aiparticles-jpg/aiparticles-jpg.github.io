// This assertion covers the active pairwise UI; legacy UUID call paths are intentionally excluded.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
const css=await readFile(new URL("../css/style.css",import.meta.url),"utf8");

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


test("a matching busy rejection shows a visible notice and plays a bounded busy cadence",()=>{
 assert.match(app,/if\(busy\)\{\s*showAppNotice\("Занято — собеседник уже разговаривает\.",false\);\s*startRinging\("busy"\);\s*\}/);
 const busyTone=app.slice(app.indexOf('if(kind==="busy")'),app.indexOf('try{\n  const AudioContextClass',app.indexOf('if(kind==="busy")')));
 assert.match(busyTone,/scheduleRingTone\(425,now,0\.48/);
 assert.match(busyTone,/pulses>=5/);
 assert.match(busyTone,/stopRinging\(\)/);
 assert.match(app,/els\.appNotice\.classList\.remove\("hidden"\)/);
 assert.match(css,/\.app-notice\{[\s\S]*?position:fixed[\s\S]*?z-index:900/);
 assert.match(app,/keepRingContext:busy/);
 assert.match(app,/stopOutgoingCall\(\{suspend:!keepRingContext\}\)/);
 assert.match(app,/stopRinging\(\{suspend:!keepRingContext\}\)/);
});
