import { validatePairwiseCallMessage } from "./pairwise-call-domain-v2.mjs?v=2";

const OFFER_TTL_MS = 45_000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const CALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeCandidate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.candidate !== "string" || !value.candidate.trim() ||
      value.candidate.length > 4096) {
    throw new TypeError("Invalid pairwise ICE candidate: candidate string is missing, empty, or too long.");
  }
  const sdpMid = typeof value.sdpMid === "string" && value.sdpMid.length <= 128
    ? value.sdpMid : null;
  const sdpMLineIndex = Number.isInteger(value.sdpMLineIndex) &&
    value.sdpMLineIndex >= 0 && value.sdpMLineIndex <= 255
    ? value.sdpMLineIndex : null;
  return { candidate: value.candidate, sdpMid, sdpMLineIndex };
}

/**
 * Adapts WebRtcAudio's SDP/ICE batches to encrypted pairwise v2 Inbox messages.
 * The caller supplies a Worker-backed publish(type, body) function; no peer
 * UUID, Supabase identity, or raw routing identifier is accepted here.
 */
export function createPairwiseCallSignalingTransport({ callId, video = false, publish, now = () => Date.now() }) {
  if (typeof callId !== "string" || !CALL_ID_RE.test(callId)) throw new TypeError("Invalid pairwise call id.");
  if (typeof publish !== "function") throw new TypeError("Pairwise call publisher is required.");
  let offerSent = false;
  let answerSent = false;
  let closed = false;

  async function send(type, body) {
    if (closed) throw new Error("Pairwise call signaling transport is closed.");
    validatePairwiseCallMessage(type, body, now());
    return publish(type, body);
  }

  async function sendSignal(payload = {}) {
    if (closed) throw new Error("Pairwise call signaling transport is closed.");
    const description = payload.description;
    if (description) {
      if (description.type === "offer") {
        if (offerSent) throw new Error("Pairwise call offer was already sent.");
        const body = {
          call_id: callId, expires_at: now() + OFFER_TTL_MS,
          description: { type: "offer", sdp: description.sdp }, video: !!video
        };
        await send("call_offer", body);
        offerSent = true;
      } else if (description.type === "answer") {
        if (answerSent) throw new Error("Pairwise call answer was already sent.");
        const body = {
          call_id: callId, expires_at: now() + SESSION_TTL_MS,
          description: { type: "answer", sdp: description.sdp }
        };
        await send("call_answer", body);
        answerSent = true;
      } else {
        throw new TypeError("Unsupported pairwise WebRTC description type.");
      }
    }
    const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
    for (const candidate of candidates) {
      await send("call_ice", {
        call_id: callId, expires_at: now() + SESSION_TTL_MS, candidate: normalizeCandidate(candidate)
      });
    }
    if (payload.candidate) {
      await send("call_ice", {
        call_id: callId, expires_at: now() + SESSION_TTL_MS, candidate: normalizeCandidate(payload.candidate)
      });
    }
    // End-of-candidates is intentionally not signaled: the current v2
    // message contract carries concrete ICE candidates only.
    return true;
  }

  async function sendControl(type, reason = "") {
    if (!["call_reject", "call_cancel", "call_hangup"].includes(type)) {
      throw new TypeError("Unsupported pairwise call control type.");
    }
    const body = { call_id: callId, expires_at: now() + SESSION_TTL_MS };
    if (reason) body.reason = String(reason).slice(0, 120);
    return send(type, body);
  }

  return Object.freeze({
    callId,
    sendSignal,
    sendControl,
    close() { closed = true; }
  });
}
