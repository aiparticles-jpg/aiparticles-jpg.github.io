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
