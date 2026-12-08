import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectSupabaseSenderSequence,
  shouldPageAdvanceSupabaseSenderSequence
} from "../js/supabase-inbox-sequence-domain.mjs";

test("classifies next sender sequence without mutating stored state", () => {
  const state = { incoming: "8", outgoing: "13" };
  assert.deepEqual(inspectSupabaseSenderSequence(state, "9"), {
    incoming: "8", outgoing: "13", status: "next", expected: "9"
  });
  assert.deepEqual(state, { incoming: "8", outgoing: "13" });
});
test("classifies duplicate and gap sender sequences", () => {
  assert.equal(inspectSupabaseSenderSequence({ incoming: "8" }, "8").status, "duplicate");
  assert.equal(inspectSupabaseSenderSequence({ incoming: "8" }, "10").status, "gap");
});
test("rejects malformed sender sequence values", () => {
  assert.throws(() => inspectSupabaseSenderSequence({ incoming: "x" }, "1"), TypeError);
  assert.throws(() => inspectSupabaseSenderSequence({ incoming: "0" }, "0"), TypeError);
});

test("page leaves sender sequence ownership to an active SharedWorker resolution", () => {
  assert.equal(shouldPageAdvanceSupabaseSenderSequence({
    sharedWorkerActive: true, workerResolution: { contactFound: true, message: { type: "text" } }
  }), false);
  assert.equal(shouldPageAdvanceSupabaseSenderSequence({
    sharedWorkerActive: false, workerResolution: { contactFound: true, message: { type: "text" } }
  }), true);
  assert.equal(shouldPageAdvanceSupabaseSenderSequence({
    sharedWorkerActive: true, workerResolution: null
  }), true);
});
