const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Promote a received pending key only after an inbox message authenticated
 * with that key has also passed the contact grant check.
 */
export function createPendingKeyPromotion(contact, now = Date.now()) {
  if (!contact || typeof contact !== "object" ||
      typeof contact.invitation_id !== "string" || !SECRET_RE.test(contact.invitation_id) ||
      typeof contact.pending_secret !== "string" || !SECRET_RE.test(contact.pending_secret) ||
      contact.pending_secret === contact.invitation_id ||
      typeof contact.pending_rotation_id !== "string" || !UUID_RE.test(contact.pending_rotation_id) ||
      contact.rotation_response_id !== contact.pending_rotation_id ||
      contact.previous_secret ||
      !Number.isFinite(now) || now < 0) return null;

  return {
    previous_secret: contact.invitation_id,
    previous_secret_at: now,
    invitation_id: contact.pending_secret,
    shared_secret_created_at: now,
    pending_secret: null,
    pending_rotation_id: null,
    rotation_response_id: null,
    rotation_response_ciphertext: null
  };
}


const MAX_HISTORICAL_SECRETS = 8;

/**
 * Add a separately authenticated historical key without replacing any active
 * slot. The caller must verify the sender grant and key fingerprint first.
 */
export function createHistoricalSecretRecovery(contact, {
  secret, fingerprint, recoveryId, now = Date.now()
} = {}) {
  if (!contact || typeof contact !== "object" ||
      typeof secret !== "string" || !SECRET_RE.test(secret) ||
      typeof fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(fingerprint) ||
      typeof recoveryId !== "string" || !UUID_RE.test(recoveryId) ||
      !Number.isFinite(now) || now < 0) return null;

  if (secret === contact.invitation_id ||
      secret === contact.previous_secret ||
      secret === contact.pending_secret) return null;

  const existing = Array.isArray(contact.historical_secrets)
    ? contact.historical_secrets.filter(item =>
        item && typeof item.secret === "string" && SECRET_RE.test(item.secret) &&
        typeof item.fingerprint === "string" && /^[0-9a-f]{16}$/.test(item.fingerprint) &&
        typeof item.recovery_id === "string" && UUID_RE.test(item.recovery_id) &&
        Number.isFinite(Number(item.received_at)))
    : [];
  if (existing.some(item => item.secret === secret || item.recovery_id === recoveryId)) return null;

  return {
    historical_secrets: [
      ...existing.slice(-(MAX_HISTORICAL_SECRETS - 1)),
      { secret, fingerprint, recovery_id: recoveryId, received_at: now }
    ]
  };
}
