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
    "advanceIncomingSequence", "persistConversationEvent", "sendDeliveryReceipt", "updateDelivery"
  ];
  for (const name of required) {
    if (typeof deps?.[name] !== "function") throw new TypeError("Missing pairwise Inbox dependency: " + name);
  }
  let runningPromise = null;
  let requested = false;
  const diagnostic = (event, details = {}) => {
    try { deps.onDiagnostic?.({ event, ...details }); } catch {}
  };

  async function processAccepted(contact, row) {
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    const inboxSeq = sequence(row.inbox_seq, true);
    const senderSeq = sequence(row.sender_seq, true);
    let linkedInvitationId = null;
    let message = row.message;
    diagnostic("decrypt_started", { inbox_seq: inboxSeq, sender_seq: senderSeq, contact_surrogate: contact.contact_surrogate });
    if (!message && typeof deps.decryptMessage === "function") {
      try {
        message = await deps.decryptMessage(contact, row);
        diagnostic("decrypt_succeeded", {
          inbox_seq: inboxSeq, message_type: message?.type || "invalid",
          key_fingerprint: message?.__pairwise_key_diagnostic?.key_sha256 || null,
          derived_key_fingerprint: message?.__pairwise_key_diagnostic?.derived_key_sha256 || null,
          key_slot: message?.__pairwise_key_diagnostic?.slot || null,
          rotation: message?.__pairwise_key_transition?.rotation === true
        });
      } catch (error) {
        diagnostic("decrypt_failed", { inbox_seq: inboxSeq, sender_seq: senderSeq,
          error_name: String(error?.name || "Error"), error_message: String(error?.message || error).slice(0, 300),
          error_code: error?.code == null ? null : String(error.code).slice(0, 100) });
        return false;
      }
    }
    if (deps.isContactBlocked?.(contact.contact_surrogate)) {
      diagnostic("message_processing_stopped", { inbox_seq: inboxSeq, reason: "contact_blocked_after_decrypt" });
      return false;
    }
    if (!message || typeof message !== "object" || Array.isArray(message) ||
        typeof message.type !== "string" || !message.body || typeof message.body !== "object" ||
        Array.isArray(message.body)) {
      return false;
    }
    let innerSeq;
    try { innerSeq = sequence(message.seq, false); }
    catch (error) {
      diagnostic("message_rejected", { inbox_seq: inboxSeq, reason: "invalid_inner_sequence", error_message: String(error?.message || error).slice(0, 200) });
      return false;
    }
    if (deps.isContactBlocked?.(contact.contact_surrogate)) {
      diagnostic("message_processing_stopped", { inbox_seq: inboxSeq, reason: "contact_blocked_before_dispatch" });
      return false;
    }
    const permissions = Array.isArray(message.__pairwise_permissions) ? message.__pairwise_permissions : [];
    if (permissions.length && typeof deps.handlePushPermission === "function") {
      for (const permission of permissions) {
        if (permission?.type !== "push_permission" || typeof permission.token !== "string") {
          return false;
        }
        await deps.handlePushPermission({
          contact,
          row: { ...row, push_permission_ciphertext: permission.token },
          message
        });
      }
      diagnostic("push_permission_received", {
        inbox_seq: inboxSeq, contact_surrogate: contact.contact_surrogate,
        permission_count: permissions.length
      });
    }
    if (message.type === "text") {
      const text = typeof message.body.text === "string" ? message.body.text.trim() : "";
      const id = typeof message.body.message_id === "string" ? message.body.message_id : "";
      if (!id || !text || text.length > 2000) {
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
        return false;
      }
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      await deps.updateDelivery(contact.contact_surrogate, id, "delivered", row.created_at);
      deps.onConversationUpdated?.(contact.contact_surrogate, "delivery");
    } else if (message.type === "PAIRWISE_CONTACT_LINKED") {
      diagnostic("contact_linked_received", { inbox_seq: inboxSeq, sender_seq: senderSeq, contact_surrogate: contact.contact_surrogate });
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      const body = message.body;
      const keys = body && typeof body === "object" && !Array.isArray(body)
        ? Object.keys(body).sort() : [];
      const hasDisplayName = keys.length === 2 && keys[0] === "display_name" &&
        keys[1] === "invitation_id";
      const validDisplayName = !hasDisplayName ||
        (typeof body.display_name === "string" && body.display_name.length <= 40 &&
          body.display_name.trim() === body.display_name &&
          !/[\u0000-\u001f\u007f]/.test(body.display_name));
      if ((keys.length !== 1 && !hasDisplayName) ||
          (keys.length === 1 && keys[0] !== "invitation_id") ||
          typeof body.invitation_id !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(body.invitation_id) ||
          !validDisplayName ||
          typeof deps.handleContactLinked !== "function" ||
          await deps.handleContactLinked({ contact, row, message }) !== true) {
        diagnostic("contact_linked_rejected", { inbox_seq: inboxSeq, contact_surrogate: contact.contact_surrogate });
        return false;
      }
      linkedInvitationId = message.body.invitation_id;
      diagnostic("contact_linked_validated", { inbox_seq: inboxSeq, contact_surrogate: contact.contact_surrogate });
    } else if (PAIRWISE_CALL_TYPES.has(message.type) && typeof deps.handleCallMessage === "function") {
      if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
      diagnostic("call_handler_started", { inbox_seq: inboxSeq, sender_seq: senderSeq, message_type: message.type });
      const callResult = await deps.handleCallMessage({ contact, row, message, senderSeq, inboxSeq });
      diagnostic("call_handler_completed", { inbox_seq: inboxSeq, sender_seq: senderSeq,
        message_type: message.type, action: callResult?.action || "handled",
        reason: callResult?.reason || null });
      deps.onCallUpdated?.(contact.contact_surrogate, message.type, message.body.call_id);
    } else {
      return false;
    }

    // Commit the authenticated peer-key transition, inner sequence and Inbox
    // pending-row deletion together when the durable transaction is available.
    if (deps.isContactBlocked?.(contact.contact_surrogate)) return false;
    const keyTransition = message.__pairwise_key_transition || null;
    if (typeof deps.commitAuthenticatedMessage === "function") {
      await deps.commitAuthenticatedMessage({ contact, row, message, keyTransition, innerSeq, inboxSeq });
    } else {
      if (typeof deps.onAuthenticatedMessage === "function") {
        await deps.onAuthenticatedMessage({
          contact, row, message, keyTransition,
          keyDiagnostic: message.__pairwise_key_diagnostic || null
        });
      }
      await deps.advanceIncomingSequence(contact.contact_surrogate, innerSeq);
      await deps.deletePending(inboxSeq);
    }
    diagnostic("message_commit_completed", { inbox_seq: inboxSeq, sender_seq: senderSeq, inner_seq: innerSeq });
    if (linkedInvitationId && typeof deps.onContactLinked === "function") {
      try { await deps.onContactLinked({ contact, row, message, invitationId: linkedInvitationId }); } catch {}
    }
    return true;
  }

  async function processPendingForContact(contact) {
    const contactSurrogate = contact.contact_surrogate;
    if (deps.isContactBlocked?.(contactSurrogate)) {
      return { pendingGap: false, processed: 0 };
    }
    const pending = await deps.listPending(contactSurrogate);
    diagnostic("pending_batch_loaded", { contact_surrogate: contactSurrogate, count: pending.length,
      rows: pending.slice(0, 50).map(row => ({ inbox_seq: String(row.inbox_seq), sender_seq: String(row.sender_seq), transport_accepted: row.transport_accepted === true })) });
    pending.sort((a, b) => BigInt(a.sender_seq) < BigInt(b.sender_seq) ? -1 : BigInt(a.sender_seq) > BigInt(b.sender_seq) ? 1 : 0);
    for (const row of pending) {
      if (row.transport_accepted === true) continue;
      const status = await deps.acceptTransportRow(contactSurrogate, row.inbox_seq, row.sender_seq);
      diagnostic("transport_acceptance_result", { inbox_seq: String(row.inbox_seq), sender_seq: String(row.sender_seq), status });
      if (status === "duplicate") continue;
      if (status === "invalid_initial") break;
    }
    const accepted = await deps.listPending(contactSurrogate);
    const pendingGap = accepted.some(item => item.transport_accepted !== true);
    let processed = 0;
    for (const row of accepted.filter(item => item.transport_accepted === true)
      .sort((a, b) => BigInt(a.sender_seq) < BigInt(b.sender_seq) ? -1 : BigInt(a.sender_seq) > BigInt(b.sender_seq) ? 1 : 0)) {
      if (deps.isContactBlocked?.(contactSurrogate)) break;
      try {
        if (await processAccepted(contact, row)) {
          processed++;
          diagnostic("message_processed", { inbox_seq: row.inbox_seq, sender_seq: row.sender_seq });
        } else {
          diagnostic("message_processing_stopped", { inbox_seq: String(row.inbox_seq), sender_seq: String(row.sender_seq), reason: "processAccepted_returned_false" });
          break;
        }
      } catch (error) {
        diagnostic("message_processing_failed", { inbox_seq: String(row.inbox_seq), sender_seq: String(row.sender_seq),
          error_name: String(error?.name || "Error"), error_message: String(error?.message || error).slice(0, 300),
          error_code: error?.code == null ? null : String(error.code).slice(0, 100) });
        break;
      }
    }
    return { pendingGap, processed };
  }

  async function processRealtimeRows(rows) {
    if (!Array.isArray(rows)) throw new TypeError("Realtime Inbox rows must be an array.");
    const contacts = await deps.listContacts();
    const bySurrogate = new Map();
    for (const contact of contacts) {
      if (!contact || !SURROGATE_RE.test(contact.contact_surrogate) ||
          bySurrogate.has(contact.contact_surrogate)) {
        throw new Error("Invalid or duplicate local pairwise contact.");
      }
      bySurrogate.set(contact.contact_surrogate, contact);
    }
    const affectedContacts = new Map();
    let maxInboxSeq = null;
    let pendingGap = false;
    for (const row of [...rows].sort((a, b) => {
      const left = BigInt(sequence(a?.inbox_seq, true));
      const right = BigInt(sequence(b?.inbox_seq, true));
      return left < right ? -1 : left > right ? 1 : 0;
    })) {
      const inboxSeq = sequence(row?.inbox_seq, true);
      try {
        sequence(row.sender_seq, true);
      } catch {
        pendingGap = true;
        break;
      }
      if (!SURROGATE_RE.test(String(row.sender_surrogate || ""))) {
        pendingGap = true;
        break;
      }
      if (maxInboxSeq === null || BigInt(inboxSeq) > BigInt(maxInboxSeq)) maxInboxSeq = inboxSeq;
      if (deps.isContactDeleted?.(row.sender_surrogate)) {
        diagnostic("row_ignored_deleted_contact", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate });
        continue;
      }
      let contact = bySurrogate.get(row.sender_surrogate);
      if (!contact && typeof deps.resolveUnknownContact === "function") {
        diagnostic("unknown_sender_resolution_started", { inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate });
        contact = await deps.resolveUnknownContact(row);
        diagnostic("unknown_sender_resolution_completed", {
          inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate, resolved: !!contact
        });
        if (contact) {
          bySurrogate.set(contact.contact_surrogate, contact);
        }
      }
      await deps.persistPending(row);
      diagnostic("realtime_row_persisted", {
        inbox_seq: inboxSeq, sender_surrogate: row.sender_surrogate, contact_resolved: !!contact
      });
      if (contact) affectedContacts.set(contact.contact_surrogate, contact);
    }

    let processed = 0;
    for (const contact of affectedContacts.values()) {
      const result = await processPendingForContact(contact);
      processed += result.processed;
      pendingGap ||= result.pendingGap;
    }
    let cursor = sequence(await deps.readCursor(), true, true);
    if (!pendingGap && maxInboxSeq !== null &&
        BigInt(maxInboxSeq) > BigInt(cursor)) {
      await deps.writeCursor(maxInboxSeq);
      cursor = maxInboxSeq;
    }
    diagnostic("realtime_batch_completed", {
      status: pendingGap ? "pending_gap" : "ok", rows: rows.length, processed,
      max_inbox_seq: maxInboxSeq, cursor
    });
    return {
      status: pendingGap ? "pending_gap" : "ok",
      processed, cursor, maxInboxSeq
    };
  }

  async function processPendingContacts() {
    const contacts = await deps.listContacts();
    let processed = 0;
    let pendingGap = false;
    for (const contact of contacts) {
      if (!contact || !SURROGATE_RE.test(contact.contact_surrogate)) {
        throw new Error("Invalid local pairwise contact.");
      }
      const result = await processPendingForContact(contact);
      processed += result.processed;
      pendingGap ||= result.pendingGap;
    }
    return { status: pendingGap ? "pending_gap" : "ok", processed };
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
      let maxCreatedAt = null;
      let maxInboxSeq = null;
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
        let blockedOnInvalidRow = false;
        for (const row of rows) {
          const inboxSeq = sequence(row?.inbox_seq, true);
          if (maxInboxSeq === null || BigInt(inboxSeq) > BigInt(maxInboxSeq)) maxInboxSeq = inboxSeq;
          const createdAt = Date.parse(row?.created_at);
          if (Number.isFinite(createdAt) && (maxCreatedAt === null || createdAt > maxCreatedAt)) maxCreatedAt = createdAt;
          if (BigInt(inboxSeq) <= BigInt(cursor)) continue;
          // The recipient Inbox sequence is global across contacts. Permanent
          // pair deletion physically removes that pair's rows, so gaps are
          // expected. fetchInbox is an ordered authoritative DB query: every
          // surviving row after the cursor is returned, and the cursor may
          // safely advance to the next surviving row.
          try {
            sequence(row.sender_seq, true);
          } catch {
            blockedOnInvalidRow = true;
            break;
          }
          if (!SURROGATE_RE.test(String(row.sender_surrogate || ""))) {
            blockedOnInvalidRow = true;
            break;
          }
          if (deps.isContactDeleted?.(row.sender_surrogate)) {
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

        pendingGap = blockedOnInvalidRow;
        for (const contact of contacts) {
          const result = await processPendingForContact(contact);
          processed += result.processed;
          pendingGap ||= result.pendingGap;
        }
        if (rows.length >= 500 && !blockedOnInvalidRow) requested = true;
        if (!requested) break;
      } while (requested);
      const finalCursor = await deps.readCursor();
      diagnostic("drain_completed", { status: pendingGap ? "pending_gap" : "ok", processed, cursor: finalCursor });
      return { status: pendingGap ? "pending_gap" : "ok", processed, cursor: finalCursor, maxInboxSeq, maxCreatedAt };
    })();
    const wrapped = run.finally(() => {
      if (runningPromise === wrapped) runningPromise = null;
    });
    runningPromise = wrapped;
    return wrapped;
  }
  return Object.freeze({ drain, processRealtimeRows, processPendingContacts });
}
