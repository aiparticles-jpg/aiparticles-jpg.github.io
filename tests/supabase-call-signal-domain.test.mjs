import test from "node:test";
import assert from "node:assert/strict";
import { resolveCrossedCallArbitration } from "../js/supabase-call-signal-domain.mjs";

test("the lexicographically smaller user keeps its outgoing attempt", () => {
  assert.equal(resolveCrossedCallArbitration("10000000-0000-0000-0000-000000000000", "20000000-0000-0000-0000-000000000000"), "keep_outgoing");
});

test("the lexicographically larger user yields to the incoming attempt", () => {
  assert.equal(resolveCrossedCallArbitration("20000000-0000-0000-0000-000000000000", "10000000-0000-0000-0000-000000000000"), "yield_to_incoming");
});

test("identical or missing identities are rejected", () => {
  assert.throws(() => resolveCrossedCallArbitration("same", "same"), TypeError);
  assert.throws(() => resolveCrossedCallArbitration("", "peer"), TypeError);
});
