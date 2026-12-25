import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import {
  getLocalPairwiseContacts, getPairwiseInboxCursor, setPairwiseInboxCursor,
  advancePairwiseIncomingSequence,
  persistPairwiseInboxPending,
  acceptPairwiseInboxTransportRow, listPairwiseInboxPending, deletePairwiseInboxPending,
  addPairwiseConversationEvent, updatePairwiseConversationDeliveryStatus,
  savePairwiseInboxQuarantine, getPairwiseCallState, setPairwiseCallState, savePairwisePushPermission,
  listIssuedPairwiseInvitations, savePairwiseContact, deletePairwiseContact,
  getPairwiseContact, commitPairwiseInboxProcessing,
  listPairwiseContactDeletionOperations, listPairwiseOutboxMessages
} from "./local-store.js?v=81";
import { decryptPairwiseInboxRowV2, fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2, retryPairwiseOutboxMessagesV2 } from "./pairwise-inbox-client-v2.mjs?v=38";
import { createPairwiseSharedWorkerInboxProcessor } from "./pairwise-sharedworker-inbox-v2.mjs?v=26";
import {
  decryptPairwiseRotationHeaderV2,
  decryptPairwiseRotationBodyV2,
  extractPairwiseCryptoEnvelopeV2
} from "./pairwise-rotation-envelope-v2.mjs?v=2";
import { unwrapPairwiseRotationKey } from "./pairwise-rotation-keys-v2.mjs?v=1";
import { applyPairwiseIncomingKeyTransition } from "./pairwise-key-state-v2.mjs?v=1";
import { reducePairwiseCallSignal } from "./pairwise-call-domain-v2.mjs?v=3";

const INSTANCE_ID = crypto.randomUUID();
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const DB_NAME = "voicelink-local-pairwise-v2";
const DB_VERSION = 1;
const AUTH_KEY = "voicelink-supabase-auth-v1";
const ports = new Set();
const deletedPairwiseSurrogates = new Set();
const deletingPairwiseSurrogates = new Set();
const pendingSessionUpdates = new Map();
const pendingPushTargetRequests = new Map();
const outboxDrainPromises = new Map();
const outboxDrainRequested = new Set();
const outboxAwaitingSubscribe = new Map();
const outboxDefinitiveBlocked = new Set();
const connectedPorts = new Set();
let client = null;
let channel = null;
let userId = null;
let accessToken = null;
let realtimeStatus = "WAITING";
let subscribedGeneration = 0;
let connectTail = Promise.resolve();
const stats = { realtime: 0, recovery: 0, processed: 0, duplicates: 0, blocked: 0 };

