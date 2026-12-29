const USER_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Persist a validated incoming cancellation before the page-owned call/UI
// handler runs. This makes the cancellation survive a tab closing mid-ACK.
export async function persistIncomingSupabaseCallCancellation({
  type, payload, localUserId, savePendingCallDecision, now = Date.now()
}) {
  if (type !== "cancel") return false;
  const recipient = String(localUserId || "").toLowerCase();
  const sender = String(payload?.from || "").toLowerCase();
  const receivedAt = Number(now);
  const expiresAt = Number(payload?.expiresAt);
  if (!USER_ID_UUID_RE.test(recipient) || !USER_ID_UUID_RE.test(sender) ||
      recipient === sender || payload?.to?.toLowerCase() !== recipient ||
      typeof payload?.sid !== "string" || !payload.sid || payload.sid.length > 128 ||
      !Number.isFinite(receivedAt) || !Number.isFinite(expiresAt) ||
      typeof savePendingCallDecision !== "function") {
    throw new TypeError("A validated incoming call cancellation and persistence function are required.");
  }
  if (receivedAt > expiresAt) return false;
  await savePendingCallDecision({
    userId: recipient, peerId: sender, sid: payload.sid,
    expiresAt, receivedAt, kind: "cancel"
  });
  return true;
}
