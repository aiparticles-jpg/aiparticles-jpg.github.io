import test from "node:test";
import assert from "node:assert/strict";
import {
  validatePairwiseCallMessage, createPairwiseOutgoingCallState,
  reducePairwiseCallSignal, expirePairwiseCallState, isRestorableIncomingCallState,
  createPairwiseBusyRejectBody, reducePairwiseCallSignalAcrossContacts
} from "../js/pairwise-call-domain-v2.mjs";

const now = 1_800_000_000_000;
const id = "123e4567-e89b-42d3-a456-426614174000";
const other = "123e4567-e89b-42d3-a456-426614174001";
const offer = (call_id = id) => ({
  call_id, expires_at: now + 45_000,
  description: { type: "offer", sdp: "v=0\r\n" }, video: false
});
const answer = call_id => ({
  call_id, expires_at: now + 60_000,
  description: { type: "answer", sdp: "v=0\r\n" }
});
const control = call_id => ({ call_id, expires_at: now + 60_000 });

test("validates the encrypted call protocol shapes and rejects malformed/oversized payloads", () => {
  assert.equal(validatePairwiseCallMessage("call_offer", offer(), now).call_id, id);
  assert.throws(() => validatePairwiseCallMessage("call_offer", { ...offer(), expires_at: now - 1 }, now), /expired/);
  assert.throws(() => validatePairwiseCallMessage("call_offer", { ...offer(), description: { type: "answer", sdp: "x" } }, now), /offer/);
  assert.throws(() => validatePairwiseCallMessage("call_answer", { ...answer(id), description: { type: "answer", sdp: "x".repeat(65_537) } }, now), /answer/);
  assert.throws(() => validatePairwiseCallMessage("call_ice", { ...control(id), candidate: { candidate: "x".repeat(4097) } }, now), /ICE/);
  assert.throws(() => validatePairwiseCallMessage("call_hangup", { ...control("bad") }, now), /identity/);
});

test("accepts a valid incoming offer once and ignores duplicate delivery", () => {
  const first = reducePairwiseCallSignal({ type: "call_offer", body: offer(), localIsCanonicalA: true, now });
  assert.equal(first.action, "ring");
  assert.equal(first.state.status, "incoming_ringing");
  const duplicate = reducePairwiseCallSignal({ state: first.state, type: "call_offer", body: offer(), localIsCanonicalA: true, now });
  assert.equal(duplicate.action, "duplicate");
  assert.equal(duplicate.state.call_id, id);
});

test("expired outgoing state is persisted as expired and no longer blocks a new incoming offer", () => {
  const outgoing = createPairwiseOutgoingCallState({
    callId: id, description: { type: "offer", sdp: "v=0\\r\\n" }, video: false, now
  });
  const expired = expirePairwiseCallState(outgoing, outgoing.expires_at);
  assert.equal(expired.status, "expired");
  assert.equal(expired.call_id, id);
  assert.equal(expirePairwiseCallState(expired, outgoing.expires_at + 1), expired);
  const next = reducePairwiseCallSignal({
    state: outgoing, type: "call_offer",
    body: { ...offer(other), expires_at: outgoing.expires_at + 45_000 },
    localIsCanonicalA: true, now: outgoing.expires_at
  });
  assert.equal(next.action, "ring");
  assert.equal(next.state.call_id, other);
  const lateSignal = reducePairwiseCallSignal({
    state: outgoing, type: "call_cancel", body: control(id),
    localIsCanonicalA: true, now: outgoing.expires_at
  });
  assert.equal(lateSignal.action, "ignore");
  assert.equal(lateSignal.reason, "call_state_expired");
  assert.equal(lateSignal.state.status, "expired");
});

test("canonical A keeps its outgoing call during crossed offers; canonical B yields", () => {
  const outgoing = createPairwiseOutgoingCallState({
    callId: id, description: { type: "offer", sdp: "v=0\r\n" }, video: false, now
  });
  const keep = reducePairwiseCallSignal({ state: outgoing, type: "call_offer", body: offer(other), localIsCanonicalA: true, now });
  assert.equal(keep.action, "busy");
  assert.equal(keep.reason, "canonical_a_keeps_outgoing");
  const yieldResult = reducePairwiseCallSignal({ state: outgoing, type: "call_offer", body: offer(other), localIsCanonicalA: false, now });
  assert.equal(yieldResult.action, "ring");
  assert.equal(yieldResult.state.call_id, other);
});

