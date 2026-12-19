import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import { decryptSupabaseInboxEnvelope } from "./supabase-inbox-crypto.mjs?v=1";
import { getContact, updateContact, listContacts, listIssuedInvitations, getIssuedInvitation, consumeIssuedInvitation, saveContact, resolveActiveInvitationGrantForUser, getSupabaseSequenceState, advanceSupabaseIncomingSequence, markSupabaseIncomingSequenceHandledOutOfOrder, saveSupabaseInboxQuarantine, listSupabaseInboxQuarantine, deleteSupabaseInboxQuarantine, addConversationEvent, listConversationEvents, updateConversationMessageDeliveryStatus, enqueueSupabaseOutboxMessage, listSupabaseOutboxMessages, saveSupabaseOutboxEnvelope, deleteSupabaseOutboxMessage, savePendingSupabaseCallCancel } from "./local-store.js?v=38";
import { resolveSupabaseInboxSenderGrant } from "./supabase-inbox-grant-domain.mjs?v=2";
import { processSupabaseInboxKeyRotation, promoteSupabaseInboxPendingKey, initiateSupabaseInboxKeyRotation } from "./supabase-inbox-rotation-domain.mjs?v=4";
import { sendSupabaseOutboxMessage, flushSupabaseOutboxQueue, sendSupabaseHistoricalKeyRecovery, prepareSupabaseOutboundMessage } from "./supabase-outbox-domain.mjs?v=2";
import { encryptSupabaseMessage, fingerprintSupabaseSharedSecret } from "./supabase-protocol.mjs?v=2";
import { decryptSupabaseInboxWithLocalKeys } from "./supabase-inbox-worker-domain.mjs?v=3";
import { acceptSupabaseInboxContact } from "./supabase-inbox-contact-domain.mjs?v=2";
import { processSupabaseHistoricalKeyRecovery } from "./supabase-inbox-history-domain.mjs?v=1";
import { processSupabaseChatInboxEvent } from "./supabase-inbox-chat-domain.mjs?v=1";
import { createSupabaseProtocolEvent } from "./supabase-envelope-routing.mjs?v=2";
import { persistIncomingSupabaseCallCancellation } from "./supabase-call-signal-worker-domain.mjs?v=1";
import { isAuthorizedInboxProcessorAck } from "./supabase-inbox-ack-domain.mjs?v=1";
import { inspectSupabaseSenderSequence } from "./supabase-inbox-sequence-domain.mjs?v=1";
import { replaySupabaseSenderSequenceBackfill } from "./supabase-inbox-sequence-backfill.mjs?v=2";
import { awaitInboxProcessorAckAndCommit } from "./supabase-inbox-processing-coordinator.mjs?v=2";
import { createInboxRecoveryRetryScheduler, runInboxRecoveryPass } from "./supabase-inbox-recovery-retry.mjs?v=1";
import { shouldRetrySupabaseInboxQuarantine } from "./supabase-inbox-quarantine-domain.mjs?v=1";
import { listPairwiseContacts, getPairwiseInboxCursor, setPairwiseInboxCursor, advancePairwiseIncomingSequence, getPairwiseSequenceState, addPairwiseConversationEvent, updatePairwiseConversationDeliveryStatus, savePairwiseInboxQuarantine, getPairwiseCallState, setPairwiseCallState } from "./local-store.js?v=38";
import { fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2, retryPairwiseOutboxMessagesV2 } from "./pairwise-inbox-client-v2.mjs";
import { createPairwiseSharedWorkerInboxProcessor } from "./pairwise-sharedworker-inbox-v2.mjs";
import { reducePairwiseCallSignal } from "./pairwise-call-domain-v2.mjs";

const INSTANCE_ID = crypto.randomUUID();
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const DB_NAME = "voicelink-local";
const DB_VERSION = 8;
const AUTH_KEY = "voicelink-supabase-auth-v1";
const ports = new Set();
const pendingProcessors = new Map();
const pendingSessionUpdates = new Map();
const seenChatEvents = new Set();
let processorPort = null;
const connectedPorts = new Set();
let client = null;
let channel = null;
let userId = null;
let accessToken = null;
let realtimeStatus = "WAITING";
let requestCounter = 0;
let queueTail = Promise.resolve();
let connectTail = Promise.resolve();
let recoveryRequested = false;
let recoveryRunning = false;
const stats = { realtime: 0, recovery: 0, processed: 0, duplicates: 0, blocked: 0 };

function send(port, type, payload = {}) {
  try { port?.postMessage({ type, instanceId: INSTANCE_ID, ...payload }); } catch {}
}
function broadcast(type, payload = {}) {
  for (const port of ports) send(port, type, payload);
}
function enqueue(task) {
  const result = queueTail.then(task);
  queueTail = result.catch(() => {});
  return result;
}
function snapshot() {
  return {
    connectedTabs: ports.size,
    identityPresent: !!userId,
    clientPresent: !!client,
    channelPresent: !!channel,
    realtimeStatus,
    stats: { ...stats }
  };
}

