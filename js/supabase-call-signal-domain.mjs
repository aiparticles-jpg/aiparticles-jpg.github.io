// Pure arbitration for simultaneous outgoing/incoming call attempts.
// User IDs are validated by the signaling layer before this decision is made.
export function resolveCrossedCallArbitration(localUserId, peerUserId) {
  if (typeof localUserId !== "string" || !localUserId || typeof peerUserId !== "string" || !peerUserId || localUserId === peerUserId) {
    throw new TypeError("Crossed-call arbitration requires two distinct user IDs.");
  }
  return localUserId < peerUserId ? "keep_outgoing" : "yield_to_incoming";
}

// Decide the active-session hello branch without touching signaling or UI state.
export function decideActiveIncomingHello({
  hello, helloDirection, ready, answer, lastAnswerAt, now, localUserId, peerUserId,
  cancelledSids, payload, messageTime
}) {
  let resetExpiredOutgoing = false;
  let hasHello = !!hello;
  let direction = helloDirection;
  let isReady = !!ready;

  if (hasHello && direction === "outgoing" && now >= Number(hello.expiresAt)) {
    resetExpiredOutgoing = true;
    hasHello = false;
    direction = null;
    isReady = false;
  }

  if (hasHello && direction === "incoming") {
    return {
      action: payload?.sid === hello.sid && !!answer && now - lastAnswerAt >= 10000 ? "resend_answer" : "ignore",
      resetExpiredOutgoing
    };
  }
  if (isReady) return { action: "ignore", resetExpiredOutgoing };

  let yieldOutgoing = false;
  if (hasHello && direction === "outgoing") {
    if (localUserId < peerUserId) return { action: "ignore", resetExpiredOutgoing };
    yieldOutgoing = true;
  }

  if (!payload?.sid || cancelledSids?.has(payload.sid)) {
    return { action: "ignore", resetExpiredOutgoing, yieldOutgoing };
  }
  const expiresAt = Number(payload.expiresAt || ((Number(messageTime) || 0) * 1000 + 45000));
  if (!Number.isFinite(expiresAt) || now > expiresAt) {
    return { action: "ignore", resetExpiredOutgoing, yieldOutgoing };
  }
  return { action: "accept_incoming", expiresAt, resetExpiredOutgoing, yieldOutgoing };
}


// Decide whether an authenticated reject belongs to the current outgoing attempt.
export function decideActiveReject({ request, payload, now, helloDirection, ready = false, hasOutgoingRequest = false }) {
  const outgoingAttempt = hasOutgoingRequest || helloDirection === "outgoing";
  if (ready || !outgoingAttempt || !request || payload?.sid !== request.sid || !Number.isFinite(Number(payload?.expiresAt)) || now > Number(payload.expiresAt)) {
    return { action: "ignore" };
  }
  return { action: "accept_reject" };
}

// Decide cancel handling after the signaling layer has authenticated the payload.
export function decideIncomingCancel({ payload, now, acceptedSids, cancelledSids, incomingIdentity, incomingSid, hello, ready }) {
  if (!payload?.sid || acceptedSids?.has(payload.sid) || cancelledSids?.has(payload.sid) || !Number.isFinite(Number(payload.expiresAt)) || now > Number(payload.expiresAt)) {
    return { action: "ignore" };
  }
  if (!incomingIdentity) return { action: "hold_pending" };
  return {
    action: "cancel",
    notifyIncoming: incomingSid === payload.sid && !hello && !ready
  };
}


// Decide whether an authenticated answer belongs to the live outgoing hello.
// Message creation time, rather than delivery time, is compared with expiry.
export function decideIncomingAnswer({ hello, helloDirection, ready, payload, messageTime }) {
  if (ready || !hello || helloDirection !== "outgoing" || payload?.sid !== hello.sid) {
    return { action: "ignore", reason: "not_current_outgoing_attempt" };
  }
  const createdAt = Number(messageTime) * 1000;
  if (!Number.isFinite(createdAt) || createdAt > Number(hello.expiresAt)) {
    return { action: "ignore", reason: "invalid_creation_time", createdAt };
  }
  return { action: "accept_answer", createdAt };
}