function send(port, type, payload = {}) {
  try { port?.postMessage({ type, instanceId: INSTANCE_ID, ...payload }); } catch {}
}
function broadcast(type, payload = {}) {
  for (const port of ports) send(port, type, payload);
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
let queueTail = Promise.resolve();
function enqueue(task) {
  const result = queueTail.then(task);
  queueTail = result.catch(() => {});
  return result;
}

async function resolveUnlinkedPairwiseContact(row) {
  if (!row || typeof row.sender_surrogate !== "string" ||
      !/^[0-9a-f]{16}$/.test(row.sender_surrogate)) return null;
  let envelope;
  try { envelope = extractPairwiseCryptoEnvelopeV2(row.payload); }
  catch { return null; }
  if (typeof envelope.rotation !== "string") return null;
  if (deletedPairwiseSurrogates.has(row.sender_surrogate) ||
      deletingPairwiseSurrogates.has(row.sender_surrogate)) return null;
  const issued = await listIssuedPairwiseInvitations();
  const candidates = issued.filter(item =>
    typeof item?.invitation_id === "string" && /^[A-Za-z0-9_-]{43}$/.test(item.invitation_id) &&
    typeof item.creator_public_key === "string" && item.creator_private_key?.type === "private"
  );
  broadcast("WORKER_DEBUG", { message: "[Pairwise link] неизвестный sender=" +
    row.sender_surrogate.slice(0, 8) + "; issued RSA invitations=" + candidates.length +
    "; inbox_seq=" + String(row.inbox_seq) + "." });
  if (!candidates.length) return null;
  const matches = [];
  const failureStages = [];
  for (const invitation of candidates) {
    for (const localIsCanonicalA of [false, true]) {
      let stage = "rotation-header";
      try {
        const header = await decryptPairwiseRotationHeaderV2({
          sharedSecret: invitation.invitation_id,
          localIsCanonicalA,
          senderSeq: String(row.sender_seq),
          envelope
        });
        stage = "rsa-key-unwrap";
        const nextSecret = await unwrapPairwiseRotationKey(
          invitation.creator_private_key, header.wrapped_symmetric_key
        );
        stage = "rotation-body";
        const message = await decryptPairwiseRotationBodyV2({
          sharedSecret: nextSecret,
          localIsCanonicalA,
          senderSeq: String(row.sender_seq),
          envelope
        });
        stage = "link-message-validation";
        const keys = Object.keys(message.body || {}).sort();
        if (message.type === "PAIRWISE_CONTACT_LINKED" &&
            keys.length === 1 && keys[0] === "invitation_id" &&
            message.body.invitation_id === invitation.invitation_id) {
          matches.push({ invitation, localIsCanonicalA, header });
        } else {
          failureStages.push(stage + ":message_mismatch");
        }
      } catch (error) {
        const name = String(error?.name || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 32);
        failureStages.push(stage + ":" + (name || "Error"));
      }
    }
  }
  if (!matches.length) {
    broadcast("WORKER_DEBUG", { message: "[Pairwise link] первое rotation-приглашение не прошло проверку; checked=" +
      (candidates.length * 2) + "; failures=" + failureStages.join(",") +
      "; sender_seq=" + String(row.sender_seq) + "; inbox_seq=" + String(row.inbox_seq) + "." });
    return null;
  }
  if (matches.length !== 1) throw new Error("ambiguous_pairwise_contact_linked_secret");
  if (deletedPairwiseSurrogates.has(row.sender_surrogate) ||
      deletingPairwiseSurrogates.has(row.sender_surrogate)) return null;
  const match = matches[0];
  const bootstrap = match.invitation.invitation_id;
  const saved = await savePairwiseContact({
    contact_surrogate: row.sender_surrogate,
    ...(typeof match.invitation.local_contact_name === "string" && match.invitation.local_contact_name
      ? { display_name: match.invitation.local_contact_name } : {}),
    shared_secret: bootstrap,
    current_outgoing_secret: bootstrap,
    local_is_canonical_a: match.localIsCanonicalA,
    peer_proposed_keys: [bootstrap],
    own_rsa_public_key: match.invitation.creator_public_key,
    own_rsa_private_key: match.invitation.creator_private_key,
    own_rsa_private_keys: [{
      public_key: match.invitation.creator_public_key,
      private_key: match.invitation.creator_private_key
    }],
    peer_rsa_public_key: match.header.new_public_key,
    outgoing_rotation_required: true
  });
  if (deletedPairwiseSurrogates.has(row.sender_surrogate) ||
      deletingPairwiseSurrogates.has(row.sender_surrogate)) {
    await deletePairwiseContact(row.sender_surrogate);
    return null;
  }
  broadcast("WORKER_DEBUG", { message: "[Pairwise link] аутентифицирован новый контакт; surrogate=" +
    saved.contact_surrogate.slice(0, 8) + "; role=" + String(saved.local_is_canonical_a) + "." });
  return saved;
}

const pairwiseInboxProcessor = createPairwiseSharedWorkerInboxProcessor({
  fetchInbox: (contacts, cursor, limit) => fetchPairwiseInboxV2(client, contacts, cursor, limit),
  decryptMessage: decryptPairwiseInboxRowV2,
  listContacts: async () => (await getLocalPairwiseContacts()).filter(contact => !deletedPairwiseSurrogates.has(contact.contact_surrogate)),
  readCursor: getPairwiseInboxCursor,
  writeCursor: async value => {
    const previous = await getPairwiseInboxCursor();
    await setPairwiseInboxCursor(value);
    broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox cursor] persisted; user=" + String(userId || "none").slice(0, 8) + "; previous=" + previous + "; next=" + String(value) + "." });
  },
  persistPending: row => deletedPairwiseSurrogates.has(row.sender_surrogate)
    ? Promise.resolve() : persistPairwiseInboxPending(row),
  acceptTransportRow: acceptPairwiseInboxTransportRow,
  listPending: contactSurrogate => deletedPairwiseSurrogates.has(contactSurrogate)
    ? Promise.resolve([]) : listPairwiseInboxPending(contactSurrogate),
  deletePending: deletePairwiseInboxPending,
  isContactDeleted: contactSurrogate => deletedPairwiseSurrogates.has(contactSurrogate),
  isContactBlocked: contactSurrogate => deletedPairwiseSurrogates.has(contactSurrogate) ||
    deletingPairwiseSurrogates.has(contactSurrogate),
  advanceIncomingSequence: (contactSurrogate, seq) => deletedPairwiseSurrogates.has(contactSurrogate)
    ? Promise.resolve() : advancePairwiseIncomingSequence(contactSurrogate, seq),
  persistConversationEvent: event => deletedPairwiseSurrogates.has(event.contact_surrogate)
    ? Promise.resolve() : addPairwiseConversationEvent(event),
  sendDeliveryReceipt: async (contact, messageId) => {
    if (deletedPairwiseSurrogates.has(contact.contact_surrogate) ||
        deletingPairwiseSurrogates.has(contact.contact_surrogate)) return;
    const result = await queueAndSubmitPairwiseMessageV2(
      client, contact, "delivered", { message_id: messageId }, "delivery-receipt:" + messageId
    );
    if (realtimeStatus === "SUBSCRIBED") {
      void drainPairwiseOutboxForContact(contact).catch(error => broadcast("WORKER_ERROR", {
        message: "Pairwise Outbox drain after delivery receipt enqueue: " + String(error?.message || error).slice(0, 300)
      }));
    }
    return result;
  },
  updateDelivery: (contactSurrogate, messageId, status, createdAt) => deletedPairwiseSurrogates.has(contactSurrogate)
    ? Promise.resolve() : updatePairwiseConversationDeliveryStatus(contactSurrogate, messageId, status, createdAt),
  handlePushPermission: async ({ contact, row }) => {
    const permissionCiphertext = row.push_permission_ciphertext;
    if (typeof permissionCiphertext !== "string" || !permissionCiphertext) return;
    await savePairwisePushPermission(contact.contact_surrogate, permissionCiphertext);
    broadcast("PAIRWISE_PUSH_PERMISSION_UPDATED", { contactSurrogate: contact.contact_surrogate });
  },
  handleCallMessage: async ({ contact, row, message }) => {
    const now = Date.now();
    const storedState = await getPairwiseCallState(contact.contact_surrogate);
    const transition = reducePairwiseCallSignal({
      state: storedState,
      type: message.type,
      body: message.body,
      direction: "incoming",
      localIsCanonicalA: contact.local_is_canonical_a,
      now
    });
    broadcast("WORKER_DEBUG", { message: "[Pairwise call reducer] type=" + message.type +
      "; call_id=" + String(message.body.call_id) +
      "; current_call_id=" + String(storedState?.call_id || "none") +
      "; action=" + transition.action +
      "; reason=" + String(transition.reason || "none") +
      "; current_status=" + String(storedState?.status || "none") + "." });
    if (transition.state && transition.state !== storedState) {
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
  quarantine: (row, reason) => deletedPairwiseSurrogates.has(row.sender_surrogate)
    ? Promise.resolve() : savePairwiseInboxQuarantine({
    contactSurrogate: row.sender_surrogate, inboxSeq: row.inbox_seq,
    payload: { sender_seq: row.sender_seq, conversation_context: row.conversation_context, payload: row.payload, created_at: row.created_at },
    reason
  }),
  onConversationUpdated: (contactSurrogate, kind) => broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind }),
  onDiagnostic: event => broadcast("WORKER_DEBUG", { message: "[Pairwise trace] " + event.event + " " + JSON.stringify(Object.fromEntries(Object.entries(event).filter(([key]) => key !== "event"))) }),
  resolveUnknownContact: resolveUnlinkedPairwiseContact,
  handleContactLinked: async ({ message }) => {
    const issued = await listIssuedPairwiseInvitations();
    return issued.some(item => item?.invitation_id === message?.body?.invitation_id);
  },
  commitAuthenticatedMessage: async ({ contact, message, keyTransition, innerSeq, inboxSeq }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const stored = await getPairwiseContact(contact.contact_surrogate);
      if (!stored) throw new Error("Pairwise contact disappeared before Inbox commit.");
      const revision = Number.isSafeInteger(stored.key_state_revision) ? stored.key_state_revision : 0;
      let keyStatePatch = {};
      if (keyTransition) {
        const updated = applyPairwiseIncomingKeyTransition(stored, keyTransition);
        keyStatePatch = {
          shared_secret: updated.shared_secret,
          current_outgoing_secret: updated.current_outgoing_secret,
          peer_proposed_keys: updated.peer_proposed_keys,
          own_rsa_private_keys: updated.own_rsa_private_keys,
          own_rsa_public_key: updated.own_rsa_public_key ?? null,
          own_rsa_private_key: updated.own_rsa_private_key ?? null,
          peer_rsa_public_key: updated.peer_rsa_public_key ?? null
        };
      }
      try {
        await commitPairwiseInboxProcessing({
          contactSurrogate: contact.contact_surrogate,
          innerSequence: innerSeq,
          inboxSequence: inboxSeq,
          keyStatePatch,
          expectedKeyStateRevision: revision,
          invitationIdToDelete: message.type === "PAIRWISE_CONTACT_LINKED"
            ? message.body?.invitation_id ?? null : null
        });
        if (keyTransition) {
          broadcast("WORKER_DEBUG", { message: "[Pairwise key state] atomically committed authenticated " +
            (keyTransition.rotation ? "peer rotation" : "message key") +
            "; contact=" + contact.contact_surrogate.slice(0, 8) + "." });
        }
        return;
      } catch (error) {
        if (String(error?.message || error) !== "pairwise_contact_state_changed" || attempt === 2) throw error;
      }
    }
  },
  onContactLinked: async ({ contact }) => {
    broadcast("PAIRWISE_CONTACT_LINKED", { contactSurrogate: contact.contact_surrogate });
  }
});
let pushTargetRequestCounter = 0;
function requestPairwisePushTarget(preferredPort = null) {
  const port = preferredPort && connectedPorts.has(preferredPort)
    ? preferredPort : connectedPorts.values().next().value;
  if (!port) return Promise.resolve(null);
  const requestId = "push-target-" + (++pushTargetRequestCounter) + "-" + INSTANCE_ID.slice(0, 8);
  broadcast("WORKER_DEBUG", { message: "[Pairwise push bootstrap] requesting target; request=" + requestId +
    "; preferredPort=" + !!preferredPort + "; permission request is optional." });
  return new Promise(resolve => {
    pendingPushTargetRequests.set(requestId, { resolve, port });
    send(port, "PAIRWISE_PUSH_TARGET_REQUEST", { requestId, userId });
  });
}
async function drainPairwiseOutboxForContact(contact, preferredPort = null) {
  const key = String(contact?.contact_surrogate || "");
  broadcast("WORKER_DEBUG", { message: "[Pairwise Outbox drain] requested; contact=" + key +
    "; client=" + !!client + "; user=" + !!userId + "; realtime=" + realtimeStatus +
    "; ports=" + connectedPorts.size + "; awaiting=" + outboxAwaitingSubscribe.has(key) +
    "; blocked=" + outboxDefinitiveBlocked.has(key) + "; active=" + outboxDrainPromises.has(key) + "." });
  if (!client || !userId || realtimeStatus !== "SUBSCRIBED" || connectedPorts.size === 0 ||
      !contact || typeof contact.contact_surrogate !== "string" ||
      deletingPairwiseSurrogates.has(key)) return [];
  const awaitingGeneration = outboxAwaitingSubscribe.get(key);
  if (awaitingGeneration !== undefined) {
    if (subscribedGeneration <= awaitingGeneration) return [];
    outboxAwaitingSubscribe.delete(key);
  }
  if (outboxDefinitiveBlocked.has(key)) return [];
  if (outboxDrainPromises.has(key)) {
    outboxDrainRequested.add(key);
    return outboxDrainPromises.get(key);
  }
  const generationAtStart = subscribedGeneration;
  const task = (async () => {
    const currentContact = (await getLocalPairwiseContacts()).find(item => item.contact_surrogate === key) ||
      { contact_surrogate: key };
    const sent = await retryPairwiseOutboxMessagesV2(
      client, currentContact, () => requestPairwisePushTarget(preferredPort),
      accessToken,
      () => realtimeStatus === "SUBSCRIBED" && !deletingPairwiseSurrogates.has(key),
      async contactSurrogate => {
        try {
          const { data, error } = await client.rpc("delete_pairwise_contact_v1", {
            p_contact_surrogate: contactSurrogate
          });
          if (error) throw error;
          if (data !== true) {
            const failure = new Error("pairwise_contact_delete_not_confirmed");
            failure.pairwiseDeletionDefinitive = true;
            throw failure;
          }
        } catch (error) {
          error.pairwiseSubmitAmbiguous = isAmbiguousPairwiseDeletionError(error);
          throw error;
        }
      },
      () => deletingPairwiseSurrogates.has(key) || deletedPairwiseSurrogates.has(key)
    );
    broadcast("WORKER_DEBUG", { message: "[Pairwise Outbox drain] completed; contact=" + key +
      "; results=" + JSON.stringify(sent.map(item => ({ status: item.status, reason: item.reason || null }))) + "." });
    if (sent.some(item => item.status === "ambiguous" || item.status === "preparing")) outboxAwaitingSubscribe.set(key, subscribedGeneration);
    if (sent.some(item => item.status === "blocked")) outboxDefinitiveBlocked.add(key);
    for (const item of sent) {
      if (item.status === "deleted") {
        deletedPairwiseSurrogates.add(key);
        broadcast("PAIRWISE_CONTACT_DELETE_SYNCED", { contactSurrogate: key });
      }
    }
    const results = sent.map(item => ({ contact_surrogate: key, ...item }));
    if (results.length) {
      broadcast("PAIRWISE_OUTBOX_STATUS", { results });
      const notificationPort = preferredPort && connectedPorts.has(preferredPort)
        ? preferredPort : connectedPorts.values().next().value;
      for (const item of sent) {
        if (item.status !== "sent") continue;
        const acknowledgement = item.acknowledgement || {};
        if (acknowledgement.type === "call_offer" || acknowledgement.type === "call_cancel" || acknowledgement.type === "text") {
          send(notificationPort, "PAIRWISE_OUTBOX_SENT", {
            contactSurrogate: key,
            messageType: acknowledgement.type,
            callId: acknowledgement.call_id,
            pushCallId: acknowledgement.push_call_id,
            messageId: acknowledgement.message_id,
            createdAt: acknowledgement.created_at
          });
        }
      }
    }
    return results;
  })();
  outboxDrainPromises.set(key, task);
  try { return await task; }
  finally {
    if (outboxDrainPromises.get(key) === task) outboxDrainPromises.delete(key);
    const wasRequested = outboxDrainRequested.delete(key);
    const subscriptionReturnedDuringRequest = outboxAwaitingSubscribe.has(key) &&
      subscribedGeneration > generationAtStart && realtimeStatus === "SUBSCRIBED";
    if (subscriptionReturnedDuringRequest) outboxAwaitingSubscribe.delete(key);
    if ((wasRequested || subscriptionReturnedDuringRequest) &&
        realtimeStatus === "SUBSCRIBED" &&
        !deletingPairwiseSurrogates.has(key) &&
        !outboxAwaitingSubscribe.has(key) && !outboxDefinitiveBlocked.has(key)) {
      void drainPairwiseOutboxForContact(contact, preferredPort).catch(error => broadcast("WORKER_ERROR", {
        message: "Pairwise Outbox follow-up drain: " + String(error?.message || error).slice(0, 300)
      }));
    }
  }
}
function isAmbiguousPairwiseDeletionError(error) {
  if (error?.pairwiseDeletionDefinitive === true) return false;
  const status = Number(error?.status ?? error?.statusCode ?? error?.context?.status);
  if (status === 401 || status === 408 || status === 429 || status >= 500) return true;
  if (status >= 400 && status < 500) return false;
  const code = String(error?.code || "").toUpperCase();
  if (code === "40P01" || code === "40001") return true;
  if (/^[0-9A-Z]{5}$/.test(code)) return false;
  const name = String(error?.name || "");
  const message = String(error?.message || "");
  if (/FetchError|NetworkError|TimeoutError|AbortError/i.test(name) ||
      /network|fetch failed|timeout|connection reset|socket/i.test(message)) return true;
  return true;
}

