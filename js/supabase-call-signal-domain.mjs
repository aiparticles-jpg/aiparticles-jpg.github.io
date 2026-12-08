// Pure arbitration for simultaneous outgoing/incoming call attempts.
// User IDs are validated by the signaling layer before this decision is made.
export function resolveCrossedCallArbitration(localUserId, peerUserId) {
  if (typeof localUserId !== "string" || !localUserId || typeof peerUserId !== "string" || !peerUserId || localUserId === peerUserId) {
    throw new TypeError("Crossed-call arbitration requires two distinct user IDs.");
  }
  return localUserId < peerUserId ? "keep_outgoing" : "yield_to_incoming";
}