// Realtime.setAuth() does not set the Authorization header used by PostgREST.
// Keep the existing page-owned Auth access token in Worker memory and attach it
// only to REST requests; Auth refresh and session persistence remain page-owned.
function workerAuthenticatedFetch(input, init = {}) {
  const requestUrl = input instanceof Request ? input.url :
    input instanceof URL ? input.href : String(input);
  const url = new URL(requestUrl, SUPABASE_URL);
  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  if (url.origin === new URL(SUPABASE_URL).origin && url.pathname.startsWith("/rest/v1/")) {
    if (typeof accessToken !== "string" || accessToken.length < 20) {
      throw new Error("SharedWorker REST request has no current Auth access token.");
    }
    headers.set("Authorization", "Bearer " + accessToken);
  }
  return fetch(input, { ...init, headers });
}
function openExistingDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Не удалось открыть локальную базу Inbox."));
    request.onupgradeneeded = () => {
      request.transaction.abort();
      reject(new Error("SharedWorker не имеет права создавать или обновлять рабочую IndexedDB."));
    };
  });
}
async function readCursor() {
  const db = await openExistingDb();
  try {
    return await new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains("meta")) return reject(new Error("В IndexedDB отсутствует meta store."));
      const tx = db.transaction("meta", "readonly");
      const request = tx.objectStore("meta").get("supabase_inbox_cursor:" + userId);
      request.onsuccess = () => resolve(String(request.result?.recipient_seq ?? "0"));
      request.onerror = () => reject(request.error || new Error("Не удалось прочитать durable Inbox cursor."));
      tx.onerror = () => reject(tx.error || new Error("Ошибка чтения durable Inbox cursor."));
    });
  } finally { db.close(); }
}
async function commitCursor(recipientSeq) {
  const value = String(recipientSeq);
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new TypeError("Некорректный recipient_seq для cursor commit.");
  const db = await openExistingDb();
  try {
    await new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains("meta")) return reject(new Error("В IndexedDB отсутствует meta store."));
      const tx = db.transaction("meta", "readwrite");
      const store = tx.objectStore("meta");
      const key = "supabase_inbox_cursor:" + userId;
      const request = store.get(key);
      request.onsuccess = () => {
        const record = request.result || { key, recipient_seq: "0" };
        const current = String(record.recipient_seq ?? "0");
        if (!/^(0|[1-9][0-9]*)$/.test(current)) {
          try { tx.abort(); } catch {}
          reject(new Error("В IndexedDB сохранён некорректный durable cursor."));
          return;
        }
        if (BigInt(value) > BigInt(current)) {
          record.recipient_seq = value;
          delete record.message_id;
          record.updated_at = Date.now();
          store.put(record);
        }
      };
      request.onerror = () => { try { tx.abort(); } catch {} reject(request.error || new Error("Не удалось прочитать cursor перед commit.")); };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Ошибка durable cursor commit."));
      tx.onabort = () => reject(tx.error || new Error("Durable cursor commit отменён."));
    });
  } finally { db.close(); }
}
const recoveryRetryScheduler = createInboxRecoveryRetryScheduler({
  enqueue,
  // A processor may become available after SUBSCRIBED already fired. Every
  // scheduled startup recovery must therefore replay durable quarantine first.
  recover: async () => {
    await retryInboxQuarantine();
    await recoverRows();
  },
  onError: error => broadcast("WORKER_ERROR", {
    message: "Повтор Inbox recovery: " + String(error?.message || error).slice(0, 300)
  }),
  delayMs: 5000
});
function scheduleRecoveryRetry() {
  recoveryRetryScheduler.schedule();
}
function requestPageProcessing(record, source, resolution = null, sequenceInspection = null, signalingVerified = false, replay = false, callDecisionPersisted = false) {
  if (!processorPort || !ports.has(processorPort)) {
    return Promise.reject(new Error("Нет подключённой вкладки-обработчика Inbox."));
  }
  const requestId = "inbox-" + (++requestCounter);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingProcessors.delete(requestId);
      reject(new Error("Вкладка не подтвердила обработку Inbox за 30 секунд."));
    }, 30000);
    pendingProcessors.set(requestId, { resolve, reject, timeout, port: processorPort });
    send(processorPort, "PROCESS_INBOX_RECORD", { requestId, record, source, resolution, sequenceInspection, signalingVerified, replay, callDecisionPersisted });
  });
}
async function processChatInboxEvent(record, message, keySlot) {
  const contact = await getContact(String(record?.sender_id || "").toLowerCase());
  if (!contact) throw new Error("Chat Inbox contact disappeared before Worker processing.");
  const routed = createSupabaseProtocolEvent(record, message, contact, userId);
  if (!routed || routed.route !== "chat") throw new Error("Worker could not route the decrypted chat Inbox event.");
  if (seenChatEvents.has(routed.event.id)) {
    return { type: message.type, saved: true, duplicate: true };
  }
  const result = await processSupabaseChatInboxEvent({
    event: routed.event,
    localUserId: userId,
    verifyPayload: async (type, payload) => {
      const grant = await resolveSupabaseInboxSenderGrant({
        payload,
        localUserId: userId,
        getPeerIdentity: async peerId => {
          const peer = await getContact(String(peerId || "").toLowerCase());
          if (!peer || typeof peer.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(peer.invitation_id)) {
            throw new Error("Chat sender has no locally stored active shared key.");
          }
          return { user_id: peer.user_id };
        },
        resolveGrant: resolveActiveInvitationGrantForUser,
        onDebug: message => broadcast("WORKER_DEBUG", { message })
      });
      return grant?.ok === true;
    },
    saveIncomingText: async payload => {
      const event = {
        id: payload.message_id,
        contact_user_id: payload.from,
        type: "text",
        direction: "incoming",
        text: payload.text,
        created_at: new Date(Number(payload.created_at)).toISOString()
      };
      await addConversationEvent(event);
      const stored = (await listConversationEvents(payload.from)).find(item => item.id === payload.message_id);
      if (!stored || stored.text !== payload.text || stored.direction !== "incoming") {
        throw new Error("Worker could not verify persisted incoming chat message.");
      }
      broadcast("CHAT_CONVERSATION_UPDATED", { contactUserId: payload.from, kind: "message" });
      return true;
    },
    sendDeliveryReceipt: async receipt => {
      if (!client || !userId || !accessToken) throw new Error("SharedWorker Supabase session is not ready for delivery receipt.");
      const peerId = String(receipt?.to || "").toLowerCase();
      const contact = await getContact(peerId);
      if (!contact) throw new Error("Delivery receipt contact is no longer saved.");
      const preparedBody = await prepareSupabaseOutboundMessage({
        contact, type: "delivered", body: receipt,
        initiateKeyRotation: () => initiateSupabaseInboxKeyRotation({
          peerId, localUserId: userId, getContact, updateContact,
          onDebug: message => broadcast("WORKER_DEBUG", { message })
        })
      });
      const currentContact = await getContact(peerId);
      return sendSupabaseOutboxMessage({
        contact: currentContact || contact, senderId: userId,
        type: "delivered", body: preparedBody,
        enqueueMessage: enqueueSupabaseOutboxMessage,
        listMessages: listSupabaseOutboxMessages,
        saveEnvelope: saveSupabaseOutboxEnvelope,
        deleteMessage: deleteSupabaseOutboxMessage,
        encryptMessage: encryptSupabaseMessage,
        fingerprintSecret: fingerprintSupabaseSharedSecret,
        submitMessage: ({ payload, recipientId }) => client.rpc("submit_message", {
          p_payload: payload, p_recipient_id: recipientId, p_invitation_id: null
        })
      });
    },
    saveDeliveryReceipt: async deliveryEvent => {
      await updateConversationMessageDeliveryStatus(
        deliveryEvent.contact_user_id,
        deliveryEvent.message_id,
        "delivered",
        deliveryEvent.delivered_at
      );
      broadcast("CHAT_CONVERSATION_UPDATED", { contactUserId: deliveryEvent.contact_user_id, kind: "delivery" });
    },
    rememberSeen: id => {
      seenChatEvents.add(id);
      if (seenChatEvents.size > 600) seenChatEvents.delete(seenChatEvents.values().next().value);
    }
  });
  if (keySlot === "pending_secret") {
    const payload = JSON.parse(routed.event.message).payload;
    const promoted = await promoteSupabaseInboxPendingKey({
      localUserId: userId, payload, type: message.type,
      getContact, updateContact, resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    });
    if (!promoted?.ok) throw new Error("SharedWorker could not promote pending_secret after authenticated chat event: " + String(promoted?.code || "unknown"));
  }
  return result;
}
async function processChatInboxRecord(record, source, resolution) {
  if (!resolution?.contactFound || !resolution?.message ||
      !["text", "delivered"].includes(resolution.message.type)) return null;
  const message = resolution.message;
  const peerId = String(record.sender_id || "").toLowerCase();
  const senderSequence = String(message.seq || "");
  if (!/^[1-9][0-9]*$/.test(senderSequence)) {
    await persistInboxQuarantine(record, "invalid_chat_sequence");
    return "QUARANTINED";
  }
  const sequenceState = await getSupabaseSequenceState(peerId);
  const incoming = BigInt(sequenceState.incoming);
  const target = BigInt(senderSequence);
  if (target <= incoming) {
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Дубликат chat-события пропущен: sender_seq=" + senderSequence + "." });
    return true;
  }
  if (target !== incoming + 1n) {
    await persistInboxQuarantine(record, "sender_sequence_gap");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Chat-событие помещено в карантин из-за пропуска sender_seq: expected=" + String(incoming + 1n) + "; received=" + senderSequence + "." });
    return "QUARANTINED";
  }
  const result = await processChatInboxEvent(record, message, resolution.matchedKeySlot || null);
  if (!result?.saved) throw new Error("SharedWorker did not durably process the chat Inbox event.");
  broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Chat-событие полностью обработано в SharedWorker: type=" + message.type + "; recipient_seq=" + String(record.recipient_seq) + "; sender_seq=" + senderSequence + "; source=" + String(source || "Inbox") + "." });
  return true;
}

async function processHistoricalKeyRecoveryRecord(record, source, resolution) {
  const message = resolution?.message;
  if (!resolution?.contactFound || message?.type !== "key_recovery") return null;
  const peerId = String(record.sender_id || "").toLowerCase();
  const payload = { ...(message.body || {}), from: peerId, to: userId };
  const recovery = await processSupabaseHistoricalKeyRecovery({
    peer: peerId, localUserId: userId, payload, getContact,
    verifyGrant: value => resolveSupabaseInboxSenderGrant({
      payload: value, localUserId: userId,
      getPeerIdentity: async id => {
        const contact = await getContact(String(id || "").toLowerCase());
        if (!contact || typeof contact.invitation_id !== "string" ||
            !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id)) {
          throw new Error("Historical recovery sender has no active local shared key.");
        }
        return { user_id: contact.user_id };
      },
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    }),
    fingerprintSecret: fingerprintSupabaseSharedSecret, updateContact,
    onDebug: message => broadcast("WORKER_DEBUG", { message })
  });
  if (!recovery?.accepted) {
    await persistInboxQuarantine(record, "invalid_key_recovery");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Историческое восстановление ключа помещено в карантин: recipient_seq=" + String(record.recipient_seq) + "." });
    return "QUARANTINED";
  }
  const senderSequence = String(message.seq || "");
  if (!/^[1-9][0-9]*$/.test(senderSequence)) {
    await persistInboxQuarantine(record, "invalid_key_recovery_sequence");
    return "QUARANTINED";
  }
  broadcast("WORKER_DEBUG", { message: "[Supabase inbox] HISTORICAL KEY RECOVERY проверен в SharedWorker; sender_seq=" +
    senderSequence + "; sequence commit ожидает ACK страницы; active_key_unchanged=true; source=" + String(source || "Inbox") + "." });
  return true;
}

