/**
 * Incoming messages are authorized by the invitation issued on this device
 * and activated by the sender. The contact's grant_id is the opposite
 * direction's invitation and must not be compared with the incoming grant.
 */
export function isActiveInvitationGrant(invitation, userId) {
  return !!invitation &&
    !invitation.revoked &&
    typeof userId === "string" &&
    Array.isArray(invitation.activations) &&
    invitation.activations.some(item => item?.user_id === userId);
}


/**
 * Resolve an incoming message's grant against invitations issued locally.
 * The sender's saved contact grant may belong to the opposite direction.
 * A fallback is safe only when exactly one active local invitation belongs
 * to that sender; ambiguous matches remain rejected.
 */
export function resolveActiveInvitationGrant(invitations, userId, claimedId = null) {
  if (!Array.isArray(invitations) || typeof userId !== "string" || !userId) {
    return { ok: false, code: "SENDER_NOT_ACTIVATED" };
  }

  const active = invitations.filter(invitation =>
    typeof invitation?.id === "string" &&
    invitation.id.length > 0 &&
    isActiveInvitationGrant(invitation, userId)
  );

  const claimed = active.find(invitation => invitation.id === claimedId);
  if (claimed) return { ok: true, code: "GRANT_VALID", grant_id: claimed.id, source: "claimed_id" };
  if (active.length === 1) {
    return { ok: true, code: "GRANT_ID_RECOVERED_FROM_LOCAL_INVITATION", grant_id: active[0].id, source: "local_lookup" };
  }
  if (active.length > 1) return { ok: false, code: "AMBIGUOUS_ACTIVE_GRANTS" };
  return { ok: false, code: "SENDER_NOT_ACTIVATED" };
}
