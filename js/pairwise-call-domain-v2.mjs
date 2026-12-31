const CALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SDP_LENGTH = 64 * 1024;
const MAX_CANDIDATE_LENGTH = 4096;
const MAX_ICE_CANDIDATES = 256;
const OFFER_TTL_MS = 45_000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const CALL_TYPES = new Set(["call_offer", "call_answer", "call_reject", "call_cancel", "call_ice", "call_hangup"]);

function validExpiry(value, now, maxAge) {
  const expiresAt = Number(value);
  return Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= now + maxAge;
}

/** Mark an active persisted call expired once its protocol deadline has passed. */
export function expirePairwiseCallState(state, now = Date.now()) {
  if (!state || typeof state !== "object" || ["ended", "expired"].includes(state.status)) return state;
  const expiresAt = Number(state.expires_at);
  if (!Number.isSafeInteger(expiresAt) || expiresAt > now) return state;
  return Object.freeze({ ...state, status: "expired", expired_at: now, updated_at: now });
}
function validDescription(value, expectedType) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    value.type === expectedType && typeof value.sdp === "string" &&
    value.sdp.length > 0 && value.sdp.length <= MAX_SDP_LENGTH;
}
function validCandidate(value) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    typeof value.candidate === "string" && value.candidate.length > 0 &&
    value.candidate.length <= MAX_CANDIDATE_LENGTH &&
    (value.sdpMid == null || (typeof value.sdpMid === "string" && value.sdpMid.length <= 128)) &&
    (value.sdpMLineIndex == null || (Number.isInteger(value.sdpMLineIndex) && value.sdpMLineIndex >= 0 && value.sdpMLineIndex <= 255));
}

/** Strict envelope-body validation. Call data is always carried inside pairwise v2 E2EE. */
export function validatePairwiseCallMessage(type, body, now = Date.now()) {
  if (!CALL_TYPES.has(type) || !body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.call_id !== "string" || !CALL_ID_RE.test(body.call_id)) {
    throw new TypeError("Invalid pairwise call message identity.");
  }
  if (type === "call_offer") {
    if (!validExpiry(body.expires_at, now, OFFER_TTL_MS) ||
        !validDescription(body.description, "offer") ||
        typeof body.video !== "boolean") throw new TypeError("Invalid or expired pairwise call offer.");
  } else if (type === "call_answer") {
    if (!validExpiry(body.expires_at, now, SESSION_TTL_MS) ||
        !validDescription(body.description, "answer")) throw new TypeError("Invalid pairwise call answer.");
  } else if (type === "call_ice") {
    if (!validExpiry(body.expires_at, now, SESSION_TTL_MS) ||
        !validCandidate(body.candidate)) throw new TypeError("Invalid pairwise ICE candidate.");
  } else {
    if (!validExpiry(body.expires_at, now, SESSION_TTL_MS)) throw new TypeError("Invalid or expired pairwise call control message.");
    if (body.reason != null && (typeof body.reason !== "string" || body.reason.length > 120)) {
      throw new TypeError("Invalid pairwise call end reason.");
    }
  }
  return Object.freeze({ ...body });
}

export function createPairwiseBusyRejectBody(callId, now = Date.now()) {
  if (typeof callId !== "string" || !CALL_ID_RE.test(callId) || !Number.isSafeInteger(now)) {
    throw new TypeError("Invalid pairwise busy rejection identity or time.");
  }
  return Object.freeze({ call_id: callId, expires_at: now + SESSION_TTL_MS, reason: "busy" });
}

export function createPairwiseOutgoingCallState({ callId, description, video, now = Date.now() }) {
  const body = validatePairwiseCallMessage("call_offer", {
    call_id: callId, description, video: !!video, expires_at: now + OFFER_TTL_MS
  }, now);
  return Object.freeze({
    call_id: body.call_id, status: "outgoing_ringing", direction: "outgoing",
    expires_at: body.expires_at, local_description: body.description,
    remote_description: null, video: body.video, ice_candidates: [], updated_at: now
  });
}

/**
 * Apply incoming call signaling against the device-wide set of persisted call
 * states. A call active for another contact makes this offer busy; the state
 * for the sender itself remains governed by the normal per-contact reducer.
 */
export function reducePairwiseCallSignalAcrossContacts({
  state = null, contactSurrogate, contactStates = [], type, body,
  direction = "incoming", localIsCanonicalA, now = Date.now()
}) {
  if (typeof contactSurrogate !== "string" || !Array.isArray(contactStates)) {
    throw new TypeError("Pairwise contact call states are required.");
  }
  if (type === "call_offer" && direction === "incoming") {
    const blocking = contactStates.find(entry => {
      if (!entry || entry.contactSurrogate === contactSurrogate) return false;
      const active = expirePairwiseCallState(entry.state, now);
      return !!active && !["ended", "expired"].includes(active.status);
    });
    if (blocking) {
      return { action: "busy", state, reason: "another_contact_active" };
    }
  }
  return reducePairwiseCallSignal({
    state, type, body, direction, localIsCanonicalA, now
  });
}