async function processContactAcceptRecord(record, source, resolution) {
  const message = resolution?.message;
  if (!message || message.type !== "contact_accept") return null;
  const peerId = String(record.sender_id || "").toLowerCase();
  if (message.seq !== "1" || !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
    await persistInboxQuarantine(record, "invalid_contact_accept");
    return "QUARANTINED";
  }

  let contact = await getContact(peerId);
  if (!resolution.contactFound) {
    const acceptance = await acceptSupabaseInboxContact({
      record, message, expectedInvitationId: resolution.invitationId,
      localUserId: userId, getIssuedInvitation, consumeIssuedInvitation,
      getContact, listContacts, saveContact
    });
    if (!acceptance?.accepted) {
      await persistInboxQuarantine(record, "unknown_contact_or_invitation");
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] contact_accept отклонён: " + String(acceptance?.code || "invalid") + "; recipient_seq=" + String(record.recipient_seq) + "." });
      return "QUARANTINED";
    }
    contact = acceptance.contact || await getContact(peerId);
  }
  if (!contact) {
    await persistInboxQuarantine(record, "contact_accept_contact_missing");
    return "QUARANTINED";
  }


  const acceptedAt = contact.supabase_contact_accepted_at || new Date().toISOString();
  await updateContact(peerId, {
    supabase_contact_accepted_at: acceptedAt,
    supabase_last_incoming_message_at: record.created_at || acceptedAt
  });
  broadcast("CONTACTS_UPDATED", { reason: "contact_accept", contactUserId: peerId });
  broadcast("WORKER_DEBUG", { message: "[Supabase inbox] contact_accept полностью обработан в SharedWorker: contact=" + peerId.slice(0, 8) + "; recipient_seq=" + String(record.recipient_seq) + "; source=" + String(source || "Inbox") + "." });
  return true;
}

async function processSignalingInboxRecord(record, message, keySlot) {
  if (!userId || !client ||
      String(record?.recipient_id || "").toLowerCase() !== userId) {
    throw new Error("SharedWorker identity is not ready for signaling Inbox processing.");
  }
  const contact = await getContact(String(record?.sender_id || "").toLowerCase());
  const routed = createSupabaseProtocolEvent(record, message, contact, userId);
  if (!routed || routed.route !== "signaling" ||
      !["hello", "answer", "reject", "cancel", "data", "rotation_response", "hangup"].includes(message?.type)) {
    return { accepted: false, code: "INVALID_SIGNALING_EVENT" };
  }
  const payload = JSON.parse(routed.event.message).payload;
  const rotation = await processSupabaseInboxKeyRotation({
    localUserId: userId, payload, type: message.type, getContact, updateContact,
    resolveGrant: resolveActiveInvitationGrantForUser,
    onDebug: message => broadcast("WORKER_DEBUG", { message }),
    publishRotationResponse: async ({ peerId, response }) => {
      const currentContact = await getContact(peerId);
      const outboundBody = await prepareSupabaseOutboundMessage({
        contact: currentContact, type: "rotation_response", body: response
      });
      return sendSupabaseOutboxMessage({
        contact: currentContact, senderId: userId, type: "rotation_response", body: outboundBody,
        enqueueMessage: enqueueSupabaseOutboxMessage,
        listMessages: listSupabaseOutboxMessages,
        saveEnvelope: saveSupabaseOutboxEnvelope,
        deleteMessage: deleteSupabaseOutboxMessage,
        encryptMessage: encryptSupabaseMessage,
        fingerprintSecret: fingerprintSupabaseSharedSecret,
        submitMessage: ({ payload, recipientId }) => client.rpc("submit_message", {
          p_payload: payload, p_recipient_id: recipientId, p_invitation_id: null
        })
      });
    }
  });
  if (!rotation?.ok) {
    return { accepted: false, code: String(rotation?.code || "INVALID_SIGNALING_PAYLOAD") };
  }
  if (keySlot === "pending_secret") {
    const promoted = await promoteSupabaseInboxPendingKey({
      localUserId: userId, payload, type: message.type, getContact, updateContact,
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    });
    if (!promoted?.ok) {
      throw new Error("Pending key promotion failed: " + String(promoted?.code || "unknown"));
    }
  }
  return { accepted: true, type: message.type, peerId: payload.from, payload };
}

async function processSignalingShapeRecord(record, resolution) {
  if (!resolution?.contactFound || !resolution?.message) return null;
  const message = resolution.message;
  const signalingTypes = ["hello", "answer", "cancel", "reject", "rotation_response", "data", "hangup"];
  if (!signalingTypes.includes(message.type)) {
    await persistInboxQuarantine(record, "unknown_message_type");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Неизвестный тип протокола помещён в карантин в SharedWorker: type=" + String(message.type || "missing") + "; recipient_seq=" + String(record.recipient_seq) + "." });
    return "QUARANTINED";
  }
  const hasRoutingFields = !!message.body &&
    (Object.hasOwn(message.body, "from") || Object.hasOwn(message.body, "to"));
  const legacyRotationRoutingFieldsValid = message.type === "rotation_response" &&
    (!Object.hasOwn(message.body || {}, "from") ||
      (typeof message.body.from === "string" && message.body.from.toLowerCase() === String(record.sender_id || "").toLowerCase())) &&
    (!Object.hasOwn(message.body || {}, "to") ||
      (typeof message.body.to === "string" && message.body.to.toLowerCase() === userId));
  if (!message.body || typeof message.body !== "object" || Array.isArray(message.body) ||
      (hasRoutingFields && !legacyRotationRoutingFieldsValid)) {
    await persistInboxQuarantine(record, "invalid_message_body");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Некорректный signaling body помещён в карантин в SharedWorker: type=" + message.type + "; recipient_seq=" + String(record.recipient_seq) + "." });
    return "QUARANTINED";
  }
  if (!/^[1-9][0-9]*$/.test(String(message.seq || ""))) {
    await persistInboxQuarantine(record, "invalid_signaling_sequence");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Некорректный signaling sender_seq помещён в карантин в SharedWorker: type=" + message.type + "; recipient_seq=" + String(record.recipient_seq) + "." });
    return "QUARANTINED";
  }
  return null;
}

