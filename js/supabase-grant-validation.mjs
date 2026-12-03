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
