const SURROGATE_RE = /^[0-9a-f]{64}$/;
const PAIRWISE_CALL_TYPES = new Set(["call_offer", "call_answer", "call_reject", "call_cancel", "call_ice", "call_hangup"]);
const SEQUENCE_RE = /^(0|[1-9][0-9]{0,19})$/;

function sequence(value, allowZero = false) {
  const text = String(value);
  if (!(allowZero ? SEQUENCE_RE : /^[1-9][0-9]{0,19}$/).test(text)) {
    throw new TypeError("Invalid pairwise Inbox sequence.");
  }
  return text;
}

/**
 * SharedWorker-owned pairwise Inbox drain. The durable server RPC is the
 * source of truth; Realtime only wakes this processor. All persistence and
 * sequence/cursor commits are injected so the ordering contract is testable.
 */
export function createPairwiseSharedWorkerInboxProcessor(deps) {
  const required = [
    "fetchInbox", "listContacts", "readCursor", "writeCursor",
    "readIncomingSequence", "advanceIncomingSequence",
    "persistConversationEvent", "updateDelivery", "quarantine"
  ];
  for (const name of required) {
    if (typeof deps?.[name] !== "function") throw new TypeError("Missing pairwise Inbox dependency: " + name);
  }
  let running = false;
  let requested = false;

  async function drain() {
    if (running) {
      requested = true;
      return { status: "coalesced", processed: 0 };
    }
    running = true;
    let processed = 0;
    try {
      do {
        requested = false;
        const contacts = await deps.listContacts();
        if (!contacts.length) break;
        const bySurrogate = new Map();
        for (const contact of contacts) {
          if (!contact || !SURROGATE_RE.test(contact.contact_surrogate) ||
              bySurrogate.has(contact.contact_surrogate)) {
            throw new Error("Invalid or duplicate local pairwise contact.");
          }
          bySurrogate.set(contact.contact_surrogate, contact);
        }
        let cursor = sequence(await deps.readCursor(), true);
        const rows = await deps.fetchInbox(contacts, cursor, 500);
        for (const row of rows) {
          const recipientSeq = sequence(row?.recipient_seq);
          if (BigInt(recipientSeq) <= BigInt(cursor)) continue;
          if (BigInt(recipientSeq) !== BigInt(cursor) + 1n) {
            throw new Error("pairwise_inbox_recipient_sequence_gap");
          }
          const contact = bySurrogate.get(row.sender_surrogate);
          if (!contact || row.conversation_context !== contact.conversation_context) {
            await deps.quarantine(row, "unknown_contact_or_context");
            cursor = recipientSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          const message = row.message;
          const senderSeq = sequence(row.sender_seq);
          const previous = sequence(await deps.readIncomingSequence(contact.contact_surrogate), true);
          if (BigInt(senderSeq) <= BigInt(previous)) {
            cursor = recipientSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          if (BigInt(senderSeq) !== BigInt(previous) + 1n) {
            await deps.quarantine(row, "sender_sequence_gap");
            cursor = recipientSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          if (!message || typeof message !== "object" || Array.isArray(message) ||
              typeof message.type !== "string" || !message.body || typeof message.body !== "object" ||
              Array.isArray(message.body)) {
            await deps.quarantine(row, "invalid_pairwise_message");
            cursor = recipientSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          if (row.has_push_bootstrap === true && typeof deps.handlePushBootstrap === "function") {
            await deps.handlePushBootstrap({ contact, row, message });
          }
          if (message.type === "text") {
            const text = typeof message.body.text === "string" ? message.body.text.trim() : "";
            const id = typeof message.body.message_id === "string" ? message.body.message_id : "";
            if (!id || !text || text.length > 2000) {
              await deps.quarantine(row, "invalid_pairwise_text");
              cursor = recipientSeq;
              await deps.writeCursor(cursor);
              continue;
            }
            await deps.persistConversationEvent({
              id, contact_surrogate: contact.contact_surrogate, type: "text",
              direction: "incoming", text,
              created_at: new Date(row.created_at).toISOString()
            });
            deps.onConversationUpdated?.(contact.contact_surrogate, "message");
          } else if (message.type === "delivered") {
            const id = typeof message.body.message_id === "string" ? message.body.message_id : "";
            if (!id) {
              await deps.quarantine(row, "invalid_pairwise_delivery_receipt");
              cursor = recipientSeq;
              await deps.writeCursor(cursor);
              continue;
            }
            await deps.updateDelivery(contact.contact_surrogate, id, "delivered", row.created_at);
            deps.onConversationUpdated?.(contact.contact_surrogate, "delivery");
          } else if (PAIRWISE_CALL_TYPES.has(message.type) && typeof deps.handleCallMessage === "function") {
            // The injected handler must durably commit the state transition before
            // this sender sequence and recipient cursor can advance.
            await deps.handleCallMessage({
              contact, row, message, senderSeq, recipientSeq
            });
            deps.onCallUpdated?.(contact.contact_surrogate, message.type, message.body.call_id);
          } else {
            await deps.quarantine(row, "unsupported_pairwise_message_type");
            cursor = recipientSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          const advanced = await deps.advanceIncomingSequence(contact.contact_surrogate, senderSeq);
          if (!advanced) throw new Error("pairwise_sender_sequence_commit_failed");
          cursor = recipientSeq;
          await deps.writeCursor(cursor);
          processed++;
        }
        if (rows.length < 500) break;
        requested = true;
      } while (requested);
      return { status: "ok", processed, cursor: await deps.readCursor() };
    } finally {
      running = false;
    }
  }
  return Object.freeze({ drain });
}