// Post-authentication gate for an incoming hello when no call is active.
export function decideInactiveIncomingHello({ payload, now, acceptedSids, cancelledSids, incomingSid }) {
  const expiresAt = Number(payload?.expiresAt);
  if (!Number.isFinite(expiresAt) || typeof payload?.sid !== "string" || now > expiresAt) {
    return { action: "ignore" };
  }
  if (acceptedSids?.has(payload.sid) || cancelledSids?.has(payload.sid) || incomingSid === payload.sid) {
    return { action: "ignore" };
  }
  return { action: "accept_incoming", expiresAt };
}

// Pure gate for an outgoing hello attempt. Timing and publishing stay page-owned.
export function decideOutgoingHelloAttempt({ closed, ready, rateLimited, helloDirection, attempts, maxAttempts = 3 }) {
  const count = Number(attempts);
  if (closed || ready || rateLimited || helloDirection === "incoming" || !Number.isFinite(count) || count >= maxAttempts) {
    return { action: "ignore" };
  }
  return { action: "send", attempt: count + 1 };
}

// Retry scheduling is permitted only for the current outgoing attempt.
export function decideOutgoingHelloRetry({ closed, ready, rateLimited, helloDirection, attempts, maxAttempts = 3 }) {
  const count = Number(attempts);
  if (closed || ready || rateLimited || helloDirection !== "outgoing" || !Number.isFinite(count) || count >= maxAttempts) {
    return { action: "ignore" };
  }
  return { action: "schedule" };
}

// Preserve the existing retry cadence: after attempt 1 wait 5s; after attempt 2 wait 10s.
export function getOutgoingHelloRetryDelay(attempts) {
  return Number(attempts) === 2 ? 10000 : 5000;
}

// Sending an answer (including a deliberate resend after a repeated hello) is
// gated only by session availability. It intentionally has no attempt limit.
export function decideAnswerSend({ closed, rateLimited, hasAnswer }) {
  return !closed && !rateLimited && !!hasAnswer
    ? { action: "send" }
    : { action: "ignore" };
}

// Automatic transport retries have a three-attempt cap; manual hello-triggered
// resends continue to use decideAnswerSend and are not governed by this gate.
export function decideAnswerRetry({ closed, rateLimited, hasAnswer, attempts, maxAttempts = 3 }) {
  const count = Number(attempts);
  if (closed || rateLimited || !hasAnswer || !Number.isFinite(count) || count >= maxAttempts) {
    return { action: "ignore" };
  }
  return { action: "schedule" };
}


// Local rejection of an incoming call is allowed only while its identity is known.
export function decideOutgoingReject({ closed, sid, peer }) {
  if (closed || typeof sid !== "string" || !sid || typeof peer !== "string" || !peer) {
    return { action: "ignore" };
  }
  return { action: "send", sid };
}

// Local cancellation is limited to an existing request and a valid signaling role.
export function decideOutgoingCancel({ closed, request, role }) {
  if (closed || !request || typeof request.sid !== "string" || !request.sid || !["A", "B"].includes(role)) {
    return { action: "ignore" };
  }
  return { action: "send", sid: request.sid };
}


// Gate authenticated WebRTC signaling data against the active secure session.
export function decideIncomingSignalData({ ready, session, payload }) {
  if (!ready) return { action: "ignore", reason: "secure-сессия ещё не ready" };
  if (payload?.sid !== session) return { action: "ignore", reason: "sid не совпадает" };
  if (payload?.signal?.type === "signal") return { action: "deliver_signal" };
  return { action: "accept_non_signal" };
}


// SharedWorker inbox path: subscription activity is not call activity. Only a
// ready session or a different pending incoming SID blocks this hello; an
// outgoing attempt must go through the same expiry/crossed-call arbitration.
export function decideSharedWorkerIncomingHello(input) {
  const { ready, incomingSid, payload, hello, helloDirection, outgoingRequest } = input;
  if (ready || (incomingSid && incomingSid !== payload?.sid)) {
    return { action: "ignore", reason: ready ? "session_ready" : "different_incoming_sid" };
  }
  const currentHello = hello || outgoingRequest || null;
  const direction = helloDirection || (outgoingRequest ? "outgoing" : null);
  return decideActiveIncomingHello({ ...input, hello: currentHello, helloDirection: direction });
}


// A secure hangup is valid only for the currently established call. Unlike
// cancel, it must also work after answer when the P2P DataChannel is unavailable.
export function decideIncomingSecureHangup({ ready, session, payload }) {
  if (!ready || typeof session !== "string" || !session || payload?.sid !== session) {
    return { action: "ignore" };
  }
  return { action: "hangup" };
}