async function processContiguous(record, source, options = {}) {
  const seqText = String(record?.recipient_seq ?? "");
  if (!/^[1-9][0-9]*$/.test(seqText) ||
      String(record?.recipient_id || "").toLowerCase() !== userId) {
    stats.blocked++;
    broadcast("WORKER_ERROR", { message: "Inbox отклонил запись с некорректным recipient или recipient_seq." });
    return false;
  }
  const cursor = BigInt(await readCursor());
  const seq = BigInt(seqText);
  const quarantineReplay = options.quarantineReplay === true;
  if (quarantineReplay) {
    // Quarantine entries are replayed after the durable cursor was already
    // advanced when the original record was quarantined. Never move it again.
    if (seq > cursor) return false;
  } else {
    if (seq <= cursor) {
      stats.duplicates++;
      return true;
    }
    if (seq !== cursor + 1n) return false;
  }

  const resolution = await decryptSupabaseInboxWithLocalKeys(record, {
    getContact, listIssuedInvitations, decrypt: decryptSupabaseInboxEnvelope,
    fingerprint: (secret, row) => fingerprintSupabaseSharedSecret({
      sharedSecret: secret, senderId: row.sender_id, recipientId: row.recipient_id
    })
  });
  // Backfill scans durable history that may contain many already-processed
  // events. Decrypt only to inspect sender_seq, then skip duplicates before
  // chat/signaling handlers can emit logs or repeat side effects.
  if (options.senderSequenceBackfill === true && resolution?.message) {
    const senderSequence = String(resolution.message.seq || "");
    if (/^[1-9][0-9]*$/.test(senderSequence)) {
      const state = await getSupabaseSequenceState(String(record.sender_id || "").toLowerCase());
      if (BigInt(senderSequence) <= BigInt(state.incoming)) return "DUPLICATE";
    }
  }
  let result = await processHistoricalKeyRecoveryRecord(record, source, resolution);
  if (result === null) result = await processChatInboxRecord(record, source, resolution);
  if (result === null) result = await processContactAcceptRecord(record, source, resolution);
  if (result === null) result = await processSignalingShapeRecord(record, resolution);
  let signalingVerified = false;
  let signalingCallDecisionPersisted = false;
  let verifiedSignalingPayload = null;
  let sequenceInspection = null;
  const sequenceMessageType = resolution?.message?.type;
  const inspectSequenceForMessage = sequenceMessageType === "contact_accept" ||
    (resolution?.contactFound && ["text", "delivered", "key_recovery"].includes(sequenceMessageType));
  if ((result === null || result === true) && resolution?.message && inspectSequenceForMessage) {
    const state = await getSupabaseSequenceState(String(record.sender_id || "").toLowerCase());
    sequenceInspection = inspectSupabaseSenderSequence(state, resolution.message.seq);
    if (sequenceInspection.status === "duplicate") {
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Дубликат события пропущен в SharedWorker: type=" + resolution.message.type + "; sender_seq=" + String(resolution.message.seq) + "; recipient_seq=" + seqText + "." });
      result = true;
    } else if (sequenceInspection.status === "gap") {
      await persistInboxQuarantine(record, "sender_sequence_gap");
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Событие помещено в карантин из-за пропуска sender_seq: type=" + resolution.message.type + "; expected=" + String(sequenceInspection.expected) + "; received=" + String(resolution.message.seq) + "; recipient_seq=" + seqText + "." });
      result = "QUARANTINED";
    }
  }
  if (result === null && resolution?.contactFound && resolution?.message &&
      ["hello", "answer", "cancel", "reject", "rotation_response", "data", "hangup"].includes(resolution.message.type)) {
    const verification = await processSignalingInboxRecord(record, resolution.message, resolution.matchedKeySlot || null);
    if (!verification?.accepted) {
      await persistInboxQuarantine(record, "invalid_signaling_" + String(verification?.code || "payload"));
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Сигнальное сообщение не прошло проверку в SharedWorker и помещено в карантин: code=" + String(verification?.code || "payload") + "; recipient_seq=" + String(record.recipient_seq) + "." });
      result = "QUARANTINED";
    } else {
      signalingVerified = true;
      verifiedSignalingPayload = verification.payload || null;
    }
  }
  if (result === null && resolution?.contactFound && resolution?.message &&
      ["hello", "answer", "cancel", "reject", "rotation_response", "data", "hangup"].includes(resolution.message.type)) {
    const state = await getSupabaseSequenceState(String(record.sender_id || "").toLowerCase());
    const incoming = BigInt(state.incoming);
    const target = BigInt(String(resolution.message.seq));
    sequenceInspection = inspectSupabaseSenderSequence(state, resolution.message.seq);
  }
  let commitSenderSequence = null;
  if (result === true && resolution?.message?.type === "key_recovery" && sequenceInspection) {
    commitSenderSequence = async ({ senderId, senderSequence: sequence }) => {
      if (sequenceInspection.status === "next") {
        return advanceSupabaseIncomingSequence(senderId, sequence);
      }
      if (sequenceInspection.status === "gap") {
        const marked = await markSupabaseIncomingSequenceHandledOutOfOrder(senderId, sequence);
        return marked === "next" ? advanceSupabaseIncomingSequence(senderId, sequence) : marked;
      }
      return "duplicate";
    };
  }
  if (result === null && sequenceInspection?.status === "duplicate") {
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Дубликат signaling пропущен в SharedWorker: sender_seq=" + String(resolution.message.seq) + "; recipient_seq=" + seqText + "." });
    result = true;
  } else if (result === null && sequenceInspection?.status === "gap") {
    await persistInboxQuarantine(record, "sender_sequence_gap");
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Signaling помещён в карантин из-за пропуска sender_seq: expected=" + String(sequenceInspection.expected) + "; received=" + String(resolution.message.seq) + "; recipient_seq=" + seqText + "." });
    result = "QUARANTINED";
  }
  // Only a strictly next-in-sequence, authenticated cancel may create a
  // durable tombstone. Duplicates and gaps must not mutate call state.
  if (result === null && signalingVerified && resolution?.message?.type === "cancel") {
    signalingCallDecisionPersisted = await persistIncomingSupabaseCallCancellation({
      type: "cancel", payload: verifiedSignalingPayload, localUserId: userId,
      savePendingCallDecision: savePendingSupabaseCallCancel
    });
  }
  const completion = await awaitInboxProcessorAckAndCommit({
    requestPageProcessing: () => requestPageProcessing(record, source, resolution, sequenceInspection, signalingVerified, quarantineReplay, signalingCallDecisionPersisted),
    result,
    sequenceInspection,
    quarantineReplay,
    senderId: String(record.sender_id || "").toLowerCase(),
    senderSequence: String(resolution?.message?.seq || ""),
    recipientSequence: seqText,
    advanceSenderSequence: advanceSupabaseIncomingSequence,
    commitSenderSequence,
    commitRecipientCursor: commitCursor,
    readRecipientCursor: readCursor
  });
  if (!completion.ok) {
    stats.blocked++;
    if (completion.reason === "sender-sequence-not-advanced") {
      broadcast("WORKER_ERROR", { message: "Не удалось подтвердить sender sequence после обработки signaling; Inbox cursor остановлен." });
    } else if (completion.reason === "recipient-cursor-not-committed") {
      broadcast("WORKER_ERROR", { message: "Обработчик подтвердил запись, но durable cursor не был продвинут; очередь остановлена." });
    }
    scheduleRecoveryRetry();
    return false;
  }
  stats.processed++;
  return true;
}
async function fetchRows(after, limit = 500) {
  if (!accessToken) throw new Error("Нет актуального access token для Inbox recovery.");
  const url = new URL(SUPABASE_URL + "/rest/v1/messages");
  url.searchParams.set("select", "recipient_seq,sender_id,recipient_id,payload,created_at");
  url.searchParams.set("recipient_id", "eq." + userId);
  url.searchParams.set("recipient_seq", "gt." + after);
  url.searchParams.set("order", "recipient_seq.asc");
  url.searchParams.set("limit", String(limit));
  const response = await fetch(url, {
    method: "GET",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + accessToken,
      Accept: "application/json"
    },
    cache: "no-store"
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("Inbox recovery HTTP " + response.status + (detail ? ": " + detail : ""));
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Inbox recovery вернул некорректный формат.");
  return rows;
}
async function fetchSenderRowsBefore(senderId, recipientSequence, limit = 500) {
  if (!accessToken) throw new Error("Нет актуального access token для sender sequence backfill.");
  const url = new URL(SUPABASE_URL + "/rest/v1/messages");
  url.searchParams.set("select", "recipient_seq,sender_id,recipient_id,payload,created_at");
  url.searchParams.set("recipient_id", "eq." + userId);
  url.searchParams.set("sender_id", "eq." + senderId);
  url.searchParams.set("recipient_seq", "lt." + recipientSequence);
  url.searchParams.set("order", "recipient_seq.asc");
  url.searchParams.set("limit", String(limit));
  const response = await fetch(url, {
    method: "GET",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: "Bearer " + accessToken,
      Accept: "application/json"
    },
    cache: "no-store"
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("Sender sequence backfill HTTP " + response.status + (detail ? ": " + detail : ""));
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Sender sequence backfill вернул некорректный формат.");
  return rows;
}
async function backfillSenderSequenceGap(item) {
  const senderId = String(item?.sender_id || "").toLowerCase();
  const resolution = await decryptSupabaseInboxWithLocalKeys(item.record, {
    getContact, listIssuedInvitations, decrypt: decryptSupabaseInboxEnvelope,
    fingerprint: (secret, row) => fingerprintSupabaseSharedSecret({
      sharedSecret: secret, senderId: row.sender_id, recipientId: row.recipient_id
    })
  });
  const targetSequence = String(resolution?.message?.seq || "");
  if (!/^[1-9][0-9]*$/.test(targetSequence)) {
    return { ready: false, reason: "target-sequence-unavailable", before: "unknown", after: "unknown", attempted: 0, advanced: 0 };
  }
  const rows = await fetchSenderRowsBefore(senderId, String(item.recipient_seq));
  const result = await replaySupabaseSenderSequenceBackfill({
    rows, senderId, targetSequence,
    readIncomingSequence: async peer => (await getSupabaseSequenceState(peer)).incoming,
    processRecord: row => processContiguous(row, "durable sender-sequence backfill", { quarantineReplay: true, senderSequenceBackfill: true })
  });
  broadcast("WORKER_DEBUG", { message: "[Supabase inbox] SENDER SEQUENCE BACKFILL: sender=" +
    senderId.slice(0, 8) + "; target=" + targetSequence + "; before=" + result.before +
    "; after=" + result.after + "; rows=" + rows.length + "; attempted=" + result.attempted +
    "; skipped_duplicates=" + result.skippedDuplicates + "; advanced=" + result.advanced + "; ready=" + (result.ready ? "yes" : "no") + "." });
  return result;
}

async function recoverRows(targetSequence = null) {
  if (recoveryRunning) {
    recoveryRequested = true;
    return;
  }
  recoveryRunning = true;
  let processed = 0;
  return runInboxRecoveryPass({
    run: async () => {
      do {
        recoveryRequested = false;
        while (true) {
          let cursor = await readCursor();
          if (targetSequence !== null && BigInt(cursor) >= BigInt(targetSequence)) break;
          const rows = await fetchRows(cursor, 500);
          if (!rows.length) break;
          let advanced = false;
          for (const row of rows) {
            cursor = await readCursor();
            const seq = BigInt(String(row.recipient_seq));
            if (seq <= BigInt(cursor)) continue;
            if (seq !== BigInt(cursor) + 1n) break;
            const ok = await processContiguous(row, "durable recovery");
            if (!ok) break;
            processed++;
            stats.recovery++;
            advanced = true;
            if (targetSequence !== null && seq >= BigInt(targetSequence)) break;
          }
          const after = await readCursor();
          if (targetSequence !== null && BigInt(after) >= BigInt(targetSequence)) break;
          if (!advanced || rows.length < 500) break;
        }
      } while (recoveryRequested);
  
    },
    scheduleRetry: scheduleRecoveryRetry,
    onFinally: async () => {
      recoveryRunning = false;
      broadcast("RECOVERY_DONE", { processed, cursor: await readCursor().catch(() => "unknown"), snapshot: snapshot() });
    }
  });
}
async function processRealtimeRecord(record) {
  const seqText = String(record?.recipient_seq ?? "");
  if (!/^[1-9][0-9]*$/.test(seqText)) return false;
  const cursor = BigInt(await readCursor());
  const seq = BigInt(seqText);
  if (seq <= cursor) {
    stats.duplicates++;
    return true;
  }
  if (seq > cursor + 1n) await recoverRows((seq - 1n).toString());
  const processed = await processContiguous(record, "Realtime");
  if (!processed) scheduleRecoveryRetry();
  return processed;
}
const pairwiseInboxProcessor = createPairwiseSharedWorkerInboxProcessor({
  fetchInbox: (contacts, cursor, limit) => fetchPairwiseInboxV2(client, contacts, cursor, limit),
  listContacts: listPairwiseContacts,
  readCursor: getPairwiseInboxCursor,
  writeCursor: setPairwiseInboxCursor,
  readIncomingSequence: async contactSurrogate => (await getPairwiseSequenceState(contactSurrogate)).incoming,
  advanceIncomingSequence: advancePairwiseIncomingSequence,
  persistConversationEvent: addPairwiseConversationEvent,
  updateDelivery: updatePairwiseConversationDeliveryStatus,
  handleCallMessage: async ({ contact, row, message }) => {
    const createdAt = Date.parse(row.created_at);
    const now = Number.isFinite(createdAt) ? createdAt : Date.now();
    let transition;
    try {
      transition = reducePairwiseCallSignal({
        state: await getPairwiseCallState(contact.contact_surrogate),
        type: message.type,
        body: message.body,
        direction: "incoming",
        localIsCanonicalA: contact.local_is_canonical_a,
        now
      });
    } catch (error) {
      await savePairwiseInboxQuarantine({
        contactSurrogate: row.sender_surrogate,
        recipientSeq: row.recipient_seq,
        payload: { sender_seq: row.sender_seq, conversation_context: row.conversation_context, payload: row.payload, created_at: row.created_at },
        reason: "invalid_pairwise_call_message:" + String(error?.message || error).slice(0, 100)
      });
      return;
    }
    if (transition.state && !["ignore", "duplicate", "duplicate_ice", "busy"].includes(transition.action)) {
      await setPairwiseCallState(contact.contact_surrogate, transition.state);
    }
    if (!["ignore", "duplicate", "duplicate_ice", "busy"].includes(transition.action)) {
      broadcast("PAIRWISE_CALL_EVENT", {
        contactSurrogate: contact.contact_surrogate,
        protocolVersion: 2,
        action: transition.action,
        callId: message.body.call_id,
        state: transition.state
      });
    }
  },
  onCallUpdated: (contactSurrogate, kind) => broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind }),
  quarantine: (row, reason) => savePairwiseInboxQuarantine({
    contactSurrogate: row.sender_surrogate, recipientSeq: row.recipient_seq,
    payload: { sender_seq: row.sender_seq, conversation_context: row.conversation_context, payload: row.payload, created_at: row.created_at },
    reason
  }),
  onConversationUpdated: (contactSurrogate, kind) => broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind })
});
async function retryPairwiseOutboxes() {
  if (!client || !userId) return [];
  const contacts = await listPairwiseContacts();
  const results = [];
  for (const contact of contacts) {
    if (!contact || typeof contact.contact_surrogate !== "string" ||
        typeof contact.shared_secret !== "string" ||
        typeof contact.local_is_canonical_a !== "boolean") continue;
    const sent = await retryPairwiseOutboxMessagesV2(client, contact);
    results.push(...sent.map(item => ({ contact_surrogate: contact.contact_surrogate, ...item })));
  }
  if (results.length) broadcast("PAIRWISE_OUTBOX_STATUS", { results });
  return results;
}
async function recoverPairwiseInbox(source = "recovery") {
  if (!client || !userId || !accessToken) return { status: "not_ready", processed: 0 };
  const result = await pairwiseInboxProcessor.drain();
  if (result.status === "ok" && result.processed) {
    broadcast("PAIRWISE_RECOVERY_DONE", { source, processed: result.processed, cursor: result.cursor });
  }
  return result;
}
const quarantineValidationRetryAttempted = new Set();
let quarantineSnapshotSignature = null;

