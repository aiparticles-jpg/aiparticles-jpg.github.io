import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");

function readTypes(match, description) {
  assert.ok(match, `SharedWorker runtime must declare ${description}`);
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
