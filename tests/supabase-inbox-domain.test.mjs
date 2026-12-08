import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectSupabaseInboxRecord,
  getSupabaseInboxKeyCandidates
} from "../js/supabase-inbox-domain.mjs";

const USER = "11111111-1111-4111-8111-111111111111";
const SENDER = "22222222-2222-4222-8222-222222222222";
const row = overrides => ({
  recipient_id: USER,
  sender_id: SENDER,
  created_at: "2026-12-08T10:00:00.000Z",
  recipient_seq: "11",
  ...overrides
});

test("accepts the next durable recipient sequence", () => {
  assert.deepEqual(
    inspectSupabaseInboxRecord(row(), { userId: USER, cursor: "10" }),
    { status: "ready", recipientSeq: "11" }
  );
});

test("rejects malformed or misaddressed Inbox rows", () => {
  for (const record of [
    null,
    row({ recipient_id: SENDER }),
    row({ sender_id: null }),
    row({ created_at: "not-a-date" }),
    row({ recipient_seq: "0" }),
    row({ recipient_seq: "-1" }),
    row({ recipient_seq: "1.5" }),
    row({ recipient_seq: "" })
  ]) {
    assert.equal(inspectSupabaseInboxRecord(record, { userId: USER, cursor: "10" }).status, "invalid");
  }
});

test("identifies already-processed rows without reprocessing", () => {
  assert.deepEqual(
    inspectSupabaseInboxRecord(row({ recipient_seq: "10" }), { userId: USER, cursor: "10" }),
    { status: "already_processed", recipientSeq: "10" }
  );
});

test("detects a recipient sequence gap without advancing it", () => {
  assert.deepEqual(
    inspectSupabaseInboxRecord(row({ recipient_seq: "12" }), { userId: USER, cursor: "10" }),
    { status: "gap", recipientSeq: "12", expected: "11" }
  );
});

test("replay bypasses cursor duplicate and gap checks but still validates the row", () => {
  assert.deepEqual(
    inspectSupabaseInboxRecord(row({ recipient_seq: "2" }), { userId: USER, cursor: "10", replay: true }),
    { status: "ready", recipientSeq: "2" }
  );
  assert.equal(
    inspectSupabaseInboxRecord(row({ recipient_seq: "0" }), { userId: USER, cursor: "10", replay: true }).status,
    "invalid"
  );
});

test("uses BigInt-safe recipient sequence comparisons", () => {
  const cursor = "900719925474099312345";
  const next = "900719925474099312346";
  assert.deepEqual(
    inspectSupabaseInboxRecord(row({ recipient_seq: next }), { userId: USER, cursor }),
    { status: "ready", recipientSeq: next }
  );
});

test("preserves current decryption key-slot order and slot identity", () => {
  assert.deepEqual(
    getSupabaseInboxKeyCandidates({
      pending_secret: "pending",
      invitation_id: "invitation",
      previous_secret: "previous",
      historical_secrets: [{ secret: "old-0" }, {}, { secret: "old-2" }]
    }),
    [
      ["pending_secret", "pending"],
      ["invitation_id", "invitation"],
      ["previous_secret", "previous"],
      ["historical_secret_0", "old-0"],
      ["historical_secret_2", "old-2"]
    ]
  );
});

test("omits empty key slots without changing the relative order of remaining slots", () => {
  assert.deepEqual(
    getSupabaseInboxKeyCandidates({ pending_secret: "", invitation_id: "invitation", previous_secret: null }),
    [["invitation_id", "invitation"]]
  );
});
