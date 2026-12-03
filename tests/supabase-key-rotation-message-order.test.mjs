import test from "node:test";
import assert from "node:assert/strict";
import { createHistoricalSecretRecovery, createPendingKeyPromotion } from "../js/supabase-key-rotation.mjs";

// Symbolic 43-character test secrets. The fingerprint labels below refer to\n// the observed device snapshot; they are not hashes of these placeholders.\nconst keyA = "A".repeat(43);
const keyB = "B".repeat(43);
const keyC = "C".repeat(43);
const rotationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const oldTimestamp = Date.parse("2026-11-28T10:28:00.936Z");
const chromeRotationTimestamp = Date.parse("2026-12-03T16:19:54.470Z");

function initialStates() {
  return {
    chrome: {
      invitation_id: keyA,
      shared_secret_created_at: oldTimestamp,
      pending_secret: keyC,
      pending_rotation_id: rotationId,
      rotation_response_id: rotationId,
      historical_secrets: []
    },
    firefox: {
      invitation_id: keyC,
      shared_secret_created_at: oldTimestamp,
      previous_secret: keyB,
      previous_secret_at: oldTimestamp,
      historical_secrets: []
    }
  };
}

function apply(state, event) {
  if (event === "chrome-promotes-C") {
    const patch = createPendingKeyPromotion(state.chrome, chromeRotationTimestamp);
    assert.ok(patch, "Chrome promotion should be accepted");
    state.chrome = { ...state.chrome, ...patch };
  } else if (event === "chrome-recovers-B") {
    const patch = createHistoricalSecretRecovery(state.chrome, {
      secret: keyB, fingerprint: "e3dee4c64bc1fe39",
      recoveryId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      now: chromeRotationTimestamp + 10
    });
    if (patch) state.chrome = { ...state.chrome, ...patch };
  } else if (event === "firefox-recovers-A") {
    const patch = createHistoricalSecretRecovery(state.firefox, {
      secret: keyA, fingerprint: "dd9c7dcd0e1ff1df",
      recoveryId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now: chromeRotationTimestamp + 20
    });
    if (patch) state.firefox = { ...state.firefox, ...patch };
  } else {
    throw new Error(`Unknown event: ${event}`);
  }
}

function permutations(items) {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations(items.filter((_, i) => i !== index)).map(rest => [item, ...rest])
  );
}

function summary(contact) {
  return {
    current: contact.invitation_id === keyC ? "71bd3e1df5a0e53d" : null,
    previous: contact.previous_secret === keyA ? "dd9c7dcd0e1ff1df"
      : contact.previous_secret === keyB ? "e3dee4c64bc1fe39" : null,
    historical: contact.historical_secrets.map(item => item.fingerprint).sort()
  };
}

const expectedChrome = {
  current: "71bd3e1df5a0e53d",
  previous: "dd9c7dcd0e1ff1df",
  historical: ["e3dee4c64bc1fe39"]
};
const expectedFirefox = {
  current: "71bd3e1df5a0e53d",
  previous: "e3dee4c64bc1fe39",
  historical: ["dd9c7dcd0e1ff1df"]
};

test("one-sided promotion plus authenticated recovery reproduces both observed snapshots", () => {
  const state = initialStates();
  apply(state, "chrome-promotes-C");
  apply(state, "chrome-recovers-B");
  apply(state, "firefox-recovers-A");

  assert.deepEqual(summary(state.chrome), expectedChrome);
  assert.deepEqual(summary(state.firefox), expectedFirefox);
  assert.equal(state.chrome.shared_secret_created_at, chromeRotationTimestamp);
  assert.equal(state.chrome.previous_secret_at, chromeRotationTimestamp);
  assert.equal(state.firefox.shared_secret_created_at, oldTimestamp);
  assert.equal(state.firefox.previous_secret_at, oldTimestamp);
});

test("all six delivery orders of promotion and independent recoveries preserve the observed result", () => {
  const events = ["chrome-promotes-C", "chrome-recovers-B", "firefox-recovers-A"];
  for (const order of permutations(events)) {
    const state = initialStates();
    for (const event of order) apply(state, event);
    assert.deepEqual(summary(state.chrome), expectedChrome, order.join(" -> "));
    assert.deepEqual(summary(state.firefox), expectedFirefox, order.join(" -> "));
  }
});

test("duplicate historical recovery is idempotent", () => {
  const state = initialStates();
  apply(state, "chrome-promotes-C");
  apply(state, "chrome-recovers-B");
  apply(state, "chrome-recovers-B");
  apply(state, "firefox-recovers-A");
  apply(state, "firefox-recovers-A");
  assert.equal(state.chrome.historical_secrets.length, 1);
  assert.equal(state.firefox.historical_secrets.length, 1);
  assert.deepEqual(summary(state.chrome), expectedChrome);
  assert.deepEqual(summary(state.firefox), expectedFirefox);
});

test("promotion is blocked if previous_secret is already occupied", () => {
  const state = initialStates();
  state.chrome.previous_secret = keyB;
  assert.equal(createPendingKeyPromotion(state.chrome, chromeRotationTimestamp), null);
});