async function getQuarantineKeyFingerprintSnapshot(contact, record) {
  const issuedSecrets = (await listIssuedInvitations())
    .filter(item => item && !item.revoked)
    .map(item => typeof item.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(item.secret)
      ? item.secret : typeof item.id === "string" && /^[A-Za-z0-9_-]{43}$/.test(item.id) ? item.id : null)
    .filter(Boolean);
  const contactSecrets = contact
    ? [contact.pending_secret, contact.invitation_id, contact.previous_secret,
       ...(Array.isArray(contact.historical_secrets) ? contact.historical_secrets.map(item => item?.secret) : [])]
    : [];
  // Include both sets: a stale contact row must not hide a newly issued
  // invitation key, and the changed fingerprint set must trigger quarantine replay.
  const secrets = [...new Set([...contactSecrets, ...issuedSecrets]
    .filter(value => typeof value === "string" && !!value))];
  const fingerprints = [];
  for (const secret of secrets) {
    try {
      fingerprints.push(await fingerprintSupabaseSharedSecret({
        sharedSecret: secret, senderId: record.sender_id, recipientId: record.recipient_id
      }));
    } catch (error) {
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] fingerprint карантина не вычислен: " + String(error?.name || "Error") });
    }
  }
  return [...new Set(fingerprints)].sort();
}

async function persistInboxQuarantine(record, reason) {
  if (!userId) throw new Error("Inbox identity is not ready for quarantine persistence.");
  const contact = await getContact(String(record?.sender_id || "").toLowerCase());
  const keyFingerprints = await getQuarantineKeyFingerprintSnapshot(contact, record);
  const id = await saveSupabaseInboxQuarantine({ userId, record, reason, keyFingerprints });
  return { id, keyFingerprints };
}

