const SURROGATE_RE = /^[0-9a-f]{16}$/;
const PAIRWISE_CALL_TYPES = new Set(["call_offer", "call_answer", "call_reject", "call_cancel", "call_ice", "call_hangup"]);
const SEQUENCE_RE = /^(-1|0|[1-9][0-9]{0,19})$/;

function sequence(value, allowZero = false, allowMinusOne = false) {
  const text = String(value);
  const pattern = allowMinusOne ? SEQUENCE_RE
    : allowZero ? /^(0|[1-9][0-9]{0,19})$/ : /^[1-9][0-9]{0,19}$/;
  if (!pattern.test(text)) throw new TypeError("Invalid pairwise sequence.");
  return text;
}

export function createPairwiseSharedWorkerInboxProcessor(deps) {
  const required = [
    "fetchInbox", "listContacts", "readCursor", "writeCursor",
    "persistPending", "acceptTransportRow", "listPending", "deletePending",
    "advanceIncomingSequence", "persistConversationEvent", "sendDeliveryReceipt", "updateDelivery", "quarantine"
  ];
  for (const name of required) {
    if (typeof deps?.[name] !== "function") throw new TypeError("Missing pairwise Inbox dependency: " + name);
  }
  let runningPromise = null;
  let requested = false;
  const diagnostic = (event, details = {}) => {
    try { deps.onDiagnostic?.({ event, ...details }); } catch {}
  };

  const processingFailureReason = error => {
    const code = String(error?.code || error?.name || "processing_error")
      .replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 48) || "processing_error";
    const detail = String(error?.message || "").replace(/[\r\n\t]/g, " ").slice(0, 220);
    return code + (detail ? ":" + detail : "");
  };

  async function processAccepted(contact, row) {
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    const inboxSeq = sequence(row.inbox_seq, true);
    const senderSeq = sequence(row.sender_seq, true);
    const quarantine = async reason => {
      if (!deps.isContactBlocked?.(contact.contact_surrogate)) await deps.quarantine(row, reason);
      await deps.deletePending(inboxSeq);
    };
    let message = row.message;
    diagnostic("decrypt_started", { inbox_seq: inboxSeq, sender_seq: senderSeq, contact_surrogate: contact.contact_surrogate });
    if (!message && typeof deps.decryptMessage === "function") {
      try {
        message = await deps.decryptMessage(contact, row);
        diagnostic("decrypt_succeeded", { inbox_seq: inboxSeq, message_type: message?.type || "invalid" });
      } catch (error) {
        if (deps.isContactBlocked?.(contact.contact_surrogate)) {
          await deps.deletePending(inboxSeq);
          return false;
        }
        // The transport row and both transport cursors are already durable.
        // Keep the encrypted pending row for a later retry; never roll back
        // transport acceptance because decryption or inner processing failed.
        await deps.quarantine(row, processingFailureReason(error));
        return false;
      }
    }
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    if (!message || typeof message !== "object" || Array.isArray(message) ||
        typeof message.type !== "string" || !message.body || typeof message.body !== "object" ||
        Array.isArray(message.body)) {
      await quarantine("invalid_pairwise_message");
      return false;
    }
    let innerSeq;
    try { innerSeq = sequence(message.seq, false); }
    catch { await quarantine("invalid_internal_message_sequence"); return false; }
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    if (typeof row.push_permission_ciphertext === "string" && typeof deps.handlePushPermission === "function") {
      await deps.handlePushPermission({ contact, row, message });
    }
    if (message.type === "text") {
      const text = typeof message.body.text === "string" ? message.body.text.trim() : "";
      const id = typeof message.body.message_id === "string" ? message.body.message_id : "";
      if (!id || !text || text.length > 2000) {
        await quarantine("invalid_pairwise_text");
        return false;
      }
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      await deps.persistConversationEvent({
        id, contact_surrogate: contact.contact_surrogate, type: "text",
        direction: "incoming", text,
        created_at: new Date(row.created_at).toISOString()
      });
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      await deps.sendDeliveryReceipt(contact, id);
      deps.onConversationUpdated?.(contact.contact_surrogate, "message");
    } else if (message.type === "delivered") {
      const id = typeof message.body.message_id === "string" ? message.body.message_id : "";
      if (!id) {
        await quarantine("invalid_pairwise_delivery_receipt");
        return false;
      }
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      await deps.updateDelivery(contact.contact_surrogate, id, "delivered", row.created_at);
      deps.onConversationUpdated?.(contact.contact_surrogate, "delivery");
    } else if (message.type === "PAIRWISE_CONTACT_LINKED") {
      diagnostic("contact_linked_received", { inbox_seq: inboxSeq, sender_seq: senderSeq, contact_surrogate: contact.contact_surrogate });
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      const keys = Object.keys(message.body).sort();
      if (keys.length !== 1 || keys[0] !== "invitation_id" ||
          typeof message.body.invitation_id !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(message.body.invitation_id) ||
          typeof deps.handleContactLinked !== "function" ||
          await deps.handleContactLinked({ contact, row, message }) !== true) {
        await quarantine("invalid_pairwise_contact_linked");
        diagnostic("contact_linked_rejected", { inbox_seq: inboxSeq, contact_surrogate: contact.contact_surrogate });
        return false;
      }
      diagnostic("contact_linked_validated", { inbox_seq: inboxSeq, contact_surrogate: contact.contact_surrogate });
      deps.onContactLinked?.(contact.contact_surrogate);
    } else if (PAIRWISE_CALL_TYPES.has(message.type) && typeof deps.handleCallMessage === "function") {
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      await deps.handleCallMessage({ contact, row, message, senderSeq, inboxSeq });
      deps.onCallUpdated?.(contact.contact_surrogate, message.type, message.body.call_id);
    } else {
      await quarantine("unsupported_pairwise_message_type");
      return false;
    }

    // Internal message.seq remains owned by the existing conversation logic.
    // It is never compared with or substituted for the transport sender_seq.
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    await deps.advanceIncomingSequence(contact.contact_surrogate, innerSeq);
    await deps.deletePending(inboxSeq);
    return true;
  }

  function drain() {
    if (runningPromise) {
      requested = true;
      const active = runningPromise;
      return active.then(result => requested ? drain() : result);
    }
    const run = (async () => {
      let processed = 0;
      let pendingGap = false;
      do {
        requested = false;
        const contacts = await deps.listContacts();
        const bySurrogate = new Map();
        for (const contact of contacts) {
          if (!contact || !SURROGATE_RE.test(contact.contact_surrogate) ||
              bySurrogate.has(contact.contact_surrogate)) {
            throw new Error("Invalid or duplicate local pairwise contact.");
          }
          bySurrogate.set(contact.contact_surrogate, contact);
        }
        let cursor = sequence(await deps.readCursor(), true, true);
        diagnostic("fetch_started", { cursor, local_contact_count: contacts.length, limit: 500 });
        const rows = await deps.fetchInbox(contacts, cursor, 500);
        const rowSequences = rows.map(row => String(row?.inbox_seq ?? "")).filter(value => /^(0|[1-9][0-9]*)$/.test(value));
        diagnostic("fetch_completed", {
          cursor, fetched_count: rows.length,
          min_inbox_seq: rowSequences.length ? rowSequences.reduce((a,b) => BigInt(a) < BigInt(b) ? a : b) : null,
          max_inbox_seq: rowSequences.length ? rowSequences.reduce((a,b) => BigInt(a) > BigInt(b) ? a : b) : null
        });
        for (const row of rows) {
          const inboxSeq = sequence(row?.inbox_seq, true);
          if (BigInt(inboxSeq) <= BigInt(cursor)) continue;
          // The recipient Inbox sequence is global across contacts. Permanent
          // pair deletion physically removes that pair's rows, so gaps are
          // expected. fetchInbox is an ordered authoritative DB query: every
          // surviving row after the cursor is returned, and the cursor may
          // safely advance to the next surviving row.
          try {
            sequence(row.sender_seq, true);
          } catch {
            await deps.quarantine(row, "invalid_sender_sequence");
            cursor = inboxSeq;
            await deps.writeCursor(cursor);
            continue;
          }
          let contact = bySurrogate.get(row.sender_surrogate);
          if (!contact && typeof deps.resolveUnknownContact === "function") {
            diagnostic("unknown_sender_resolution_started", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate });
            contact = await deps.resolveUnknownContact(row);
            diagnostic("unknown_sender_resolution_completed", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate, resolved: !!contact });
            if (contact) {
              bySurrogate.set(contact.contact_surrogate, contact);
              contacts.push(contact);
            }
          }
          if (!deps.isContactDeleted?.(row.sender_surrogate)) {
            await deps.persistPending(row);
            diagnostic("pending_persisted", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate, contact_resolved: !!contact });
          } else {
            diagnostic("row_ignored_deleted_contact", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate });
          }
          cursor = inboxSeq;
          await deps.writeCursor(cursor);
        }

        for (const contact of contacts) {
          if (deps.isContactBlocked?.(contact.contact_surrogate)) continue;
          const pending = await deps.listPending(contact.contact_surrogate);
          pending.sort((a, b) => BigInt(a.sender_seq) < BigInt(b.sender_seq) ? -1 : BigInt(a.sender_seq) > BigInt(b.sender_seq) ? 1 : 0);
          for (const row of pending) {
            if (row.transport_accepted !== true) {
              const status = await deps.acceptTransportRow(contact.contact_surrogate, row.inbox_seq, row.sender_seq);
              if (status === "duplicate") continue;
              if (status === "invalid_initial") {
                await deps.quarantine(row, "invalid_initial_sender_sequence");
                await deps.deletePending(row.inbox_seq);
                continue;
              }
              if (status !== "accepted") continue;
            }
          }
          const accepted = await deps.listPending(contact.contact_surrogate);
          if (accepted.some(item => item.transport_accepted !== true)) pendingGap = true;
          for (const row of accepted.filter(item => item.transport_accepted === true)
            .sort((a, b) => BigInt(a.sender_seq) < BigInt(b.sender_seq) ? -1 : BigInt(a.sender_seq) > BigInt(b.sender_seq) ? 1 : 0)) {
            if (deps.isContactBlocked?.(contact.contact_surrogate)) break;
            try {
              if (await processAccepted(contact, row)) {
                processed++;
                diagnostic("message_processed", { inbox_seq: row.inbox_seq, sender_seq: row.sender_seq });
              }
            } catch (error) {
              await deps.quarantine(row, processingFailureReason(error));
            }
          }
        }
        if (rows.length >= 500) requested = true;
        if (!requested) break;
      } while (requested);
      const finalCursor = await deps.readCursor();
      diagnostic("drain_completed", { status: pendingGap ? "pending_gap" : "ok", processed, cursor: finalCursor });
      return { status: pendingGap ? "pending_gap" : "ok", processed, cursor: finalCursor };
    })();
    const wrapped = run.finally(() => {
      if (runningPromise === wrapped) runningPromise = null;
    });
    runningPromise = wrapped;
    return wrapped;
  }
  return Object.freeze({ drain });
}
