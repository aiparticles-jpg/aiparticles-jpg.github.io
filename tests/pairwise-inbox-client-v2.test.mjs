import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  submitPairwiseMessageV2,
  fetchPairwiseInboxV2
} from "../js/pairwise-inbox-client-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const secret = "A".repeat(43);
const context = "b".repeat(64);
const contactA = {
  contact_surrogate: "a".repeat(64),
  conversation_context: context,
  local_is_canonical_a: true,
  shared_secret: secret
};
const contactB = {
  contact_surrogate: "c".repeat(64),
  conversation_context: context,
  local_is_canonical_a: false,
  shared_secret: secret
};

test("pairwise Inbox client submits encrypted messages and decrypts sanitized rows in both directions", async () => {
  const rows = [];
  const calls = [];
  const sender = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name !== "submit_pairwise_message_v1") throw new Error("unexpected RPC " + name);
      rows.push({
        message_id: String(rows.length + 1),
        recipient_seq: String(rows.length + 1),
        sender_surrogate: args.p_contact_surrogate === contactA.contact_surrogate
          ? contactB.contact_surrogate : contactA.contact_surrogate,
        conversation_context: args.p_conversation_context,
        sender_seq: String(args.p_sender_seq),
        payload: args.p_payload,
        created_at: new Date().toISOString()
      });
      return { data: [{ message_id: rows.at(-1).message_id,
        recipient_seq: rows.at(-1).recipient_seq, created_at: rows.at(-1).created_at }], error: null };
    }
  };

  const firstMessage = { type: "text", seq: "1", body: { text: "A to B", message_id: "m-a1" } };
  const ackA = await submitPairwiseMessageV2(sender, contactA, firstMessage);
  assert.equal(ackA.recipient_seq, "1");
  assert.equal(calls[0].name, "submit_pairwise_message_v1");
  assert.equal(calls[0].args.p_contact_surrogate, contactA.contact_surrogate);
  assert.equal(JSON.stringify(calls[0].args).includes("11111111-1111-4111-8111-111111111111"), false);
  assert.equal(calls[0].args.p_payload.v, 2);

  const receiverB = {
    async rpc(name, args) {
      assert.equal(name, "fetch_pairwise_inbox_v1");
      assert.deepEqual(args, { p_after_recipient_seq: "0", p_limit: 500 });
      return { data: [rows[0]], error: null };
    }
  };
  const inboxB = await fetchPairwiseInboxV2(receiverB, [contactB]);
  assert.equal(inboxB[0].sender_surrogate, contactB.contact_surrogate);
  assert.deepEqual(inboxB[0].message, firstMessage);

  const secondMessage = { type: "text", seq: "1", body: { text: "B to A", message_id: "m-b1" } };
  await submitPairwiseMessageV2(sender, contactB, secondMessage);
  const receiverA = {
    async rpc() { return { data: [rows[1]], error: null }; }
  };
  const inboxA = await fetchPairwiseInboxV2(receiverA, [contactA]);
  assert.deepEqual(inboxA[0].message, secondMessage);
});

test("pairwise Inbox client rejects wrong context, unknown contacts and unordered rows", async () => {
  const message = { type: "text", seq: "1", body: { text: "test" } };
  const envelope = {
    v: 2,
    data: (await (async () => {
      const calls = [];
      const client = { async rpc(name, args) {
        calls.push(args);
        return { data: [{ message_id: "1", recipient_seq: "1", created_at: new Date().toISOString() }], error: null };
      }};
      await submitPairwiseMessageV2(client, contactA, message);
      return calls[0].p_payload.data;
    })())
  };
  const badContext = { ...contactB, conversation_context: "d".repeat(64) };
  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [{
      message_id: "1", recipient_seq: "1", sender_surrogate: contactB.contact_surrogate,
      conversation_context: context, sender_seq: "1", payload: envelope, created_at: new Date().toISOString()
    }], error: null }; }
  }, [badContext]));

  await assert.rejects(fetchPairwiseInboxV2({
    async rpc() { return { data: [
      { message_id: "2", recipient_seq: "2", sender_surrogate: contactB.contact_surrogate,
        conversation_context: context, sender_seq: "2", payload: envelope, created_at: new Date().toISOString() },
      { message_id: "1", recipient_seq: "1", sender_surrogate: contactB.contact_surrogate,
        conversation_context: context, sender_seq: "1", payload: envelope, created_at: new Date().toISOString() }
    ], error: null }; }
  }, [contactB]));
});
