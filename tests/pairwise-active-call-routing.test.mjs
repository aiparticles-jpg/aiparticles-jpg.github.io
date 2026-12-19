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