async function retryInboxQuarantine() {
  if (!userId || !processorPort || !ports.has(processorPort)) return;
  const initial = await listSupabaseInboxQuarantine(userId);
  const storageSnapshot = {
    status: initial.length ? "records_present" : "empty",
    user: userId.slice(0, 8),
    count: initial.length,
    recipient_seq: initial.map(item => String(item.recipient_seq)),
    records: initial.map(item => ({
      recipient_seq: String(item.recipient_seq), sender: String(item.sender_id || "").slice(0, 8),
      reason: String(item.reason || "unknown"), attempts: Number(item.attempts || 0),
      first_seen_at: item.first_seen_at || null, updated_at: item.updated_at || null
    }))
  };
  const signature = JSON.stringify(storageSnapshot);
  if (signature !== quarantineSnapshotSignature) {
    quarantineSnapshotSignature = signature;
    broadcast("WORKER_DEBUG", { message: "[Supabase inbox] QUARANTINE STORAGE SNAPSHOT: " + signature + "." });
  }
  if (!initial.length) return;
  const senderIds = [...new Set(initial.map(item => item.sender_id))];
  for (const senderId of senderIds) {
    let progressed = true;
    let pass = 0;
    while (progressed && pass <= initial.length) {
      pass++;
      progressed = false;
      const items = (await listSupabaseInboxQuarantine(userId))
        .filter(item => item.sender_id === senderId)
        .sort((a, b) => BigInt(a.recipient_seq) < BigInt(b.recipient_seq) ? -1 : BigInt(a.recipient_seq) > BigInt(b.recipient_seq) ? 1 : 0);
      if (!items.length) break;
      const contact = await getContact(senderId);
      let eligibleCount = 0;
      let skipped = 0;
      const inventory = [];
      for (const item of items) {
        const current = await getQuarantineKeyFingerprintSnapshot(contact, item.record);
        const stored = Array.isArray(item.key_fingerprints) ? item.key_fingerprints : [];
        const keySetChanged = JSON.stringify(stored) !== JSON.stringify(current);
        const sequenceGap = item.reason === "sender_sequence_gap";
        const validationFailure = item.reason === "invalid_key_recovery";
        const unknownMessageType = item.reason === "unknown_message_type";
        const aesFailure = item.reason === "aes_gcm_decrypt_failed";
        const retryKey = senderId + ":" + String(item.recipient_seq);
        const retryAlreadyAttempted = quarantineValidationRetryAttempted.has(retryKey);
        const validationRetry = validationFailure && !retryAlreadyAttempted;
        const unknownTypeRetry = unknownMessageType && !retryAlreadyAttempted;
        const invalidBodyRetry = item.reason === "invalid_message_body" && !retryAlreadyAttempted;
        const aesRetry = aesFailure && Number(item.attempts || 0) <= 1;
        const eligible = shouldRetrySupabaseInboxQuarantine({
          reason: item.reason, retryAlreadyAttempted, keySetChanged, attempts: item.attempts
        });
        if (!eligible) skipped++;
        inventory.push({
          recipient_seq: String(item.recipient_seq), reason: String(item.reason || "unknown"),
          attempts: Number(item.attempts || 0), stored_fingerprints: stored, current_fingerprints: current,
          action: sequenceGap ? "retry_sequence_gap" :
            unknownTypeRetry ? "retry_newly_supported_message_type_once" :
            invalidBodyRetry ? "retry_legacy_message_body_once" :
            validationRetry ? "retry_validation_once" :
            aesRetry ? "retry_aes_decrypt_once" :
            keySetChanged ? "retry_key_change" :
            aesFailure ? "skip_aes_diagnostic_retry_already_attempted" :
            validationFailure ? "skip_validation_already_attempted" : "skip_unchanged_fingerprints"
        });
        if (!eligible) continue;
        if (validationRetry || unknownTypeRetry || invalidBodyRetry) quarantineValidationRetryAttempted.add(retryKey);
        eligibleCount++;
        if (sequenceGap) {
          const backfill = await backfillSenderSequenceGap(item);
          if (!backfill.ready) continue;
        }
        const result = await processContiguous(item.record, "повтор карантина", { quarantineReplay: true });
        if (result === true) {
          await deleteSupabaseInboxQuarantine(userId, item.recipient_seq);
          progressed = true;
          broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Карантинная запись восстановлена: recipient_seq=" +
            item.recipient_seq + "; sender=" + senderId.slice(0, 8) + "; reason=" + item.reason + "." });
        }
      }
      broadcast("WORKER_DEBUG", { message: "[Supabase inbox] QUARANTINE INVENTORY: " + JSON.stringify({
        sender: senderId.slice(0, 8), total: items.length,
        recipient_seq: items.map(item => String(item.recipient_seq)),
        eligible: eligibleCount, skipped_unchanged_fingerprints: skipped, records: inventory
      }) + "." });
      if (eligibleCount) broadcast("WORKER_DEBUG", { message: "[Supabase inbox] Повтор карантина: sender=" +
        senderId.slice(0, 8) + "; pass=" + pass + "; checked=" + eligibleCount +
        "; skipped_unchanged=" + skipped + "; progress=" + (progressed ? "yes" : "no") + "." });
    }
  }
}

