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

import { decideActiveIncomingHello } from "../js/supabase-call-signal-domain.mjs";

const baseHelloInput = overrides => ({
  hello: null, helloDirection: null, ready: false, answer: null, lastAnswerAt: 0, now: 100000,
  localUserId: "10000000-0000-0000-0000-000000000000",
  peerUserId: "20000000-0000-0000-0000-000000000000",
  cancelledSids: new Set(), payload: { sid: "incoming-1", expiresAt: 120000 }, messageTime: 55,
  ...overrides
});

test("ignores hello when an incoming call is already active, except retrying answer after 10 seconds", () => {
  const state = baseHelloInput({ hello: { sid: "incoming-1" }, helloDirection: "incoming", answer: { sid: "incoming-1" }, lastAnswerAt: 80000 });
  assert.equal(decideActiveIncomingHello(state).action, "resend_answer");
  assert.equal(decideActiveIncomingHello({ ...state, lastAnswerAt: 95000 }).action, "ignore");
  assert.equal(decideActiveIncomingHello({ ...state, payload: { sid: "other" } }).action, "ignore");
});

test("ignores hello after a ready session", () => {
  assert.equal(decideActiveIncomingHello(baseHelloInput({ ready: true })).action, "ignore");
});

test("an expired outgoing hello is reset before considering a valid incoming hello", () => {
  const result = decideActiveIncomingHello(baseHelloInput({ hello: { sid: "old", expiresAt: 99999 }, helloDirection: "outgoing" }));
  assert.deepEqual(result, { action: "accept_incoming", expiresAt: 120000, resetExpiredOutgoing: true, yieldOutgoing: false });
});

test("crossed calls retain smaller-ID outgoing attempt and yield larger-ID attempt", () => {
  const hello = { sid: "outgoing", expiresAt: 150000 };
  const base = { hello, helloDirection: "outgoing" };
  assert.equal(decideActiveIncomingHello(baseHelloInput(base)).action, "ignore");
  const yielding = decideActiveIncomingHello(baseHelloInput({ ...base, localUserId: "20000000-0000-0000-0000-000000000000", peerUserId: "10000000-0000-0000-0000-000000000000" }));
  assert.equal(yielding.action, "accept_incoming");
  assert.equal(yielding.yieldOutgoing, true);
});

test("rejects missing, cancelled, and expired incoming hello payloads", () => {
  assert.equal(decideActiveIncomingHello(baseHelloInput({ payload: { expiresAt: 120000 } })).action, "ignore");
  assert.equal(decideActiveIncomingHello(baseHelloInput({ cancelledSids: new Set(["incoming-1"]) })).action, "ignore");
  assert.equal(decideActiveIncomingHello(baseHelloInput({ payload: { sid: "incoming-1", expiresAt: 99999 } })).action, "ignore");
});


import { decideActiveReject, decideIncomingCancel } from "../js/supabase-call-signal-domain.mjs";

test("accepts reject only for the current outgoing request and before its expiry", () => {
  const request = { sid: "outgoing-1" };
  const payload = { sid: "outgoing-1", expiresAt: 120000 };
  assert.deepEqual(decideActiveReject({ request, payload, now: 120000, helloDirection: "outgoing" }), { action: "accept_reject" });
  assert.deepEqual(decideActiveReject({ request, payload, now: 120000, hasOutgoingRequest: true }), { action: "accept_reject" });
  assert.deepEqual(decideActiveReject({ request, payload, now: 120000, helloDirection: "incoming" }), { action: "ignore" });
  assert.deepEqual(decideActiveReject({ request, payload, now: 120000, helloDirection: "outgoing", ready: true }), { action: "ignore" });
  assert.deepEqual(decideActiveReject({ request, payload, now: 120001, helloDirection: "outgoing" }), { action: "ignore" });
  assert.deepEqual(decideActiveReject({ request, payload: { ...payload, sid: "other" }, now: 100000, helloDirection: "outgoing" }), { action: "ignore" });
  assert.deepEqual(decideActiveReject({ request: null, payload, now: 100000, helloDirection: "outgoing" }), { action: "ignore" });
  assert.deepEqual(decideActiveReject({ request, payload: { ...payload, expiresAt: "bad" }, now: 100000, helloDirection: "outgoing" }), { action: "ignore" });
});

test("holds authenticated cancel until incoming identity is known", () => {
  const input = { payload: { sid: "incoming-1", expiresAt: 120000 }, now: 100000, acceptedSids: new Set(), incomingIdentity: false, incomingSid: null, hello: null, ready: false };
  assert.deepEqual(decideIncomingCancel(input), { action: "hold_pending" });
});

