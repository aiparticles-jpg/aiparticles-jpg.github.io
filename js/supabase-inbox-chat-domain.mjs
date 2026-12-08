import { validateSupabaseProtocolPayload } from "./supabase-inbox-protocol-domain.mjs";

/**
 * Shared orchestration for authenticated chat messages and delivery receipts.
 * All side effects are injected so this module is usable in a Worker and testable
 * without browser globals, IndexedDB, Supabase, or UI callbacks.
 */
export async function processSupabaseChatInboxEvent({
  record,
  message,
  localUserId,
  verifyPayload,
  saveIncomingText,
  sendDeliveryReceipt,
  saveDeliveryReceipt,
  rememberSeen,
  now = Date.now()
} = {}) {
  if (!record?.id || !message || message.v !== 1 ||
      !["text", "delivered"].includes(message.type) ||
      typeof verifyPayload !== "function" ||
      typeof rememberSeen !== "function") {
    throw new TypeError("A valid chat Inbox event and processing dependencies are required.");
  }

  const payload = message.payload;
  if (!payload || payload.to !== localUserId ||
      typeof payload.from !== "string" || payload.from === localUserId ||
      !validateSupabaseProtocolPayload(message.type, payload, now)) {
    throw new Error("Chat Inbox payload failed structural validation.");
  }

  const verified = await verifyPayload(message.type, payload);
  if (verified !== true) throw new Error("Chat Inbox payload failed authentication or contact-grant validation.");

  if (message.type === "text") {
    if (typeof saveIncomingText !== "function" || typeof sendDeliveryReceipt !== "function") {
      throw new TypeError("Text-message persistence and receipt dependencies are required.");
    }
    const saved = await saveIncomingText(payload);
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
      // Preserve existing behavior: message is stored and the Inbox row may commit;
      // the delivery receipt transport has its own outbox/retry path.
    }
    rememberSeen(record.id);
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
  await saveDeliveryReceipt(deliveryEvent);
  rememberSeen(record.id);
  return { type: "delivered", saved: true };
}
