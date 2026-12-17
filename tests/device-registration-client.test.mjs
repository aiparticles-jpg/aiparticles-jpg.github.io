"use strict";

(async () => {

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerDeviceWithAttestation } = await import("../js/device-registration-client.mjs");

const userId = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const subscriptionId = "31ebe68c-faa7-4c2e-8363-5003c1556b97";
const session = { access_token: "valid-access-token-for-test", user: { id: userId, is_anonymous: true } };

function mockSupabase(overrides = {}) {
  const calls = [];
  return {
    calls,
    auth: { getSession: async () => ({ data: { session }, error: null }) },
    rpc: async (...args) => {
      calls.push(args);
      return { data: { ok: true, registered: true }, error: null };
    },
    ...overrides
  };
}
function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

test("browser submits only subscription ID, then stores the signed attestation via authenticated RPC", async () => {
  const supabase = mockSupabase();
  const requests = [];
  const result = await registerDeviceWithAttestation({
    supabase,
    subscriptionId,
    backendUrl: "https://backend.test/",
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return response(200, { ok: true, attestation: "signed.payload.signature", issued_at: 1800000000000, expires_at: 1800000300000 });
    }
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://backend.test/v1/register-device");
  assert.equal(requests[0].options.headers.Authorization, "Bearer " + session.access_token);
  assert.deepEqual(JSON.parse(requests[0].options.body), { subscription_id: subscriptionId });
  assert.deepEqual(supabase.calls, [["register_device_attestation", { p_attestation: "signed.payload.signature" }]]);
  assert.equal(result.registered, true);
});

test("registration rejects missing, expired, or non-anonymous Supabase sessions", async () => {
  for (const invalidSession of [null, { ...session, access_token: "" }, { ...session, user: { ...session.user, is_anonymous: false } }]) {
    const supabase = mockSupabase({ auth: { getSession: async () => ({ data: { session: invalidSession }, error: null }) } });
    await assert.rejects(registerDeviceWithAttestation({ supabase, subscriptionId }), /анонимной Supabase session/);
  }
});

test("registration rejects invalid subscription IDs before network access", async () => {
  let calls = 0;
  await assert.rejects(registerDeviceWithAttestation({
    supabase: mockSupabase(),
    subscriptionId: "not-a-uuid",
    fetchImpl: async () => { calls++; }
  }), /Subscription ID is invalid/);
  assert.equal(calls, 0);
});

test("registration fails closed on backend errors and RPC rejection", async () => {
  await assert.rejects(registerDeviceWithAttestation({
    supabase: mockSupabase(),
    subscriptionId,
    fetchImpl: async () => response(403, { ok: false, error: "subscription_owner_mismatch" })
  }), /не связана/);
  const rejectedRpc = mockSupabase({ rpc: async () => ({ data: null, error: { message: "bad signature" } }) });
  await assert.rejects(registerDeviceWithAttestation({
    supabase: rejectedRpc,
    subscriptionId,
    fetchImpl: async () => response(200, { ok: true, attestation: "signed", issued_at: 1, expires_at: 2 })
  }), /Supabase отклонил/);
});

})();
