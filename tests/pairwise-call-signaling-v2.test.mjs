import test from "node:test";
import assert from "node:assert/strict";
import { createPairwiseCallSignalingTransport } from "../js/pairwise-call-signaling-v2.mjs";

const callId = "123e4567-e89b-42d3-a456-426614174000";
const now = 1_800_000_000_000;
const candidate = { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 };

test("maps WebRTC offer and bundled ICE to ordered encrypted pairwise messages", async () => {
  const sent = [];
  const transport = createPairwiseCallSignalingTransport({
    callId, video: true, now: () => now,
    publish: async (type, body) => { sent.push({ type, body }); }
  });
  await transport.sendSignal({
    description: { type: "offer", sdp: "v=0\\r\\n" },
    candidates: [candidate]
  });
  assert.deepEqual(sent.map(item => item.type), ["call_offer", "call_ice"]);
  assert.equal(sent[0].body.call_id, callId);
  assert.equal(sent[0].body.video, true);
  assert.equal(sent[0].body.expires_at, now + 45_000);
  assert.deepEqual(sent[1].body.candidate, candidate);
  assert.equal("peer" in sent[0].body, false);
  assert.equal("user_id" in sent[0].body, false);
});

test("maps WebRTC answer and candidate-only batches", async () => {
  const sent = [];
  const transport = createPairwiseCallSignalingTransport({
    callId, now: () => now, publish: async (type, body) => sent.push({ type, body })
  });
  await transport.sendSignal({ description: { type: "answer", sdp: "v=0\\r\\n" } });
  await transport.sendSignal({ candidates: [candidate] });
  assert.deepEqual(sent.map(item => item.type), ["call_answer", "call_ice"]);
  assert.equal(sent[0].body.expires_at, now + 24 * 60 * 60 * 1000);
});

test("normalizes non-standard optional Firefox ICE metadata before validation", async () => {
  const sent = [];
  const transport = createPairwiseCallSignalingTransport({
    callId, now: () => now, publish: async (type, body) => sent.push({ type, body })
  });
  await transport.sendSignal({
    candidates: [{
      candidate: "candidate:firefox 1 UDP 1 192.0.2.8 5008 typ host",
      sdpMid: 17,
      sdpMLineIndex: "0",
      usernameFragment: "ignored"
    }]
  });
  assert.deepEqual(sent[0].body.candidate, {
    candidate: "candidate:firefox 1 UDP 1 192.0.2.8 5008 typ host",
    sdpMid: null,
    sdpMLineIndex: null
  });
});

test("rejects duplicate descriptions, invalid controls, and sends after close", async () => {
  const sent = [];
  const transport = createPairwiseCallSignalingTransport({
    callId, now: () => now, publish: async (type, body) => sent.push({ type, body })
  });
  await transport.sendSignal({ description: { type: "offer", sdp: "v=0" } });
  await assert.rejects(transport.sendSignal({ description: { type: "offer", sdp: "v=0" } }), /already sent/);
  await transport.sendControl("call_cancel", "user_cancelled");
  assert.equal(sent.at(-1).body.reason, "user_cancelled");
  await assert.rejects(transport.sendControl("call_answer"), /control type/);
  transport.close();
  await assert.rejects(transport.sendSignal({ candidates: [candidate] }), /closed/);
});

test("requires a call id and a publisher", () => {
  assert.throws(() => createPairwiseCallSignalingTransport({ callId: "not-a-uuid", publish() {} }), /call id/);
  assert.throws(() => createPairwiseCallSignalingTransport({ callId }), /publisher/);
});
