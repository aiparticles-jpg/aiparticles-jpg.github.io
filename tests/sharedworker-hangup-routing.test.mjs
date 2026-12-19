import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chooseInboxProcessorPort } from "../js/sharedworker-tab-routing.mjs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");

function readTypes(match, description) {
  assert.ok(match, "SharedWorker runtime must declare " + description);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
}

test("SharedWorker accepts hangup in the signaling-shape allowlist", () => {
  const match = runtime.match(/const signalingTypes\s*=\s*\[([^\]]+)\]/);
  const types = readTypes(match, "the signaling-shape allowlist");
  assert.ok(types.includes("hangup"), "hangup must not be quarantined as unknown_message_type");
});

test("SharedWorker routes hangup through the authenticated signaling processor", () => {
  const match = runtime.match(/!\[([^\]]+)\]\.includes\(message\?\.type\)/);
  const types = readTypes(match, "the signaling processor allowlist");
  assert.ok(types.includes("hangup"), "hangup must pass processSignalingInboxRecord type validation");
});

test("SharedWorker authenticates and sequence-checks hangup before page delivery", () => {
  const checks = [...runtime.matchAll(/\[([^\]]+)\]\.includes\(resolution\.message\.type\)/g)].filter((match) => match[1].includes("\"hello\""));
  assert.equal(checks.length, 2, "both signaling verification and sender-sequence checks must remain present");
  for (const [index, match] of checks.entries()) {
    const types = readTypes(match, "signaling processing check " + (index + 1));
    assert.ok(types.includes("hangup"), "hangup must pass signaling processing check " + (index + 1));
  }
});

test("page processor accepts authenticated hangup handoff from SharedWorker", () => {
  const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const match = app.match(/workerSignalingVerified===true\)\{[\s\S]*?!resolution\?\.contactFound\|\|!message\|\|!\[([^\]]+)\]\.includes\(message\.type\)/);
  assert.ok(match, "page processor must validate the decrypted SharedWorker signaling event");
  const types = readTypes(match, "the page processor signaling allowlist");
  assert.ok(types.includes("hangup"), "hangup must reach handleSupabaseEnvelope instead of throwing before page ACK");
});

test("bootstrap cache-busts the updated page processor module", () => {
  const bootstrap = readFileSync(new URL("../js/bootstrap.js", import.meta.url), "utf8");
  assert.equal((bootstrap.match(/import\("\.\/app\.js\?v=383"\)/g) || []).length, 2);
});
test("index cache-busts bootstrap after its app import changes", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.includes("bootstrap.js?v=39"));
  assert.ok(!html.includes("bootstrap.js?v=31"));
});

test("active visible tab becomes the durable Inbox processor", () => {
  const first = {}, second = {};
  const activity = new Map([
    [first, { visible: true, focused: false, updatedAt: 10 }],
    [second, { visible: true, focused: true, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([first, second], activity, first), second);
});

test("most recently focused tab wins and different contacts remain independent", () => {
  const first = {}, second = {};
  const activity = new Map([
    [first, { visible: true, focused: true, updatedAt: 10 }],
    [second, { visible: true, focused: true, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([first, second], activity, first), second);
});

test("visible tab is fallback when focus is unavailable", () => {
  const hidden = {}, visible = {};
  const activity = new Map([
    [hidden, { visible: false, focused: false, updatedAt: 20 }],
    [visible, { visible: true, focused: false, updatedAt: 10 }]
  ]);
  assert.equal(chooseInboxProcessorPort([hidden, visible], activity, hidden), visible);
});

test("all-hidden state keeps a connected processor and no-tabs state returns null", () => {
  const first = {}, second = {};
  const activity = new Map([
    [first, { visible: false, focused: false, updatedAt: 10 }],
    [second, { visible: false, focused: false, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([first, second], activity, first), first);
  assert.equal(chooseInboxProcessorPort([], activity, null), null);
});