test("cancels a known incoming attempt and only notifies its pre-answer UI", () => {
  const base = { payload: { sid: "incoming-1", expiresAt: 120000 }, now: 100000, acceptedSids: new Set(), incomingIdentity: true, incomingSid: "incoming-1", hello: null, ready: false };
  assert.deepEqual(decideIncomingCancel(base), { action: "cancel", notifyIncoming: true });
  assert.deepEqual(decideIncomingCancel({ ...base, hello: { sid: "incoming-1" } }), { action: "cancel", notifyIncoming: false });
  assert.deepEqual(decideIncomingCancel({ ...base, ready: true }), { action: "cancel", notifyIncoming: false });
  assert.deepEqual(decideIncomingCancel({ ...base, incomingSid: "another" }), { action: "cancel", notifyIncoming: false });
});

test("ignores cancel for accepted, expired, or malformed attempts", () => {
  const base = { payload: { sid: "incoming-1", expiresAt: 120000 }, now: 100000, acceptedSids: new Set(), incomingIdentity: true, incomingSid: "incoming-1", hello: null, ready: false };
  assert.deepEqual(decideIncomingCancel({ ...base, acceptedSids: new Set(["incoming-1"]) }), { action: "ignore" });
  assert.deepEqual(decideIncomingCancel({ ...base, cancelledSids: new Set(["incoming-1"]) }), { action: "ignore" });
  assert.deepEqual(decideIncomingCancel({ ...base, cancelledSids: new Set(["incoming-1"]), incomingIdentity: false }), { action: "ignore" });
  assert.deepEqual(decideIncomingCancel({ ...base, now: 120001 }), { action: "ignore" });
  assert.deepEqual(decideIncomingCancel({ ...base, payload: { sid: "incoming-1", expiresAt: "bad" } }), { action: "ignore" });
  assert.deepEqual(decideIncomingCancel({ ...base, payload: { expiresAt: 120000 } }), { action: "ignore" });
});


import { decideIncomingAnswer, decideInactiveIncomingHello } from "../js/supabase-call-signal-domain.mjs";

test("accepts an answer for the current outgoing hello based on message creation time", () => {
  const base = { hello: { sid: "outgoing-1", expiresAt: 120000 }, helloDirection: "outgoing", ready: false, payload: { sid: "outgoing-1" }, messageTime: 120 };
  assert.deepEqual(decideIncomingAnswer(base), { action: "accept_answer", createdAt: 120000 });
  assert.deepEqual(decideIncomingAnswer({ ...base, messageTime: 120.001 }), { action: "ignore", reason: "invalid_creation_time", createdAt: 120001 });
  assert.deepEqual(decideIncomingAnswer({ ...base, messageTime: "bad" }), { action: "ignore", reason: "invalid_creation_time", createdAt: NaN });
  assert.equal(decideIncomingAnswer({ ...base, payload: { sid: "other" } }).reason, "not_current_outgoing_attempt");
  assert.equal(decideIncomingAnswer({ ...base, ready: true }).action, "ignore");
  assert.equal(decideIncomingAnswer({ ...base, helloDirection: "incoming" }).action, "ignore");
});

test("inactive incoming hello rejects invalid, expired, accepted, cancelled, and duplicate attempts", () => {
  const base = { payload: { sid: "incoming-1", expiresAt: 120000 }, now: 100000, acceptedSids: new Set(), cancelledSids: new Set(), incomingSid: null };
  assert.deepEqual(decideInactiveIncomingHello(base), { action: "accept_incoming", expiresAt: 120000 });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, now: 120001 }), { action: "ignore" });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, payload: { sid: "incoming-1", expiresAt: "bad" } }), { action: "ignore" });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, payload: { expiresAt: 120000 } }), { action: "ignore" });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, acceptedSids: new Set(["incoming-1"]) }), { action: "ignore" });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, cancelledSids: new Set(["incoming-1"]) }), { action: "ignore" });
  assert.deepEqual(decideInactiveIncomingHello({ ...base, incomingSid: "incoming-1" }), { action: "ignore" });
});

import { decideOutgoingHelloAttempt, decideOutgoingHelloRetry, getOutgoingHelloRetryDelay } from "../js/supabase-call-signal-domain.mjs";

