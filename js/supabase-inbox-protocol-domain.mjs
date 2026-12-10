const UUID_RE = /^[0-9a-f-]{36}$/i;

/**
 * Pure validation for authenticated, decrypted VoiceLink protocol payloads.
 * Keep this independent of DOM, storage, signaling state and network APIs so
 * the exact same gate can run in a page or SharedWorker.
 */
export function validateSupabaseProtocolPayload(type, payload, now = Date.now()) {
  const uuid = value => typeof value === "string" && UUID_RE.test(value);
  if (!payload || payload.from === undefined || payload.to === undefined) return false;

  if (payload.rotation_request &&
      (!uuid(payload.rotation_request.rotation_id) ||
       typeof payload.rotation_request.public_key !== "string" ||
       payload.rotation_request.public_key.length > 1000)) return false;

  const timestamp = value => Number.isSafeInteger(Number(value)) &&
    Number(value) >= 0 && Number(value) <= now + 300000;

  if (type === "text") {
    return uuid(payload.message_id) && timestamp(payload.created_at) &&
      typeof payload.text === "string" && payload.text.trim().length > 0 &&
      payload.text.length <= 2000;
  }
  if (type === "delivered") return uuid(payload.message_id) && timestamp(payload.created_at);
  if (type === "hello") return uuid(payload.sid) && Number.isFinite(Number(payload.expiresAt));
  if (type === "answer" || type === "hangup") return uuid(payload.sid);
  if (type === "cancel" || type === "reject") {
    return uuid(payload.sid) && Number.isFinite(Number(payload.expiresAt));
  }
  if (type === "rotation_response") {
    return uuid(payload.rotation_id) && typeof payload.encrypted_key === "string";
  }
  if (type === "key_recovery") {
    return uuid(payload.recovery_id) &&
      typeof payload.shared_secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(payload.shared_secret) &&
      typeof payload.fingerprint === "string" && /^[0-9a-f]{16}$/.test(payload.fingerprint) &&
      timestamp(payload.created_at);
  }
  if (type === "data") {
    return uuid(payload.sid) && !!payload.signal &&
      typeof payload.signal === "object" && !Array.isArray(payload.signal);
  }
  return false;
}