async function retryPairwiseOutboxes() {
  if (!client || !userId || realtimeStatus !== "SUBSCRIBED" || connectedPorts.size === 0) return [];
  const contacts = await getLocalPairwiseContacts();
  const eligible = contacts.filter(contact => contact &&
    typeof contact.contact_surrogate === "string" &&
    typeof contact.shared_secret === "string" &&
    typeof contact.local_is_canonical_a === "boolean");
  const keys = new Set();
  const drains = [];
  for (const contact of eligible) {
    keys.add(contact.contact_surrogate);
    drains.push(drainPairwiseOutboxForContact(contact));
  }
  // Deleted contacts have no local contact record. Their typed operation is
  // nevertheless the final item in the same per-contact Outbox dispatcher.
  for (const operation of await listPairwiseContactDeletionOperations()) {
    const key = operation.contact_surrogate;
    if (keys.has(key)) continue;
    keys.add(key);
    drains.push(drainPairwiseOutboxForContact({ contact_surrogate: key }));
  }
  const batches = await Promise.all(drains);
  return batches.flat();
}
async function recoverPairwiseInbox(source = "recovery") {
  if (!client || !userId || !accessToken) return { status: "not_ready", processed: 0 };
  const result = await pairwiseInboxProcessor.drain();
  stats.recovery++;
  broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox] one recovery pass; source=" + source +
    "; status=" + result.status + "; processed=" + String(result.processed || 0) +
    "; cursor=" + String(result.cursor ?? "none") + "." });
  if (result.status === "ok" && result.processed) {
    broadcast("PAIRWISE_RECOVERY_DONE", { source, processed: result.processed, cursor: result.cursor });
  }
  return result;
}
function handlePairwiseRealtimeInsert(event) {
  stats.realtime++;
  const row = event?.payload?.record;
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    broadcast("WORKER_DEBUG", { message: "[Pairwise Realtime] INSERT ignored: complete record payload is missing." });
    return;
  }
  void enqueue(async () => {
    const result = await pairwiseInboxProcessor.processRealtimeRows([row]);
    stats.processed += result.processed || 0;
  }).catch(error => {
    broadcast("WORKER_ERROR", { message: "Pairwise Realtime row processing: " + String(error?.message || error).slice(0, 300) });
  });
}
function describeRealtimeError(error) {
  if (!error || typeof error !== "object") return error == null ? null : { message: String(error).slice(0, 300) };
  const result = {};
  for (const key of ["name", "message", "code", "reason", "status", "details", "hint"]) {
    if (error[key] !== undefined && error[key] !== null) result[key] = String(error[key]).slice(0, 500);
  }
  if (error.cause !== undefined && error.cause !== null) {
    const cause = error.cause;
    result.cause = cause && typeof cause === "object"
      ? { name: String(cause.name || ""), message: String(cause.message || cause).slice(0, 500), code: String(cause.code || "") }
      : String(cause).slice(0, 500);
  }
  if (!Object.keys(result).length) result.message = String(error).slice(0, 500);
  return result;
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
  broadcast("WORKER_DEBUG", { message: "[SharedWorker] Auth identity accepted; user=" + normalizedId.slice(0, 8) + "; worker=" + INSTANCE_ID.slice(0, 8) + "." });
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
  send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT auth accepted." });
  if (!ports.has(port)) throw new Error("SharedWorker port закрыт во время CONNECT.");
  // A pending local deletion is also the temporary durable block against
  // processing or relinking that sender before its server RPC completes.
  for (const operation of await listPairwiseContactDeletionOperations()) {
    deletedPairwiseSurrogates.add(operation.contact_surrogate);
  }
  if (!channel) {
    channel = client.channel("inbox:" + userId, { config: { private: true } })
      .on("broadcast", { event: "INSERT" }, handlePairwiseRealtimeInsert)
      .subscribe((status, error) => {
        realtimeStatus = status;
        const errorDetails = describeRealtimeError(error);
        broadcast("REALTIME_STATUS", { status, error: errorDetails, snapshot: snapshot() });
        if (errorDetails) {
          broadcast("WORKER_ERROR", { message: "Pairwise Realtime " + status + ": " + JSON.stringify(errorDetails).slice(0, 900) });
        }
        if (status === "SUBSCRIBED") {
          subscribedGeneration++;
          void enqueue(() => recoverPairwiseInbox("SUBSCRIBED")).catch(error => broadcast("WORKER_ERROR", {
            message: "Pairwise Inbox recovery after SUBSCRIBED: " + String(error?.message || error).slice(0, 300)
          }));
          void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
            message: "Pairwise outbox retry after SUBSCRIBED: " + String(error?.message || error).slice(0, 300)
          }));
        }
      });
  }
  send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT reading local Inbox cursor." });
  const cursor = await getPairwiseInboxCursor();
  send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT local Inbox cursor loaded." });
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
  send(port, "CONNECTED", { cursor, snapshot: snapshot() });
  if (realtimeStatus === "SUBSCRIBED") {
    void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
      message: "Pairwise Outbox retry after page CONNECT: " + String(error?.message || error).slice(0, 300)
    }));
  }
}
function detachPort(port, reason = "MessagePort отключён.") {
  ports.delete(port);
  connectedPorts.delete(port);
  pendingSessionUpdates.delete(port);
  for (const [requestId, pending] of pendingPushTargetRequests) {
    if (pending.port === port) {
      pendingPushTargetRequests.delete(requestId);
      pending.resolve(null);
    }
  }
  broadcast("WORKER_DEBUG", {
    message: "[SharedWorker] вкладка отключена (" + reason + "); активных вкладок=" + ports.size + "."
  });
}

