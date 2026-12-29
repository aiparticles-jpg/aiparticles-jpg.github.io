import test from "node:test";
import assert from "node:assert/strict";
import { loginOneSignalIdentity } from "../js/onesignal-identity.mjs";

test("OneSignal external identity is bound to the Supabase Auth UUID", async () => {
  const calls = [];
  const sdk = { login: async id => { calls.push(id); } };
  const id = "67A312FC-D135-40F6-9B6C-B958C373E86B";
  assert.equal(await loginOneSignalIdentity(sdk, id), id.toLowerCase());
  assert.deepEqual(calls, [id.toLowerCase()]);
});

test("invalid or missing Supabase identity never reaches OneSignal.login", async () => {
  let called = false;
  const sdk = { login: async () => { called = true; } };
  for (const id of [null, "", "not-a-uuid", "a".repeat(64)]) {
    await assert.rejects(loginOneSignalIdentity(sdk, id), TypeError);
  }
  assert.equal(called, false);
});

test("missing SDK login capability fails closed", async () => {
  await assert.rejects(loginOneSignalIdentity({}, "67a312fc-d135-40f6-9b6c-b958c373e86b"), /login\(\) is unavailable/);
});
