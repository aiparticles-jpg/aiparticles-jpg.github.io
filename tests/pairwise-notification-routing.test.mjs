import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../OneSignalSDKWorker.js", import.meta.url), "utf8");
const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

test("Service Worker puts pairwise sender surrogate into new-message click URL", () => {
  assert.match(worker, /data\.event==="new_message"&&\(vlIsContactUserId\(data\.sender_id\)\|\|vlIsPairwiseSurrogate\(data\.sender_id\)\)/);
  assert.match(worker, /targetUrl\.searchParams\.set\("openChat",data\.sender_id\)/);
});

test("app resolves a pairwise sender surrogate to the local pairwise UI key", () => {
  assert.match(app, /async function openChatFromNotification\(senderId\)\{\s*if\(typeof senderId==="string"&&\/\^\[0-9a-f\]\{64\}\$\/.test\(senderId\)\)senderId=pairwiseUiPeerId\(senderId\)/);
  assert.match(app, /const pairwise=isPairwiseUiPeer\(senderId\)/);
  assert.match(app, /node\.dataset\.peer===senderId/);
});