test("answer, ICE, duplicate ICE, and hangup follow the active call", () => {
  const outgoing = createPairwiseOutgoingCallState({
    callId: id, description: { type: "offer", sdp: "v=0\r\n" }, video: false, now
  });
  const accepted = reducePairwiseCallSignal({ state: outgoing, type: "call_answer", body: answer(id), localIsCanonicalA: true, now });
  assert.equal(accepted.action, "answer");
  assert.equal(accepted.state.status, "connecting");
  assert.equal(accepted.state.expires_at, answer(id).expires_at);
  const iceBody = { ...control(id), candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 } };
  const ice = reducePairwiseCallSignal({ state: accepted.state, type: "call_ice", body: iceBody, localIsCanonicalA: true, now });
  assert.equal(ice.action, "ice");
  assert.equal(ice.state.ice_candidates.length, 1);
  const duplicate = reducePairwiseCallSignal({ state: ice.state, type: "call_ice", body: iceBody, localIsCanonicalA: true, now });
  assert.equal(duplicate.action, "duplicate_ice");
  const ended = reducePairwiseCallSignal({ state: duplicate.state, type: "call_hangup", body: control(id), localIsCanonicalA: true, now });
  assert.equal(ended.action, "hangup");
  assert.equal(ended.state.status, "ended");
  assert.equal(reducePairwiseCallSignal({ state: ended.state, type: "call_ice", body: iceBody, localIsCanonicalA: true, now }).action, "ignore");
});

test("reject and cancel only apply to the matching phase and call id", () => {
  const incoming = reducePairwiseCallSignal({ type: "call_offer", body: offer(), localIsCanonicalA: false, now }).state;
  assert.equal(reducePairwiseCallSignal({ state: incoming, type: "call_cancel", body: control(id), localIsCanonicalA: false, now }).action, "cancel");
  const outgoing = createPairwiseOutgoingCallState({
    callId: id, description: { type: "offer", sdp: "v=0\r\n" }, video: false, now
  });
  assert.equal(reducePairwiseCallSignal({ state: outgoing, type: "call_reject", body: control(id), localIsCanonicalA: true, now }).action, "reject");
  assert.equal(reducePairwiseCallSignal({ state: outgoing, type: "call_cancel", body: control(id), localIsCanonicalA: true, now }).action, "ignore");
  assert.equal(reducePairwiseCallSignal({ state: outgoing, type: "call_reject", body: control(other), localIsCanonicalA: true, now }).action, "ignore");
});

test("ignores expired and non-incoming offers without treating expiry as malformed input", () => {
  const expired = reducePairwiseCallSignal({
    type: "call_offer", body: { ...offer(), expires_at: now },
    localIsCanonicalA: false, now
  });
  assert.equal(expired.action, "ignore");
  assert.equal(expired.reason, "offer_expired");
  assert.equal(reducePairwiseCallSignal({
    type: "call_offer", body: offer(), direction: "outgoing",
    localIsCanonicalA: false, now
  }).action, "ignore");
  assert.throws(() => reducePairwiseCallSignal({
    type: "call_offer", body: { ...offer(), description: { type: "answer", sdp: "v=0" }, expires_at: now },
    localIsCanonicalA: false, now
  }), /Invalid or expired pairwise call offer/);
});

test("restores only a current unexpired incoming ringing state", () => {
  const incoming = reducePairwiseCallSignal({
    type: "call_offer", body: offer(), localIsCanonicalA: false, now
  }).state;
  assert.equal(isRestorableIncomingCallState(incoming, now), true);
  assert.equal(isRestorableIncomingCallState(incoming, incoming.expires_at), false);
  assert.equal(isRestorableIncomingCallState({ ...incoming, status: "ended" }, now), false);
  assert.equal(isRestorableIncomingCallState({ ...incoming, direction: "outgoing" }, now), false);
  assert.equal(isRestorableIncomingCallState({ ...incoming, call_id: "invalid" }, now), false);
});


