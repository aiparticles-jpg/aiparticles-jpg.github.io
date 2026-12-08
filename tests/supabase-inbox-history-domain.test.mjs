import test from "node:test";
import assert from "node:assert/strict";
import { processSupabaseHistoricalKeyRecovery } from "../js/supabase-inbox-history-domain.mjs";

const peer = "11111111-1111-4111-8111-111111111111";
const local = "22222222-2222-4222-8222-222222222222";
const secret = "a".repeat(43);
const payload = { from: peer, to: local, recovery_id: "33333333-3333-4333-8333-333333333333", shared_secret: secret, fingerprint: "0123456789abcdef", created_at: 1000 };
function setup(overrides = {}) {
  const contact = { user_id: peer, invitation_id: "b".repeat(43), previous_secret: "c".repeat(43), historical_secrets: [] };
  const calls = [];
  return {
    contact, calls,
    deps: {
      peer, localUserId: local, payload,
      getContact: async id => { calls.push(["getContact", id]); return contact; },
      verifyGrant: async () => ({ ok: true }),
      fingerprintSecret: async () => payload.fingerprint,
      updateContact: async (id, patch) => { calls.push(["updateContact", id, patch]); Object.assign(contact, patch); },
      now: () => 2000,
      ...overrides
    }
  };
}
test("accepts a verified historical key without replacing active key", async () => {
  const { deps, contact, calls } = setup();
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.accepted, true);
  assert.equal(contact.invitation_id, "b".repeat(43));
  assert.equal(contact.historical_secrets[0].secret, secret);
  assert.equal(calls.filter(x => x[0] === "updateContact").length, 1);
});
test("rejects an invalid payload before grant or storage", async () => {
  const { deps, calls } = setup({ payload: { ...payload, to: peer } });
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.code, "INVALID_PAYLOAD");
  assert.equal(calls.length, 0);
});
test("rejects grant before calculating fingerprint", async () => {
  let fingerprintCalled = false;
  const { deps, calls } = setup({ verifyGrant: async () => ({ ok: false, code: "NO_GRANT" }), fingerprintSecret: async () => { fingerprintCalled = true; return payload.fingerprint; } });
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.code, "GRANT_REJECTED");
  assert.equal(fingerprintCalled, false);
  assert.equal(calls.length, 0);
});
test("rejects fingerprint mismatch without writing", async () => {
  const { deps, calls } = setup({ fingerprintSecret: async () => "ffffffffffffffff" });
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.code, "FINGERPRINT_MISMATCH");
  assert.equal(calls.some(x => x[0] === "updateContact"), false);
});
test("treats an already stored key as idempotent", async () => {
  const { deps, contact, calls } = setup();
  contact.historical_secrets = [{ secret, fingerprint: payload.fingerprint, recovery_id: payload.recovery_id, received_at: 1000 }];
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.accepted, true);
  assert.equal(result.duplicate, true);
  assert.equal(calls.some(x => x[0] === "updateContact"), false);
});
test("rejects missing contact", async () => {
  const { deps } = setup({ getContact: async () => null });
  const result = await processSupabaseHistoricalKeyRecovery(deps);
  assert.equal(result.code, "CONTACT_NOT_FOUND");
});