async function connect(port, id, token) {
  const normalizedId = String(id || "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalizedId) ||
      typeof token !== "string" || token.length < 20) {
    throw new Error("SharedWorker получил некорректную identity или access token.");
  }
  if (client && normalizedId !== userId) {
    throw new Error("Один SharedWorker не может переключаться между разными Auth identity.");
  }
  userId = normalizedId;
  accessToken = token;
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
        storageKey: AUTH_KEY
      },
      global: { fetch: workerAuthenticatedFetch },
      realtime: { params: { eventsPerSecond: 10 }, accessToken: async () => accessToken }
    });
  }
  await client.realtime.setAuth();
  if (!ports.has(port)) throw new Error("SharedWorker port закрыт во время CONNECT.");
  if (!channel) {
    channel = client.channel("inbox:" + userId, { config: { private: true } })
      .on("broadcast", { event: "INSERT" }, event => {
        const record = event?.payload?.record || event?.record || null;
        if (!record) return;
        stats.realtime++;
        const pairwise = typeof record.sender_surrogate === "string";
        enqueue(() => pairwise ? recoverPairwiseInbox("Realtime") : processRealtimeRecord(record))
          .catch(error => {
            broadcast("WORKER_ERROR", { message: (pairwise ? "Pairwise Realtime queue: " : "Realtime queue: ") + String(error?.message || error).slice(0, 300) });
            scheduleRecoveryRetry();
          });
      })
      .subscribe(status => {
        realtimeStatus = status;
        broadcast("REALTIME_STATUS", { status, snapshot: snapshot() });
        if (status === "SUBSCRIBED") {
          enqueue(async () => {
            await retryInboxQuarantine();
            await recoverRows();
            await recoverPairwiseInbox("SUBSCRIBED");
            await retryPairwiseOutboxes();
          }).catch(error => {
            broadcast("WORKER_ERROR", { message: "Initial quarantine/Inbox recovery: " + String(error?.message || error).slice(0, 300) });
            scheduleRecoveryRetry();
          });
        }
      });
  }
  const cursor = await readCursor();
  // Auth can emit INITIAL_SESSION/TOKEN_REFRESHED immediately after the page
  // posts CONNECT, while this async handshake is still awaiting IndexedDB.
  // Apply every queued token before making the port eligible.
  while (pendingSessionUpdates.has(port)) {
    const updates = pendingSessionUpdates.get(port) || [];
    pendingSessionUpdates.delete(port);
    for (const update of updates) {
      if (!ports.has(port)) throw new Error("SharedWorker port закрыт во время применения Auth update.");
      accessToken = update.accessToken;
      await client.realtime.setAuth();
      send(port, "SESSION_UPDATE_RESULT", { ok: true, queued: true, realtimeStatus, identityPresent: true });
    }
  }
  // DISCONNECT/close may arrive while an awaited handshake step is running.
  // Never resurrect a port that has already been detached.
  if (!ports.has(port)) throw new Error("SharedWorker port закрыт до завершения CONNECT.");
  // A port becomes eligible only after the entire handshake, including cursor
  // access, has completed successfully.
  connectedPorts.add(port);
  processorPort ||= port;
  // A processor may connect after an earlier recovery attempt had no eligible
  // page to acknowledge records. Retry now that one is available.
  if (processorPort === port) scheduleRecoveryRetry();
  send(port, "CONNECTED", { cursor, snapshot: snapshot(), isProcessor: processorPort === port });
}
function detachPort(port, reason = "MessagePort отключён.") {
  const wasProcessor = processorPort === port;
  ports.delete(port);
  connectedPorts.delete(port);
  pendingSessionUpdates.delete(port);
  if (wasProcessor) {
    processorPort = connectedPorts.values().next().value || null;
    for (const [id, pending] of pendingProcessors) {
      clearTimeout(pending.timeout);
      pendingProcessors.delete(id);
      pending.reject(new Error("Вкладка-обработчик Inbox отключилась до подтверждения обработки."));
    }
    broadcast("WORKER_DEBUG", {
      message: "[SharedWorker Inbox] обработчик отключён (" + reason + "); новый обработчик=" +
        (processorPort ? "выбран" : "ожидается подключение") + ". Durable cursor не продвинут незавершённым подтверждением."
    });
    if (processorPort) scheduleRecoveryRetry();
  }
}
function handlePortMessage(port, message) {
  const data = message || {};
  if (data.type === "CONNECT") {
    // Serialize CONNECT handshakes: setAuth is client-wide, not port-local.
    const attempt = connectTail.then(() => connect(port, data.userId, data.accessToken));
    connectTail = attempt.catch(() => {});
    attempt.catch(error => {
      // Preserve an already-connected port if a later duplicate CONNECT fails.
      if (!connectedPorts.has(port)) detachPort(port, "CONNECT завершился ошибкой");
      send(port, "WORKER_ERROR", { message: String(error?.message || error).slice(0, 400) });
    });
  } else if (data.type === "SESSION_UPDATE") {
    // Every page-side Auth refresh must be acknowledged; silently dropping an
    // update makes Realtime authorization failures indistinguishable from RLS.
    if (typeof data.accessToken !== "string" || data.accessToken.length < 20) {
      send(port, "SESSION_UPDATE_RESULT", { ok: false, reason: "INVALID_ACCESS_TOKEN" });
    } else if (!ports.has(port)) {
      send(port, "SESSION_UPDATE_RESULT", { ok: false, reason: "PORT_NOT_CONNECTED" });
    } else if (!connectedPorts.has(port) || !client || !userId) {
      const queued = pendingSessionUpdates.get(port) || [];
      queued.push({ accessToken: data.accessToken });
      pendingSessionUpdates.set(port, queued);
    } else {
      // The callback is the source of truth for both this update and heartbeats.
      const attempt = connectTail.then(async () => {
        if (!connectedPorts.has(port) || !client || !userId) {
          throw new Error("Auth update arrived after the page disconnected.");
        }
        accessToken = data.accessToken;
        await client.realtime.setAuth();
        send(port, "SESSION_UPDATE_RESULT", { ok: true, realtimeStatus, identityPresent: true });
      });
      connectTail = attempt.catch(() => {});
      attempt.catch(error => {
        const message = String(error?.message || error).slice(0, 250);
        send(port, "SESSION_UPDATE_RESULT", { ok: false, reason: message });
        broadcast("WORKER_ERROR", { message: "Realtime auth update: " + message });
      });
    }
  } else if (data.type === "VALIDATE_INBOX_GRANT") {
    const payload = data.payload;
    const localUserId = String(data.localUserId || "").toLowerCase();
    resolveSupabaseInboxSenderGrant({
      payload,
      localUserId,
      getPeerIdentity: async peerId => {
        const contact = await getContact(String(peerId || "").toLowerCase());
        if (!contact) throw new Error("This contact is not saved on this device.");
        if (typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id)) {
          throw new Error("Contact has no valid shared invitation key.");
        }
        return { user_id: contact.user_id };
      },
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    }).then(result => {
      send(port, "INBOX_GRANT_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_GRANT_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "SAVE_INBOX_QUARANTINE") {
    persistInboxQuarantine(data.record, data.reason).then(result => {
      send(port, "INBOX_QUARANTINE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_QUARANTINE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_SIGNALING_INBOX_EVENT") {
    processSignalingInboxRecord(data.record, data.message, data.keySlot).then(result => {
      send(port, "INBOX_SIGNAL_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_SIGNAL_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_CHAT_INBOX_EVENT") {
    processChatInboxEvent(data.record, data.message, data.keySlot).then(result => {
      send(port, "INBOX_CHAT_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_CHAT_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_HISTORICAL_KEY_RECOVERY") {
    const payload = data.payload;
    const peerId = String(data.peerId || "").toLowerCase();
    processSupabaseHistoricalKeyRecovery({
      peer: peerId,
      localUserId: String(data.localUserId || "").toLowerCase(),
      payload,
      getContact,
      verifyGrant: value => resolveSupabaseInboxSenderGrant({
        payload: value,
        localUserId: String(data.localUserId || "").toLowerCase(),
        getPeerIdentity: async id => {
          const contact = await getContact(String(id || "").toLowerCase());
          if (!contact) throw new Error("This contact is not saved on this device.");
          if (typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id)) {
            throw new Error("Contact has no valid shared invitation key.");
          }
          return { user_id: contact.user_id };
        },
        resolveGrant: resolveActiveInvitationGrantForUser,
        onDebug: message => broadcast("WORKER_DEBUG", { message })
      }),
      fingerprintSecret: fingerprintSupabaseSharedSecret,
      updateContact,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    }).then(result => {
      send(port, "INBOX_HISTORY_RECOVERY_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_HISTORY_RECOVERY_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_CONTACT_ACCEPT") {
    acceptSupabaseInboxContact({
      record: data.record,
      message: data.message,
      expectedInvitationId: data.expectedInvitationId,
      localUserId: String(data.localUserId || "").toLowerCase(),
      getIssuedInvitation,
      consumeIssuedInvitation,
      getContact,
      listContacts,
      saveContact
    }).then(result => {
      send(port, "INBOX_CONTACT_ACCEPT_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_CONTACT_ACCEPT_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_SENDER_SEQUENCE") {
    const operation = String(data.operation || "");
    const peerId = String(data.peerId || "").toLowerCase();
    let task;
    if (operation === "state") task = getSupabaseSequenceState(peerId);
    else if (operation === "inspect") task = getSupabaseSequenceState(peerId).then(state => {
      const incoming = BigInt(state.incoming);
      const target = BigInt(String(data.sequence || ""));
      return {
        ...state,
        status: target <= incoming ? "duplicate" :
          target === incoming + 1n ? "next" : "gap",
        expected: (incoming + 1n).toString()
      };
    });
    else if (operation === "advance") task = advanceSupabaseIncomingSequence(peerId, data.sequence);
    else if (operation === "mark_out_of_order") task = markSupabaseIncomingSequenceHandledOutOfOrder(peerId, data.sequence);
    else task = Promise.reject(new Error("Unknown sender sequence operation."));
    Promise.resolve(task).then(result => {
      send(port, "INBOX_SEQUENCE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_SEQUENCE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "FLUSH_OUTBOX_FOR_PEER") {
    const peerId = String(data.peerId || "").toLowerCase();
    Promise.resolve().then(async () => {
      if (!client || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for outbox recovery.");
      }
      const contact = await getContact(peerId);
      return flushSupabaseOutboxQueue({
        contact, senderId: userId,
        listMessages: listSupabaseOutboxMessages,
        saveEnvelope: saveSupabaseOutboxEnvelope,
        deleteMessage: deleteSupabaseOutboxMessage,
        encryptMessage: encryptSupabaseMessage,
        fingerprintSecret: fingerprintSupabaseSharedSecret,
        submitMessage: ({ payload, recipientId }) => client.rpc("submit_message", {
          p_payload: payload, p_recipient_id: recipientId, p_invitation_id: null
        })
      });
    }).then(result => {
      send(port, "OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "OUTBOUND_MESSAGE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE") {
    const contactSurrogate = String(data.contactSurrogate || "");
    Promise.resolve().then(async () => {
      if (!client || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for pairwise outbound publishing.");
      }
      if (typeof data.messageType !== "string" || !data.body || typeof data.body !== "object" || Array.isArray(data.body)) {
        throw new TypeError("A pairwise message type and body are required.");
      }
      const contact = (await listPairwiseContacts()).find(item => item.contact_surrogate === contactSurrogate);
      if (!contact) throw new Error("Pairwise contact is not saved on this device.");
      if (data.messageType === "text") {
        const text = typeof data.body.text === "string" ? data.body.text.trim() : "";
        if (!text || text.length > 2000) throw new TypeError("Pairwise text must contain between 1 and 2000 characters.");
        const body = { ...data.body, text, message_id: data.body.message_id || crypto.randomUUID() };
        const result = await queueAndSubmitPairwiseMessageV2(client, contact, "text", body, data.dedupeKey || null);
        return { ...result, contact_surrogate: contactSurrogate };
      }
      return queueAndSubmitPairwiseMessageV2(client, contact, data.messageType, data.body, data.dedupeKey || null);
    }).then(result => {
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
      broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind: "message" });
    }).catch(error => {
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PUBLISH_OUTBOUND_MESSAGE") {
    const peerId = String(data.peerId || "").toLowerCase();
    Promise.resolve().then(async () => {
      if (!client || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for outbound publishing.");
      }
      const contact = await getContact(peerId);
      const outboxDependencies = {
        enqueueMessage: enqueueSupabaseOutboxMessage,
        listMessages: listSupabaseOutboxMessages,
        saveEnvelope: saveSupabaseOutboxEnvelope,
        deleteMessage: deleteSupabaseOutboxMessage,
        encryptMessage: encryptSupabaseMessage,
        fingerprintSecret: fingerprintSupabaseSharedSecret,
        submitMessage: ({ payload, recipientId }) => client.rpc("submit_message", {
          p_payload: payload, p_recipient_id: recipientId, p_invitation_id: null
        })
      };
      if (data.messageType !== "key_recovery" && contact?.previous_secret) {
        try {
          await sendSupabaseHistoricalKeyRecovery({
            peerId, localUserId: userId, getContact, updateContact,
            fingerprintSecret: fingerprintSupabaseSharedSecret,
            sendMessage: args => sendSupabaseOutboxMessage({ ...args, ...outboxDependencies }),
            onDebug: message => broadcast("WORKER_DEBUG", { message })
          });
        } catch (error) {
          broadcast("WORKER_DEBUG", { message: "[e2ee] HISTORICAL KEY RECOVERY SEND FAILED: peer=" +
            peerId.slice(0, 8) + "; " + String(error?.message || error) + "." });
        }
      }
      const preparedBody = await prepareSupabaseOutboundMessage({
        contact,
        type: data.messageType,
        body: data.body,
        initiateKeyRotation: () => initiateSupabaseInboxKeyRotation({
          peerId, localUserId: userId, getContact, updateContact,
          onDebug: message => broadcast("WORKER_DEBUG", { message })
        })
      });
      const currentContact = await getContact(peerId);
      return sendSupabaseOutboxMessage({
        contact: currentContact || contact, senderId: userId,
        type: data.messageType, body: preparedBody,
        ...outboxDependencies
      });
    }).then(result => {
      send(port, "OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "OUTBOUND_MESSAGE_RESULT", {
        requestId: data.requestId, ok: false,
        error: {
          name: String(error?.name || "Error"),
          message: String(error?.message || error).slice(0, 240),
          retryable: error?.retryable === true,
          queuedSequence: error?.queuedSequence || null
        }
      });
    });
  } else if (data.type === "INITIATE_INBOX_KEY_ROTATION") {
    initiateSupabaseInboxKeyRotation({
      peerId: String(data.peerId || "").toLowerCase(),
      localUserId: String(data.localUserId || "").toLowerCase(),
      getContact,
      updateContact,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    }).then(result => {
      send(port, "INBOX_ROTATION_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_ROTATION_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROCESS_INBOX_KEY_ROTATION") {
    const dependencies = {
      localUserId: String(data.localUserId || "").toLowerCase(),
      payload: data.payload,
      type: data.messageType,
      getContact,
      updateContact,
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message }),
      publishRotationResponse: async ({ peerId, response }) => {
        if (!client || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
          throw new Error("SharedWorker Supabase session is not ready to publish rotation response.");
        }
        const contact = await getContact(peerId);
        return sendSupabaseOutboxMessage({
          contact, senderId: userId, type: "rotation_response", body: response,
          enqueueMessage: enqueueSupabaseOutboxMessage,
          listMessages: listSupabaseOutboxMessages,
          saveEnvelope: saveSupabaseOutboxEnvelope,
          deleteMessage: deleteSupabaseOutboxMessage,
          encryptMessage: encryptSupabaseMessage,
          fingerprintSecret: fingerprintSupabaseSharedSecret,
          submitMessage: ({ payload, recipientId }) => client.rpc("submit_message", {
            p_payload: payload, p_recipient_id: recipientId, p_invitation_id: null
          })
        });
      }
    };
    processSupabaseInboxKeyRotation(dependencies).then(result => {
      send(port, "INBOX_ROTATION_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_ROTATION_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PROMOTE_INBOX_PENDING_KEY") {
    promoteSupabaseInboxPendingKey({
      localUserId: String(data.localUserId || "").toLowerCase(),
      payload: data.payload,
      type: data.messageType,
      getContact,
      updateContact,
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
    }).then(result => {
      send(port, "INBOX_ROTATION_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "INBOX_ROTATION_RESULT", {
        requestId: data.requestId, ok: false,
        error: { message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "DECRYPT_INBOX_RECORD") {
    decryptSupabaseInboxWithLocalKeys(data.record, {
      getContact, listIssuedInvitations,
      decrypt: (record, sharedSecret) => decryptSupabaseInboxEnvelope(record, sharedSecret),
      fingerprint: (sharedSecret, record) => fingerprintSupabaseSharedSecret({sharedSecret,senderId:record.sender_id,recipientId:record.recipient_id})
    }).then(result => {
      // Key material stays in shared IndexedDB/Worker; only plaintext returns to this port.
      send(port, "DECRYPT_INBOX_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "DECRYPT_INBOX_RESULT", {requestId:data.requestId,ok:false,error:{name:String(error?.name||"Error"),message:String(error?.message||error).slice(0,240)}});
    });
  } else if (data.type === "PROCESS_RESULT") {
    const pending = pendingProcessors.get(data.requestId);
    // Only the exact port that received this request may acknowledge it.
    // Other tabs and stale processor ports cannot advance the durable cursor.
    if (pending && isAuthorizedInboxProcessorAck({ pendingPort: pending.port, messagePort: port, processorPort })) {
      clearTimeout(pending.timeout);
      pendingProcessors.delete(data.requestId);
      pending.resolve(data.result);
    }
  } else if (data.type === "RECOVER") {
    enqueue(async () => {
      // Visibility/notification recovery must retry durable quarantine as well as
      // fetch rows beyond the recipient cursor. Quarantined rows may already be
      // behind that cursor, so recoverRows() alone can never replay them.
      await retryInboxQuarantine();
      await recoverRows();
    }).catch(error =>
      send(port, "WORKER_ERROR", { message: "Inbox recovery: " + String(error?.message || error).slice(0, 300) }));
  } else if (data.type === "STATUS") {
    send(port, "STATUS", { snapshot: snapshot() });
  } else if (data.type === "DISCONNECT") {
    detachPort(port, "получен DISCONNECT");
  } else if (data.type === "AUTH_UNAVAILABLE") {
    // Sign-out is client-wide auth state. Serialize it with CONNECT/SESSION_UPDATE
    // and ignore notifications from ports that never completed CONNECT.
    if (connectedPorts.has(port)) {
      const attempt = connectTail.then(async () => {
        if (!connectedPorts.has(port)) return;
        accessToken = null;
        await client?.realtime.setAuth();
      });
      connectTail = attempt.catch(() => {});
      attempt.catch(error =>
        broadcast("WORKER_ERROR", { message: "Realtime auth sign-out: " + String(error?.message || error).slice(0, 250) }));
    }
  }
}
onconnect = event => {
  const port = event.ports[0];
  ports.add(port);
  port.start();
  port.onmessage = event => handlePortMessage(port, event.data);
  // A tab may disappear without running pagehide. The MessagePort close event
  // is the explicit signal that its processing endpoint is no longer usable.
  port.addEventListener("close", () => detachPort(port, "MessagePort close event"));
  send(port, "READY", { sdkVersion: "2.120.0" });
};
