import { createHistoricalSecretRecovery } from "./supabase-key-rotation.mjs";
import { validateSupabaseProtocolPayload } from "./supabase-inbox-protocol-domain.mjs";

/** Validate and persist a historical E2EE key without changing the active key. */
export async function processSupabaseHistoricalKeyRecovery({
  peer, localUserId, payload, getContact, verifyGrant,
  fingerprintSecret, updateContact, now = Date.now, onDebug = () => {}
} = {}) {
  const uuid = value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
  const timestamp = Number(payload?.created_at);
  const checks = {
    peer_valid: typeof peer === "string" && uuid(peer) && peer !== localUserId,
    payload_object: !!payload && typeof payload === "object" && !Array.isArray(payload),
    recovery_id_valid: uuid(payload?.recovery_id),
    shared_secret_format_valid: typeof payload?.shared_secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(payload.shared_secret),
    fingerprint_format_valid: typeof payload?.fingerprint === "string" && /^[0-9a-f]{16}$/.test(payload.fingerprint),
    created_at_valid: Number.isSafeInteger(timestamp) && timestamp >= 0 && timestamp <= now() + 300000,
    sender_matches: payload?.from === peer,
    recipient_matches: payload?.to === localUserId,
    rotation_request_valid: !payload?.rotation_request ||
      (uuid(payload.rotation_request.rotation_id) && typeof payload.rotation_request.public_key === "string" && payload.rotation_request.public_key.length <= 1000)
  };
  const failed = Object.keys(checks).filter(key => !checks[key]);
  if (failed.length || !validateSupabaseProtocolPayload("key_recovery", payload)) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer=" + String(peer || "").slice(0, 8) +
      "; reason=invalid_payload; failed_checks=" + JSON.stringify(failed.length ? failed : ["protocol_validator"]) + ".");
    return { accepted: false, code: "INVALID_PAYLOAD" };
  }
  if (typeof verifyGrant !== "function" || typeof fingerprintSecret !== "function" ||
      typeof getContact !== "function" || typeof updateContact !== "function") {
    return { accepted: false, code: "MISSING_DEPENDENCY" };
  }
  const grant = await verifyGrant(payload);
  if (!grant?.ok) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer=" + peer.slice(0, 8) + "; reason=grant_rejected; grant=" + String(grant?.code || "unknown") + ".");
    return { accepted: false, code: "GRANT_REJECTED" };
  }
  let expected;
  try {
    expected = await fingerprintSecret({ sharedSecret: payload.shared_secret, senderId: peer, recipientId: localUserId });
  } catch (error) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer=" + peer.slice(0, 8) + "; reason=fingerprint_calculation_failed; error_name=" + String(error?.name || "unknown") + ".");
    return { accepted: false, code: "FINGERPRINT_FAILED" };
  }
  if (expected !== payload.fingerprint) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer=" + peer.slice(0, 8) + "; reason=fingerprint_mismatch; received=" + payload.fingerprint + "; calculated=" + expected + ".");
    return { accepted: false, code: "FINGERPRINT_MISMATCH" };
  }
  const contact = await getContact(peer);
  if (!contact) return { accepted: false, code: "CONTACT_NOT_FOUND" };
  const alreadyPresent = payload.shared_secret === contact.invitation_id ||
    payload.shared_secret === contact.previous_secret ||
    payload.shared_secret === contact.pending_secret ||
    (Array.isArray(contact.historical_secrets) && contact.historical_secrets.some(item => item?.secret === payload.shared_secret));
  if (alreadyPresent) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY ALREADY PRESENT: peer=" + peer.slice(0, 8) + "; fingerprint=" + expected + ".");
    return { accepted: true, duplicate: true };
  }
  const patch = createHistoricalSecretRecovery(contact, {
    secret: payload.shared_secret, fingerprint: expected, recoveryId: payload.recovery_id, now: timestamp
  });
  if (!patch) {
    onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer=" + peer.slice(0, 8) +
      "; reason=historical_store_rejected; active_key_unchanged=true.");
    return { accepted: false, code: "HISTORICAL_STORE_REJECTED" };
  }
  await updateContact(peer, patch);
  onDebug("[e2ee] HISTORICAL KEY RECOVERY ACCEPTED: peer=" + peer.slice(0, 8) +
    "; fingerprint=" + expected + "; historical_key_count=" + patch.historical_secrets.length + "; active_key_unchanged=true.");
  return { accepted: true, duplicate: false, fingerprint: expected };
}
