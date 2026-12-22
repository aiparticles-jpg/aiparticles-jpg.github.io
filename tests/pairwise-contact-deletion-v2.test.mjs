import test from "node:test";
import assert from "node:assert/strict";
import { deletePairwiseContactV2 } from "../js/pairwise-identity-client.mjs";

const surrogate = "0123456789abcdef";

test("pair deletion calls the server RPC and accepts only a generic success result", async () => {
  const calls = [];
  const supabase = { async rpc(name, args) { calls.push({ name, args }); return { data: true, error: null }; } };
  assert.equal(await deletePairwiseContactV2(supabase, surrogate), true);
  assert.deepEqual(calls, [{ name: "delete_pairwise_contact_v1", args: { p_contact_surrogate: surrogate } }]);
});

test("invalid local identifiers are rejected before contacting Supabase", async () => {
  let called = false;
  await assert.rejects(deletePairwiseContactV2({ async rpc() { called = true; } }, "invalid"),
    /invalid_pairwise_contact_surrogate/);
  assert.equal(called, false);
});

test("server errors and unconfirmed results are never reported as successful deletion", async () => {
  const failure = new Error("network unavailable");
  await assert.rejects(deletePairwiseContactV2({ async rpc() { return { data: null, error: failure }; } }, surrogate),
    error => error === failure);
  await assert.rejects(deletePairwiseContactV2({ async rpc() { return { data: false, error: null }; } }, surrogate),
    /pairwise_contact_delete_not_confirmed/);
});
