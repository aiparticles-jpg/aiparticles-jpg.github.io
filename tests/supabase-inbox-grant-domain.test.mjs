import test from "node:test";
import assert from "node:assert/strict";
import { resolveSupabaseInboxSenderGrant } from "../js/supabase-inbox-grant-domain.mjs";

const me = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const grantId = "A".repeat(43);
const payload = { from: peer, to: me, grant_id: grantId };

function deps(overrides = {}) {
  const calls = [];
  return {
    calls,
    args: {
      payload,
      localUserId: me,
      getPeerIdentity: async id => { calls.push(["identity", id]); return { user_id: id }; },
      resolveGrant: async (id, grant) => { calls.push(["grant", id, grant]); return { ok: true, code: "ACTIVE", grant_id: grant }; },
      onDebug: message => calls.push(["debug", message]),
      ...overrides
    }
  };
}

test("validates sender identity then resolves the locally issued active grant", async () => {
  const { args, calls } = deps();
  const result = await resolveSupabaseInboxSenderGrant(args);
  assert.equal(result.ok, true);
  assert.equal(result.code, "ACTIVE");
  assert.deepEqual(calls.slice(0, 2), [["identity", peer], ["grant", peer, grantId]]);
});

test("supports the legacy invitation_id wire field", async () => {
  const { args, calls } = deps({ payload: { from: peer, to: me, invitation_id: grantId } });
  assert.equal((await resolveSupabaseInboxSenderGrant(args)).ok, true);
  assert.equal(calls[1][2], grantId);
});

test("recovers a missing claimed grant only through the local unique-active-grant resolver", async () => {
  const { args, calls } = deps({
    payload: { from: peer, to: me },
    resolveGrant: async (id, claimed) => {
      calls.push(["grant", id, claimed]);
      return { ok: true, code: "GRANT_ID_RECOVERED_FROM_LOCAL_INVITATION", grant_id: grantId, source: "local_lookup" };
    }
  });
  const result = await resolveSupabaseInboxSenderGrant(args);
  assert.equal(result.ok, true);
  assert.equal(result.grant_id, grantId.slice(0, 12));
  assert.deepEqual(calls.slice(0, 2), [["identity", peer], ["grant", peer, null]]);
  assert.match(calls[2][1], /claimed_grant_id=missing/);
});

test("rejects missing claimed grants when local invitation lookup is ambiguous or inactive", async () => {
  for (const code of ["AMBIGUOUS_ACTIVE_GRANTS", "SENDER_NOT_ACTIVATED"]) {
    const { args, calls } = deps({
      payload: { from: peer, to: me },
      resolveGrant: async (id, claimed) => {
        calls.push(["grant", id, claimed]);
        return { ok: false, code };
      }
    });
    const result = await resolveSupabaseInboxSenderGrant(args);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.deepEqual(calls, [["identity", peer], ["grant", peer, null]]);
  }
});

test("rejects identity lookup failures", async () => {
  const { args } = deps({ getPeerIdentity: async () => { throw new Error("missing"); } });
  assert.equal((await resolveSupabaseInboxSenderGrant(args)).code, "IDENTITY_NOT_FOUND");
});

test("rejects inactive grants and reports lookup failures", async () => {
  const inactive = deps({ resolveGrant: async () => ({ ok: false, code: "GRANT_INACTIVE" }) });
  assert.equal((await resolveSupabaseInboxSenderGrant(inactive.args)).code, "GRANT_INACTIVE");
  const failed = deps({ resolveGrant: async () => { throw new Error("db unavailable"); } });
  assert.equal((await resolveSupabaseInboxSenderGrant(failed.args)).code, "INVITATION_CHECK_FAILED");
});

test("rejects a payload addressed to another identity before storage access", async () => {
  const { args, calls } = deps({ payload: { ...payload, to: peer } });
  const result = await resolveSupabaseInboxSenderGrant(args);
  assert.equal(result.code, "INVALID_SENDER_OR_RECIPIENT");
  assert.deepEqual(calls, []);
});
