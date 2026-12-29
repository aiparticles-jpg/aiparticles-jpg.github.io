import test from "node:test";
import assert from "node:assert/strict";
import { acquirePairwiseCallTabLock } from "../js/pairwise-call-lock-v2.mjs";

const surrogate = "a".repeat(16);

test("acquires an exclusive contact-scoped lock and releases it", async () => {
  let held = false;
  let requestedName = "";
  const locks = {
    async request(name, options, callback) {
      requestedName = name;
      assert.deepEqual(options, { mode: "exclusive", ifAvailable: true });
      if (held) return callback(null);
      held = true;
      try { return await callback({ name }); }
      finally { held = false; }
    }
  };
  const lease = await acquirePairwiseCallTabLock(surrogate, { locks, isVisible: () => true });
  assert.equal(lease.name, "voicelink-pairwise-call:" + surrogate);
  assert.equal(requestedName, lease.name);
  lease.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(held, false);
});

test("does not let a hidden tab acquire a lock", async () => {
  let calls = 0;
  const locks = { request() { calls++; } };
  const lease = await acquirePairwiseCallTabLock(surrogate, { locks, isVisible: () => false });
  assert.equal(lease, null);
  assert.equal(calls, 0);
});

test("returns null when another tab owns the contact lock", async () => {
  const locks = { async request(_name, _options, callback) { return callback(null); } };
  const lease = await acquirePairwiseCallTabLock(surrogate, { locks, isVisible: () => true });
  assert.equal(lease, null);
});

test("rejects malformed surrogates and missing Web Locks support", async () => {
  await assert.rejects(acquirePairwiseCallTabLock("uuid", { locks: { request() {} } }), /surrogate/);
  await assert.rejects(acquirePairwiseCallTabLock("a".repeat(64), { locks: { request() {} } }), /surrogate/);
  await assert.rejects(acquirePairwiseCallTabLock(surrogate, { locks: null }), /Web Locks/);
});