test("outgoing hello attempt gate preserves eligibility and the three-attempt limit", () => {
  const base = { closed: false, ready: false, rateLimited: false, helloDirection: "outgoing", attempts: 0 };
  assert.deepEqual(decideOutgoingHelloAttempt(base), { action: "send", attempt: 1 });
  assert.deepEqual(decideOutgoingHelloAttempt({ ...base, attempts: 2 }), { action: "send", attempt: 3 });
  assert.deepEqual(decideOutgoingHelloAttempt({ ...base, attempts: 3 }), { action: "ignore" });
  assert.deepEqual(decideOutgoingHelloAttempt({ ...base, attempts: "bad" }), { action: "ignore" });
  for (const key of ["closed", "ready", "rateLimited"]) {
    assert.deepEqual(decideOutgoingHelloAttempt({ ...base, [key]: true }), { action: "ignore" });
  }
  assert.deepEqual(decideOutgoingHelloAttempt({ ...base, helloDirection: "incoming" }), { action: "ignore" });
});

test("outgoing hello retry is scheduled only for a live outgoing attempt below the limit", () => {
  const base = { closed: false, ready: false, rateLimited: false, helloDirection: "outgoing", attempts: 1 };
  assert.deepEqual(decideOutgoingHelloRetry(base), { action: "schedule" });
  assert.deepEqual(decideOutgoingHelloRetry({ ...base, attempts: 3 }), { action: "ignore" });
  assert.deepEqual(decideOutgoingHelloRetry({ ...base, helloDirection: "incoming" }), { action: "ignore" });
  assert.deepEqual(decideOutgoingHelloRetry({ ...base, ready: true }), { action: "ignore" });
  assert.deepEqual(decideOutgoingHelloRetry({ ...base, rateLimited: true }), { action: "ignore" });
  assert.deepEqual(decideOutgoingHelloRetry({ ...base, closed: true }), { action: "ignore" });
});

test("outgoing hello retry cadence remains 5 seconds then 10 seconds", () => {
  assert.equal(getOutgoingHelloRetryDelay(1), 5000);
  assert.equal(getOutgoingHelloRetryDelay(2), 10000);
  assert.equal(getOutgoingHelloRetryDelay(3), 5000);
});

import { decideAnswerSend, decideAnswerRetry } from "../js/supabase-call-signal-domain.mjs";

test("answer send gate preserves initial and hello-triggered resend behavior", () => {
  assert.deepEqual(decideAnswerSend({ closed: false, rateLimited: false, hasAnswer: true }), { action: "send" });
  assert.deepEqual(decideAnswerSend({ closed: true, rateLimited: false, hasAnswer: true }), { action: "ignore" });
  assert.deepEqual(decideAnswerSend({ closed: false, rateLimited: true, hasAnswer: true }), { action: "ignore" });
  assert.deepEqual(decideAnswerSend({ closed: false, rateLimited: false, hasAnswer: false }), { action: "ignore" });
  // Deliberate resends are not capped by the automatic retry counter.
  assert.deepEqual(decideAnswerSend({ closed: false, rateLimited: false, hasAnswer: true, attempts: 99 }), { action: "send" });
});

test("automatic answer retries stop at three attempts", () => {
  const base = { closed: false, rateLimited: false, hasAnswer: true, attempts: 0 };
  assert.deepEqual(decideAnswerRetry(base), { action: "schedule" });
  assert.deepEqual(decideAnswerRetry({ ...base, attempts: 2 }), { action: "schedule" });
  assert.deepEqual(decideAnswerRetry({ ...base, attempts: 3 }), { action: "ignore" });
  assert.deepEqual(decideAnswerRetry({ ...base, attempts: "invalid" }), { action: "ignore" });
  assert.deepEqual(decideAnswerRetry({ ...base, closed: true }), { action: "ignore" });
  assert.deepEqual(decideAnswerRetry({ ...base, rateLimited: true }), { action: "ignore" });
  assert.deepEqual(decideAnswerRetry({ ...base, hasAnswer: false }), { action: "ignore" });
});


import { decideOutgoingReject, decideOutgoingCancel } from "../js/supabase-call-signal-domain.mjs";

test("outgoing reject requires an open signaling instance, incoming sid, and peer", () => {
  assert.deepEqual(decideOutgoingReject({ closed: false, sid: "incoming-1", peer: "peer-1" }), { action: "send", sid: "incoming-1" });
  assert.deepEqual(decideOutgoingReject({ closed: true, sid: "incoming-1", peer: "peer-1" }), { action: "ignore" });
  assert.deepEqual(decideOutgoingReject({ closed: false, sid: "", peer: "peer-1" }), { action: "ignore" });
  assert.deepEqual(decideOutgoingReject({ closed: false, sid: "incoming-1", peer: "" }), { action: "ignore" });
});