/**
 * Deterministic call reducer. canonical side A wins crossed outgoing/incoming
 * attempts; no raw account UUID or peer identifier enters this state machine.
 */
export function reducePairwiseCallSignal({ state = null, type, body, direction = "incoming", localIsCanonicalA, now = Date.now() }) {
  if (typeof localIsCanonicalA !== "boolean" || !["incoming", "outgoing"].includes(direction)) {
    throw new TypeError("Pairwise call role and direction are required.");
  }
  // Expiry is a normal lifecycle outcome for a delayed incoming offer, not a
  // malformed message. Validate its identity and SDP shape before ignoring it.
  if (type === "call_offer" && direction === "incoming" &&
      body && typeof body === "object" && !Array.isArray(body) &&
      typeof body.call_id === "string" && CALL_ID_RE.test(body.call_id) &&
      Number.isSafeInteger(Number(body.expires_at)) && Number(body.expires_at) <= now &&
      validDescription(body.description, "offer") && typeof body.video === "boolean") {
    return { action: "ignore", state: expirePairwiseCallState(state, now), reason: "offer_expired" };
  }
  const valid = validatePairwiseCallMessage(type, body, now);
  const stored = state && typeof state === "object" ? state : null;
  const current = expirePairwiseCallState(stored, now);
  if (type === "call_offer") {
    if (direction !== "incoming") return { action: "ignore", state: current, reason: "offer_must_be_incoming" };
    if (current?.call_id === valid.call_id) return { action: "duplicate", state: current };
    if (current && !["ended", "expired"].includes(current.status)) {
      if (current.status === "outgoing_ringing" && localIsCanonicalA) {
        return { action: "busy", state: current, reason: "canonical_a_keeps_outgoing" };
      }
      if (current.status !== "outgoing_ringing") return { action: "busy", state: current, reason: "busy" };
    }
    return {
      action: "ring",
      state: Object.freeze({
        call_id: valid.call_id, status: "incoming_ringing", direction: "incoming",
        expires_at: valid.expires_at, remote_description: valid.description,
        local_description: null, video: valid.video, ice_candidates: [], updated_at: now
      })
    };
  }
  if (current !== stored) {
    return { action: "ignore", state: current, reason: "call_state_expired" };
  }
  if (!current || current.call_id !== valid.call_id || ["ended", "expired"].includes(current.status)) {
    return { action: "ignore", state: current, reason: "no_matching_active_call" };
  }
  if (type === "call_answer") {
    if (direction !== "incoming" || current.status !== "outgoing_ringing") return { action: "ignore", state: current, reason: "unexpected_answer" };
    return { action: "answer", state: Object.freeze({
      ...current, status: "connecting", expires_at: valid.expires_at,
      remote_description: valid.description, updated_at: now
    }) };
  }
  if (type === "call_ice") {
    if (current.status === "incoming_ringing" || current.status === "outgoing_ringing" || current.status === "connecting" || current.status === "connected") {
      const key = valid.candidate.candidate;
      if (current.ice_candidates.some(item => item.candidate === key)) return { action: "duplicate_ice", state: current };
      if (current.ice_candidates.length >= MAX_ICE_CANDIDATES) return { action: "ignore", state: current, reason: "ice_limit" };
      return { action: "ice", state: Object.freeze({ ...current, ice_candidates: [...current.ice_candidates, valid.candidate], updated_at: now }) };
    }
    return { action: "ignore", state: current, reason: "call_not_active" };
  }
  if (["call_reject", "call_cancel", "call_hangup"].includes(type)) {
    if (type === "call_reject" && current.status !== "outgoing_ringing") return { action: "ignore", state: current, reason: "unexpected_reject" };
    if (type === "call_cancel" && current.status !== "incoming_ringing") return { action: "ignore", state: current, reason: "unexpected_cancel" };
    return { action: type.slice(5), state: Object.freeze({ ...current, status: "ended", end_reason: valid.reason || type.slice(5), ended_at: now, updated_at: now }) };
  }
  return { action: "ignore", state: current, reason: "unsupported_transition" };
}

export function isRestorableIncomingCallState(state, now = Date.now()) {
  return !!state && typeof state === "object" &&
    state.direction === "incoming" && state.status === "incoming_ringing" &&
    typeof state.call_id === "string" && CALL_ID_RE.test(state.call_id) &&
    Number.isSafeInteger(state.expires_at) && state.expires_at > now;
}

export const PAIRWISE_CALL_MESSAGE_TYPES = Object.freeze([...CALL_TYPES]);
