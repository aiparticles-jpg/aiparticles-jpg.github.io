/**
 * Pure boundary between durable Inbox envelopes and page-bound signaling.
 * Keep validation and routing semantics aligned with SupabaseSecureSignaling.
 */
export function createSupabaseProtocolEvent(record, message, contact, localUserId) {
  const legacyRotationRoutingFieldsValid = message?.type === "rotation_response" &&
    (!Object.hasOwn(message.body || {}, "from") ||
      (typeof message.body.from === "string" && message.body.from.toLowerCase() === String(record?.sender_id || "").toLowerCase())) &&
    (!Object.hasOwn(message.body || {}, "to") ||
      (typeof message.body.to === "string" && message.body.to.toLowerCase() === String(localUserId || "").toLowerCase()));
  const hasRoutingFields = !!message?.body &&
    (Object.hasOwn(message.body, "from") || Object.hasOwn(message.body, "to"));
  if (!record || typeof record.sender_id !== "string" || !contact ||
      contact.user_id?.toLowerCase() !== record.sender_id.toLowerCase() ||
      !message || message.seq == null || typeof message.type !== "string" ||
      !message.body || typeof message.body !== "object" || Array.isArray(message.body) ||
      (hasRoutingFields && !legacyRotationRoutingFieldsValid) ||
      typeof record.created_at !== "string") {
    return null;
  }

  const eventId = "supabase:" + record.sender_id + ":" + message.seq;
  const payload = { ...message.body, from: contact.user_id, to: localUserId };
  const event = {
    id: eventId,
    time: Date.parse(record.created_at) / 1000,
    message: JSON.stringify({ v: 1, type: message.type, payload })
  };

  return {
    event,
    route: message.type === "text" || message.type === "delivered" ? "chat" : "signaling"
  };
}