test("outgoing cancel requires an existing request and a supported signaling role", () => {
  const base = { closed: false, request: { sid: "outgoing-1" }, role: "A" };
  assert.deepEqual(decideOutgoingCancel(base), { action: "send", sid: "outgoing-1" });
  assert.deepEqual(decideOutgoingCancel({ ...base, role: "B" }), { action: "send", sid: "outgoing-1" });
  assert.deepEqual(decideOutgoingCancel({ ...base, role: "unknown" }), { action: "ignore" });
  assert.deepEqual(decideOutgoingCancel({ ...base, request: null }), { action: "ignore" });
  assert.deepEqual(decideOutgoingCancel({ ...base, request: { sid: "" } }), { action: "ignore" });
  assert.deepEqual(decideOutgoingCancel({ ...base, closed: true }), { action: "ignore" });
});


import { decideIncomingSignalData } from "../js/supabase-call-signal-domain.mjs";

test("incoming WebRTC signal data must match the ready secure session", () => {
  const payload = { sid: "session-1", signal: { type: "signal", payload: { candidate: "x" } } };
  assert.deepEqual(decideIncomingSignalData({ ready: false, session: "session-1", payload }), { action: "ignore", reason: "secure-сессия ещё не ready" });
  assert.deepEqual(decideIncomingSignalData({ ready: true, session: "session-2", payload }), { action: "ignore", reason: "sid не совпадает" });
  assert.deepEqual(decideIncomingSignalData({ ready: true, session: "session-1", payload }), { action: "deliver_signal" });
  assert.deepEqual(decideIncomingSignalData({ ready: true, session: "session-1", payload: { sid: "session-1", signal: { type: "other" } } }), { action: "accept_non_signal" });
  assert.deepEqual(decideIncomingSignalData({ ready: true, session: "session-1", payload: { sid: "session-1" } }), { action: "accept_non_signal" });
});


import { decideSharedWorkerIncomingHello } from "../js/supabase-call-signal-domain.mjs";

const workerHelloBase = overrides => ({
  transportActive: true,
  ready: false,
  incomingSid: null,
  hello: null,
  helloDirection: null,
  outgoingRequest: null,
  answer: null,
  lastAnswerAt: 0,
  now: 100000,
  localUserId: "20000000-0000-0000-0000-000000000000",
  peerUserId: "10000000-0000-0000-0000-000000000000",
  cancelledSids: new Set(),
  payload: { sid: "incoming-2", expiresAt: 120000 },
  messageTime: 99,
  ...overrides
});

test("SharedWorker path arbitrates an incoming hello instead of rejecting an existing outgoing attempt early", () => {
  const expired = decideSharedWorkerIncomingHello(workerHelloBase({
    hello: { sid: "old-outgoing", expiresAt: 99999 },
    helloDirection: "outgoing"
  }));
  assert.equal(expired.action, "accept_incoming");
  assert.equal(expired.resetExpiredOutgoing, true);

  const crossed = decideSharedWorkerIncomingHello(workerHelloBase({
    hello: { sid: "live-outgoing", expiresAt: 150000 },
    helloDirection: "outgoing"
  }));
  assert.equal(crossed.action, "accept_incoming");
  assert.equal(crossed.yieldOutgoing, true);
});

test("SharedWorker path keeps the smaller-ID outgoing attempt and still rejects a different active incoming sid", () => {
  const keepOutgoing = decideSharedWorkerIncomingHello(workerHelloBase({
    hello: { sid: "live-outgoing", expiresAt: 150000 },
    helloDirection: "outgoing",
    localUserId: "10000000-0000-0000-0000-000000000000",
    peerUserId: "20000000-0000-0000-0000-000000000000"
  }));
  assert.equal(keepOutgoing.action, "ignore");

  assert.equal(decideSharedWorkerIncomingHello(workerHelloBase({
    incomingSid: "another-incoming"
  })).action, "ignore");
  assert.equal(decideSharedWorkerIncomingHello(workerHelloBase({ ready: true })).action, "ignore");
});


import { decideIncomingSecureHangup } from "../js/supabase-call-signal-domain.mjs";

test("secure hangup releases only the matching ready session when P2P DataChannel never opened", () => {
  const payload = { sid: "accepted-call-1" };
  assert.deepEqual(
    decideIncomingSecureHangup({ ready: true, session: "accepted-call-1", payload }),
    { action: "hangup" }
  );
  assert.deepEqual(
    decideIncomingSecureHangup({ ready: true, session: "different-call", payload }),
    { action: "ignore" }
  );
  assert.deepEqual(
    decideIncomingSecureHangup({ ready: false, session: "accepted-call-1", payload }),
    { action: "ignore" }
  );
});