test("expired incoming call offers are ignored as normal Inbox messages", () => {
  const expired = { ...offer(), expires_at: now - 1 };
  const result = reducePairwiseCallSignal({
    type: "call_offer", body: expired, localIsCanonicalA: false, now
  });
  assert.equal(result.action, "ignore");
  assert.equal(result.reason, "offer_expired");
  assert.equal(result.state, null);
});

test("active calls reject a second incoming offer as busy without changing the active call", () => {
  const active = Object.freeze({
    call_id: id, status: "connected", direction: "outgoing",
    expires_at: now + 60_000, ice_candidates: [], updated_at: now
  });
  const result = reducePairwiseCallSignal({
    state: active, type: "call_offer", body: offer(other),
    localIsCanonicalA: true, now
  });
  assert.equal(result.action, "busy");
  assert.equal(result.reason, "busy");
  assert.equal(result.state, active);
  assert.deepEqual(createPairwiseBusyRejectBody(other, now), {
    call_id: other, expires_at: now + 24 * 60 * 60 * 1000, reason: "busy"
  });
});

test("crossed offers reject only the losing offer while canonical B accepts canonical A", () => {
  const outgoing = createPairwiseOutgoingCallState({
    callId: other, description: { type: "offer", sdp: "v=0\\r\\n" }, video: false, now
  });
  const canonicalA = reducePairwiseCallSignal({
    state: createPairwiseOutgoingCallState({
      callId: id, description: { type: "offer", sdp: "v=0\\r\\n" }, video: false, now
    }),
    type: "call_offer", body: offer(other), localIsCanonicalA: true, now
  });
  assert.equal(canonicalA.action, "busy");
  assert.equal(createPairwiseBusyRejectBody(other, now).reason, "busy");

  const canonicalB = reducePairwiseCallSignal({
    state: outgoing, type: "call_offer", body: offer(id), localIsCanonicalA: false, now
  });
  assert.equal(canonicalB.action, "ring");
  assert.equal(canonicalB.state.call_id, id);
  const staleLosingOfferReject = reducePairwiseCallSignal({
    state: canonicalB.state, type: "call_reject",
    body: { ...control(other), reason: "busy" }, localIsCanonicalA: false, now
  });
  assert.equal(staleLosingOfferReject.action, "ignore");
  assert.equal(staleLosingOfferReject.state.call_id, id);
});

test("a different contact is rejected busy when any other local contact already has an active call", () => {
  const activeCall = Object.freeze({
    call_id: id, status: "incoming_ringing", direction: "incoming",
    expires_at: now + 60_000, ice_candidates: [], updated_at: now
  });
  const contactStates = [
    { contactSurrogate: "aaaaaaaaaaaaaaaa", state: activeCall },
    { contactSurrogate: "bbbbbbbbbbbbbbbb", state: null }
  ];
  const result = reducePairwiseCallSignalAcrossContacts({
    contactStates,
    contactSurrogate: "bbbbbbbbbbbbbbbb",
    type: "call_offer",
    body: offer(other),
    localIsCanonicalA: false,
    now
  });
  assert.equal(result.action, "busy");
  assert.equal(result.reason, "another_contact_active");
  assert.equal(result.state, null);
  assert.equal(contactStates[0].state, activeCall);
  assert.equal(contactStates[0].state.status, "incoming_ringing");
});

test("a matching busy rejection ends only the outgoing call with a busy reason", () => {
  const outgoing = createPairwiseOutgoingCallState({
    callId: id, description: { type: "offer", sdp: "v=0\\r\\n" }, video: false, now
  });
  const result = reducePairwiseCallSignal({
    state: outgoing, type: "call_reject",
    body: { ...control(id), reason: "busy" }, localIsCanonicalA: true, now
  });
  assert.equal(result.action, "reject");
  assert.equal(result.state.status, "ended");
  assert.equal(result.state.end_reason, "busy");
});
