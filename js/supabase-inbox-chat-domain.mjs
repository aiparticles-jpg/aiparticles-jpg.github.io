import { validateSupabaseProtocolPayload } from "./supabase-inbox-protocol-domain.mjs";

/**
 * Shared orchestration for authenticated chat messages and delivery receipts.
 * Input is the exact page event produced by createSupabaseProtocolEvent().
 * Side effects remain injected so this boundary can be tested independently.
 */
export async function processSupabaseChatInboxEvent({
  event,
  localUserId,
  verifyPayload,
  saveIncomingText,
  sendDeliveryReceipt,
  saveDeliveryReceipt,
  rememberSeen,
  now = Date.now()
} = {}) {
  if (!event?.id || typeof event.message !== "string" ||
      typeof localUserId !== "string" ||
      typeof verifyPayload !== "function" ||
      typeof rememberSeen !== "function") {
    throw new TypeError("A routed VoiceLink protocol event and processing dependencies are required.");
  }

  let message;
  try { message = JSON.parse(event.message); }
  catch { throw new Error("Routed VoiceLink protocol event contains invalid JSON."); }

  if (message?.v !== 1 || !["text", "delivered"].includes(message.type)) {
    throw new Error("Routed VoiceLink protocol event is not a supported chat message.");
  }
  const payload = message.payload;
  if (!payload || payload.to !== localUserId ||
      typeof payload.from !== "string" || payload.from === localUserId ||
      !validateSupabaseProtocolPayload(message.type, payload, now)) {
    throw new Error("Chat Inbox payload failed structural validation.");
  }

  const verified = await verifyPayload(message.type, payload);
  if (verified !== true) {
    throw new Error("Chat Inbox payload failed authentication or contact-grant validation.");
  }

  if (message.type === "text") {
    if (typeof saveIncomingText !== "function" || typeof sendDeliveryReceipt !== "function") {
      throw new TypeError("Text-message persistence and receipt dependencies are required.");
    }
    const saved = await saveIncomingText(payload, event);
    if (saved !== true) throw new Error("Incoming text was not durably saved.");

    let receiptSent = false;
    try {
      await sendDeliveryReceipt({
        message_id: payload.message_id,
        from: localUserId,
        to: payload.from,
        created_at: now
      });
      receiptSent = true;
    } catch {
      // Match existing behavior: a failed receipt send does not undo saved text.
    }
    rememberSeen(event.id);
    return { type: "text", saved: true, receiptSent };
  }

  if (typeof saveDeliveryReceipt !== "function") {
    throw new TypeError("Delivery-receipt persistence dependency is required.");
  }
  const deliveryEvent = {
    contact_user_id: payload.from,
    message_id: payload.message_id,
    delivered_at: new Date(Number(payload.created_at) || now).toISOString()
  };
  await saveDeliveryReceipt(deliveryEvent, event);
  rememberSeen(event.id);
  return { type: "delivered", saved: true };
}