const PAIRWISE_CLIENT_REQUESTS = new Set([
  "CONNECT",
  "SESSION_UPDATE",
  "DISCONNECT",
  "AUTH_UNAVAILABLE",
  "STATUS",
  "GET_PAIRWISE_CALL_STATE",
  "FINALIZE_PAIRWISE_CALL_STATE",
  "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE",
  "PAIRWISE_PUSH_TARGET_RESULT",
  "BEGIN_DELETE_PAIRWISE_CONTACT",
  "ABORT_DELETE_PAIRWISE_CONTACT",
  "DELETE_PAIRWISE_CONTACT"
]);

function handlePortMessage(port, message) {
  const data = message || {};
  if (!PAIRWISE_CLIENT_REQUESTS.has(data.type)) {
    send(port, "WORKER_ERROR", {
      message: "Unsupported Inbox request; pairwise v2 is the only active transport."
    });
    return;
  }
  if (data.type === "CONNECT") {
    send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT request received." });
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
  } else if (data.type === "BEGIN_DELETE_PAIRWISE_CONTACT" ||
      data.type === "ABORT_DELETE_PAIRWISE_CONTACT") {
    const contactSurrogate = String(data.contactSurrogate || "");
    const localUserId = String(data.localUserId || "").toLowerCase();
    const phase = data.type === "BEGIN_DELETE_PAIRWISE_CONTACT" ? "begin" : "abort";
    if (!/^[0-9a-f]{16}$/.test(contactSurrogate)) {
      send(port, "PAIRWISE_CONTACT_DELETE_PHASE_RESULT", {
        requestId: data.requestId, phase, ok: false,
        error: { name: "TypeError", message: "Invalid pairwise contact surrogate." }
      });
      return;
    }
    if (userId && localUserId && userId !== localUserId) {
      send(port, "PAIRWISE_CONTACT_DELETE_PHASE_RESULT", {
        requestId: data.requestId, phase, ok: false,
        error: { name: "Error", message: "SharedWorker user identity mismatch." }
      });
      return;
    }
    if (phase === "begin") deletingPairwiseSurrogates.add(contactSurrogate);
    else deletingPairwiseSurrogates.delete(contactSurrogate);
    Promise.resolve().then(async () => {
      if (phase === "begin") {
        // The block is synchronous. Wait for any Inbox work already queued
        // before allowing the local contact and its pending rows to be erased.
        await enqueue(async () => {});
        const activeOutboxDrain = outboxDrainPromises.get(contactSurrogate);
        if (activeOutboxDrain) await activeOutboxDrain;
      } else {
        await enqueue(async () => {
          const result = await pairwiseInboxProcessor.processPendingContacts();
        });
      }
      return { contactSurrogate, phase };
    }).then(result => {
      send(port, "PAIRWISE_CONTACT_DELETE_PHASE_RESULT", { requestId: data.requestId, phase, ok: true, result });
    }).catch(error => {
      send(port, "PAIRWISE_CONTACT_DELETE_PHASE_RESULT", {
        requestId: data.requestId, phase, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "DELETE_PAIRWISE_CONTACT") {
    const contactSurrogate = String(data.contactSurrogate || "");
    const localUserId = String(data.localUserId || "").toLowerCase();
    const sharedSecret = data.sharedSecret == null ? null : String(data.sharedSecret);
    const ownInvitationUrlToClear = data.ownInvitationUrlToClear == null ? null : String(data.ownInvitationUrlToClear);
    if (!/^[0-9a-f]{16}$/.test(contactSurrogate)) {
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: "TypeError", message: "Invalid pairwise contact surrogate." }
      });
      return;
    }
    if (userId && localUserId && userId !== localUserId) {
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: "Error", message: "SharedWorker user identity mismatch." }
      });
      return;
    }
    deletingPairwiseSurrogates.add(contactSurrogate);
    Promise.resolve().then(() => enqueue(async () => {
      await deletePairwiseContact(contactSurrogate, sharedSecret, ownInvitationUrlToClear);
      deletedPairwiseSurrogates.add(contactSurrogate);
      deletingPairwiseSurrogates.delete(contactSurrogate);
      outboxDefinitiveBlocked.delete(contactSurrogate);
      const remainingOutbox = await listPairwiseOutboxMessages(contactSurrogate);
      // Discard an old preparation retry gate when deletion removed that
      // message. Preserve it only for the immutable ambiguous sending head.
      if (!remainingOutbox.some(item => item.operation !== "delete_contact" && item.status === "sending")) {
        outboxAwaitingSubscribe.delete(contactSurrogate);
      }
    })).then(() => {
      broadcast("PAIRWISE_CONTACT_DELETED", { contactSurrogate });
      if (realtimeStatus === "SUBSCRIBED") {
        void drainPairwiseOutboxForContact({ contact_surrogate: contactSurrogate }).catch(error => broadcast("WORKER_ERROR", {
          message: "Pairwise Outbox after local contact deletion: " + String(error?.message || error).slice(0, 300)
        }));
      }
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", {
        requestId: data.requestId, ok: true,
        result: { contactSurrogate, serverDeletionQueued: true }
      });
    }).catch(error => {
      deletingPairwiseSurrogates.delete(contactSurrogate);
      void enqueue(() => pairwiseInboxProcessor.processPendingContacts()).catch(resumeError => broadcast("WORKER_ERROR", {
        message: "Pairwise Inbox resume after failed local deletion: " + String(resumeError?.message || resumeError).slice(0, 300)
      }));
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "PAIRWISE_PUSH_TARGET_RESULT") {
    const pending = pendingPushTargetRequests.get(String(data.requestId || ""));
    if (pending && pending.port === port) {
      pendingPushTargetRequests.delete(String(data.requestId));
      broadcast("WORKER_DEBUG", { message: "[Pairwise push bootstrap] target response received; request=" +
        String(data.requestId) + "; targetPresent=" + (typeof data.signedEncryptedPushTarget === "string") + "." });
      pending.resolve(typeof data.signedEncryptedPushTarget === "string" ? data.signedEncryptedPushTarget : null);
    }
  } else if (data.type === "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE") {
    const contactSurrogate = String(data.contactSurrogate || "");
    Promise.resolve().then(async () => {
      if (!client || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for pairwise outbound publishing.");
      }
      if (typeof data.messageType !== "string" || !data.body || typeof data.body !== "object" || Array.isArray(data.body)) {
        throw new TypeError("A pairwise message type and body are required.");
      }
      if (deletingPairwiseSurrogates.has(contactSurrogate) || deletedPairwiseSurrogates.has(contactSurrogate)) {
        throw new Error("pairwise_contact_deletion_pending");
      }
      const contact = (await getLocalPairwiseContacts()).find(item => item.contact_surrogate === contactSurrogate);
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] start; type=" + data.messageType + "; contact=" + contactSurrogate + "; identity=" + userId.slice(0, 8) + "." });
      if (!contact) throw new Error("Pairwise contact is not saved on this device.");
      let body = data.body;
      if (data.messageType === "text") {
        const text = typeof data.body.text === "string" ? data.body.text.trim() : "";
        if (!text || text.length > 2000) throw new TypeError("Pairwise text must contain between 1 and 2000 characters.");
        body = { ...data.body, text, message_id: data.body.message_id || crypto.randomUUID() };
      }
      const result = await queueAndSubmitPairwiseMessageV2(
        client, contact, data.messageType, body, data.dedupeKey || null
      );
      if (realtimeStatus === "SUBSCRIBED") {
        void drainPairwiseOutboxForContact(contact, port).catch(error => broadcast("WORKER_ERROR", {
          message: "Pairwise Outbox drain after enqueue: " + String(error?.message || error).slice(0, 300)
        }));
      }
      return { ...result, contact_surrogate: contactSurrogate };
    }).then(result => {
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] durably queued; type=" + data.messageType + "; outbox_id=" + String(result?.outbox_id) + "; realtime=" + realtimeStatus + "." });
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
      broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind: "message" });
    }).catch(error => {
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] failed; type=" + String(data.messageType || "unknown") + "; error=" + String(error?.message || error).slice(0, 220) + "." });
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "GET_PAIRWISE_CALL_STATE") {
    const contactSurrogate = String(data.contactSurrogate || "");
    Promise.resolve().then(async () => {
      if (!connectedPorts.has(port) || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for pairwise call-state lookup.");
      }
      if (!/^[0-9a-f]{16}$/.test(contactSurrogate)) {
        throw new TypeError("Invalid pairwise contact surrogate for call-state lookup.");
      }
      return { contactSurrogate, state: await getPairwiseCallState(contactSurrogate) };
    }).then(result => {
      send(port, "PAIRWISE_CALL_STATE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "PAIRWISE_CALL_STATE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "FINALIZE_PAIRWISE_CALL_STATE") {
    const contactSurrogate = String(data.contactSurrogate || "");
    const callId = String(data.callId || "");
    const status = String(data.status || "");
    Promise.resolve().then(() => enqueue(async () => {
      if (!connectedPorts.has(port) || !userId || userId !== String(data.localUserId || "").toLowerCase()) {
        throw new Error("SharedWorker Supabase session is not ready for pairwise call-state finalization.");
      }
      if (!/^[0-9a-f]{16}$/.test(contactSurrogate) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId) ||
          !["ended", "expired"].includes(status)) {
        throw new TypeError("Invalid pairwise call-state finalization request.");
      }
      const current = await getPairwiseCallState(contactSurrogate);
      if (!current || current.call_id !== callId || ["ended", "expired"].includes(current.status)) {
        return { contactSurrogate, callId, state: current, changed: false };
      }
      const now = Date.now();
      const next = Object.freeze({
        ...current, status, updated_at: now,
        ...(status === "expired" ? { expired_at: now } : { ended_at: now, end_reason: String(data.reason || "local_end").slice(0, 120) })
      });
      await setPairwiseCallState(contactSurrogate, next);
      broadcast("WORKER_DEBUG", { message: "[Pairwise call state] finalized; call_id=" + callId + "; status=" + status + "." });
      return { contactSurrogate, callId, state: next, changed: true };
    })).then(result => {
      send(port, "PAIRWISE_CALL_STATE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "PAIRWISE_CALL_STATE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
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
