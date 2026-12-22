import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import {
  listPairwiseContacts, getPairwiseInboxCursor, setPairwiseInboxCursor,
  advancePairwiseIncomingSequence,
  getPairwiseTransportSequenceState, persistPairwiseInboxPending,
  acceptPairwiseInboxTransportRow, listPairwiseInboxPending, deletePairwiseInboxPending,
  addPairwiseConversationEvent, updatePairwiseConversationDeliveryStatus,
  savePairwiseInboxQuarantine, getPairwiseCallState, setPairwiseCallState, savePairwisePushPermission,
  listIssuedPairwiseInvitations, savePairwiseContact, deletePairwiseContact,
  getPairwiseContact, updatePairwiseContactRotation
} from "./local-store.js?v=66";
import { decryptPairwiseInboxRowV2, fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2, retryPairwiseOutboxMessagesV2 } from "./pairwise-inbox-client-v2.mjs?v=25";
import { createPairwiseSharedWorkerInboxProcessor } from "./pairwise-sharedworker-inbox-v2.mjs?v=19";
import { decryptPairwiseEnvelopeV2 } from "./pairwise-envelope-v2.mjs?v=3";
import { reducePairwiseCallSignal } from "./pairwise-call-domain-v2.mjs?v=2";
import { createInboxRecoveryRetryScheduler } from "./supabase-inbox-recovery-retry.mjs";
import {
  validatePairwiseRotationRequest, validatePairwiseRotationResponse,
  createPairwiseRotationResponse, openPairwiseRotationResponse
} from "./pairwise-key-rotation-v2.mjs?v=1";
import { fingerprintKeyMaterial } from "./key-diagnostics.mjs?v=3";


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
const connectedPorts = new Set();
let client = null;
let channel = null;
let userId = null;
let accessToken = null;
let realtimeStatus = "WAITING";
let connectTail = Promise.resolve();
let recoveryRequested = false;
let recoveryRunning = false;
let senderHeadsDiagnosticsRun = false;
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
const recoveryRetryScheduler = createInboxRecoveryRetryScheduler({
  enqueue,
  // Keep the serialized queue dedicated to durable Inbox recovery. Optional
  // outbox retries and diagnostics must never hold up a later Inbox INSERT.
  recover: async () => {
    await recoverPairwiseInbox("retry");
    void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
      message: "Pairwise outbox retry: " + String(error?.message || error).slice(0, 300)
    }));
    void runPairwiseSenderHeadDiagnostics().catch(error => broadcast("WORKER_ERROR", {
      message: "Pairwise sender-head diagnostic: " + String(error?.message || error).slice(0, 300)
    }));
  },
  onError: error => broadcast("WORKER_ERROR", {
    message: "Повтор pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300)
  }),
  delayMs: 5000
});
function scheduleRecoveryRetry() {
  recoveryRetryScheduler.schedule();
}
async function resolveUnlinkedPairwiseContact(row) {
  if (!row || typeof row.sender_surrogate !== "string" ||
      !/^[0-9a-f]{16}$/.test(row.sender_surrogate) ||
      row.payload?.v !== 2 || typeof row.payload?.data !== "string") return null;
  if (deletedPairwiseSurrogates.has(row.sender_surrogate) || deletingPairwiseSurrogates.has(row.sender_surrogate)) return null;
  const issued = await listIssuedPairwiseInvitations();
  const invitationIds = [...new Set(issued.map(item => item?.invitation_id)
    .filter(value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)))];
  broadcast("WORKER_DEBUG", { message: "[Pairwise link] неизвестный sender=" + row.sender_surrogate.slice(0, 8) +
    "; issued invitations=" + invitationIds.length + "; inbox_seq=" + String(row.inbox_seq) + "." });
  if (!invitationIds.length) return null;
  const issuedSet = new Set(invitationIds);
  const matches = [];
  for (const secret of invitationIds) {
    for (const localIsCanonicalA of [false, true]) {
      try {
        const message = await decryptPairwiseEnvelopeV2({
          sharedSecret: secret,
          localIsCanonicalA,
          envelope: { v: row.payload.v, data: row.payload.data }
        });
        const keys = Object.keys(message.body || {}).sort();
        if (message.type === "PAIRWISE_CONTACT_LINKED" &&
            keys.length === 1 && keys[0] === "invitation_id" &&
            issuedSet.has(message.body.invitation_id)) {
          matches.push({ secret, localIsCanonicalA });
        }
      } catch {}
    }
  }
  if (!matches.length) {
    broadcast("WORKER_DEBUG", { message: "[Pairwise link] не удалось расшифровать контактное связывание; проверено вариантов=" +
      (invitationIds.length * 2) + "; inbox_seq=" + String(row.inbox_seq) + "." });
    return null;
  }
  if (matches.length !== 1) throw new Error("ambiguous_pairwise_contact_linked_secret");
  if (deletedPairwiseSurrogates.has(row.sender_surrogate)) return null;
  const match = matches[0];
  const saved = await savePairwiseContact({
    contact_surrogate: row.sender_surrogate,
    shared_secret: match.secret,
    local_is_canonical_a: match.localIsCanonicalA
  });
  if (deletedPairwiseSurrogates.has(row.sender_surrogate) || deletingPairwiseSurrogates.has(row.sender_surrogate)) {
    await deletePairwiseContact(row.sender_surrogate);
    return null;
  }
  broadcast("WORKER_DEBUG", { message: "[Pairwise link] контакт создан автоматически; surrogate=" +
    saved.contact_surrogate.slice(0, 8) + "; role=" + String(saved.local_is_canonical_a) + "." });
  return saved;
}
async function logPairwiseRotation(contactSurrogate, event, currentSecret, previousSecret = null, pendingSecret = null) {
  const fingerprint = async secret => secret ? fingerprintKeyMaterial(secret, "shared-secret") : "none";
  const [current, previous, pending] = await Promise.all([
    fingerprint(currentSecret), fingerprint(previousSecret), fingerprint(pendingSecret)
  ]);
  broadcast("WORKER_DEBUG", { message:
    "[Pairwise key rotation] " + event +
    "; contact=" + contactSurrogate +
    "; current_key_sha256=" + current +
    "; previous_key_sha256=" + previous +
    "; pending_key_sha256=" + pending + "."
  });
}

async function handlePairwiseRotationRequest({ contact, message }) {
  let request;
  try {
    request = validatePairwiseRotationRequest(message.body);
  } catch {
    return false;
  }
  let stored = await getPairwiseContact(contact.contact_surrogate);
  if (!stored) return false;
  if (message.__pairwise_key_slot === "pending") {
    await promotePairwiseDecryptionKey({ contact, keySlot: "pending" });
    stored = await getPairwiseContact(contact.contact_surrogate);
    if (!stored) return false;
  }

  if (stored.rotation_request_id && stored.rotation_request_private_key) {
    if (contact.local_is_canonical_a) {
      broadcast("WORKER_DEBUG", { message:
        "[Pairwise key rotation] simultaneous request ignored; canonical A remains initiator; contact=" +
        contact.contact_surrogate + "." });
      return true;
    }
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      rotation_request_id: null,
      rotation_request_public_key: null,
      rotation_request_private_key: null,
      rotation_request_sent_at: null
    });
    stored = await getPairwiseContact(contact.contact_surrogate);
  }

  let responseBody;
  if (stored.pending_secret) {
    if (stored.pending_rotation_request_id !== request.request_id ||
        stored.rotation_response_id !== request.request_id ||
        typeof stored.rotation_response_ciphertext !== "string") {
      return false;
    }
    responseBody = {
      request_id: request.request_id,
      encrypted_key: stored.rotation_response_ciphertext
    };
  } else {
    const generated = await createPairwiseRotationResponse(request);
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      pending_secret: generated.sharedSecret,
      pending_rotation_request_id: request.request_id,
      rotation_response_id: request.request_id,
      rotation_response_ciphertext: generated.response.encrypted_key
    });
    responseBody = generated.response;
    await logPairwiseRotation(contact.contact_surrogate, "ROTATION REQUEST RECEIVED",
      stored.shared_secret, stored.previous_secret, generated.sharedSecret);
  }

  await queueAndSubmitPairwiseMessageV2(
    client, stored, "rotation_response", responseBody,
    "rotation-response:" + request.request_id
  );
  return true;
}

async function handlePairwiseRotationResponse({ contact, message }) {
  let response;
  try {
    response = validatePairwiseRotationResponse(message.body);
  } catch {
    return false;
  }
  const stored = await getPairwiseContact(contact.contact_surrogate);
  if (!stored) return false;
  if (stored.rotation_request_id !== response.request_id || !stored.rotation_request_private_key) {
    broadcast("WORKER_DEBUG", { message:
      "[Pairwise key rotation] stale response ignored; contact=" + contact.contact_surrogate +
      "; request_id=" + response.request_id + "." });
    return true;
  }
  const nextSecret = await openPairwiseRotationResponse(
    stored.rotation_request_private_key, response, stored.rotation_request_id
  );
  const now = new Date().toISOString();
  await updatePairwiseContactRotation(contact.contact_surrogate, {
    previous_secret: stored.shared_secret,
    previous_secret_created_at: stored.shared_secret_created_at || stored.created_at || now,
    shared_secret: nextSecret,
    shared_secret_created_at: now,
    rotation_request_id: null,
    rotation_request_public_key: null,
    rotation_request_private_key: null,
    rotation_request_sent_at: null
  });
  await logPairwiseRotation(contact.contact_surrogate, "ROTATION RESPONSE APPLIED",
    nextSecret, stored.shared_secret, stored.pending_secret);
  return true;
}

async function promotePairwiseDecryptionKey({ contact, keySlot }) {
  if (keySlot === "current") return;
  const stored = await getPairwiseContact(contact.contact_surrogate);
  if (!stored) return;
  const now = new Date().toISOString();
  if (keySlot === "pending") {
    if (typeof stored.pending_secret !== "string") return;
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      previous_secret: stored.shared_secret,
      previous_secret_created_at: stored.shared_secret_created_at || stored.created_at || now,
      shared_secret: stored.pending_secret,
      shared_secret_created_at: now,
      pending_secret: null,
      pending_rotation_request_id: null,
      rotation_response_id: null,
      rotation_response_ciphertext: null
    });
    const updated = await getPairwiseContact(contact.contact_surrogate);
    await logPairwiseRotation(contact.contact_surrogate, "ROTATION PROMOTED",
      updated.shared_secret, updated.previous_secret, null);
    return;
  }
  if (keySlot === "previous" && typeof stored.previous_secret === "string") {
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      shared_secret: stored.previous_secret,
      shared_secret_created_at: stored.previous_secret_created_at || stored.created_at || now,
      previous_secret: stored.shared_secret,
      previous_secret_created_at: stored.shared_secret_created_at || now
    });
    const updated = await getPairwiseContact(contact.contact_surrogate);
    await logPairwiseRotation(contact.contact_surrogate, "FALLBACK KEY BECAME PRIMARY",
      updated.shared_secret, updated.previous_secret, updated.pending_secret);
  }
}

const pairwiseInboxProcessor = createPairwiseSharedWorkerInboxProcessor({
  fetchInbox: (contacts, cursor, limit) => fetchPairwiseInboxV2(client, contacts, cursor, limit),
  decryptMessage: decryptPairwiseInboxRowV2,
  listContacts: async () => (await listPairwiseContacts()).filter(contact => !deletedPairwiseSurrogates.has(contact.contact_surrogate)),
  readCursor: getPairwiseInboxCursor,
  writeCursor: setPairwiseInboxCursor,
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
  sendDeliveryReceipt: (contact, messageId) => deletedPairwiseSurrogates.has(contact.contact_surrogate)
    ? Promise.resolve() : queueAndSubmitPairwiseMessageV2(
      client, contact, "delivered", { message_id: messageId }, "delivery-receipt:" + messageId
    ),
  updateDelivery: (contactSurrogate, messageId, status, createdAt) => deletedPairwiseSurrogates.has(contactSurrogate)
    ? Promise.resolve() : updatePairwiseConversationDeliveryStatus(contactSurrogate, messageId, status, createdAt),
  handlePushPermission: async ({ contact, row }) => {
    const permissionCiphertext = row.push_permission_ciphertext;
    if (typeof permissionCiphertext !== "string" || !permissionCiphertext) return;
    await savePairwisePushPermission(contact.contact_surrogate, permissionCiphertext);
    broadcast("PAIRWISE_PUSH_PERMISSION_UPDATED", { contactSurrogate: contact.contact_surrogate });
  },
  handleCallMessage: async ({ contact, row, message }) => {
    const createdAt = Date.parse(row.created_at);
    const now = Number.isFinite(createdAt) ? createdAt : Date.now();
    const transition = reducePairwiseCallSignal({
      state: await getPairwiseCallState(contact.contact_surrogate),
      type: message.type,
      body: message.body,
      direction: "incoming",
      localIsCanonicalA: contact.local_is_canonical_a,
      now
    });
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
  quarantine: (row, reason) => deletedPairwiseSurrogates.has(row.sender_surrogate)
    ? Promise.resolve() : savePairwiseInboxQuarantine({
    contactSurrogate: row.sender_surrogate, inboxSeq: row.inbox_seq,
    payload: { sender_seq: row.sender_seq, conversation_context: row.conversation_context, payload: row.payload, created_at: row.created_at },
    reason
  }),
  onConversationUpdated: (contactSurrogate, kind) => broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind }),
  resolveUnknownContact: resolveUnlinkedPairwiseContact,
  handleContactLinked: async ({ message }) => {
    const issued = await listIssuedPairwiseInvitations();
    return issued.some(item => item?.invitation_id === message?.body?.invitation_id);
  },
  handleRotationRequest: handlePairwiseRotationRequest,
  handleRotationResponse: handlePairwiseRotationResponse,
  onAuthenticatedMessage: promotePairwiseDecryptionKey,
  onContactLinked: contactSurrogate => broadcast("PAIRWISE_CONTACT_LINKED", { contactSurrogate })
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
async function runPairwiseSenderHeadDiagnostics() {
  if (senderHeadsDiagnosticsRun || !client || !userId) return;
  const { data, error } = await client.rpc("get_pairwise_sender_heads_v1");
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Invalid pairwise sender-head diagnostic response.");
  senderHeadsDiagnosticsRun = true;
  const contacts = await listPairwiseContacts();
  const serverHeads = new Map();
  for (const head of data) {
    if (typeof head?.sender_surrogate !== "string" || !/^[0-9a-f]{16}$/.test(head.sender_surrogate)) {
      throw new Error("Invalid pairwise sender-head contact.");
    }
    const server = String(head.last_sender_seq);
    if (!/^(0|[1-9][0-9]*)$/.test(server)) throw new Error("Invalid pairwise sender-head value.");
    serverHeads.set(head.sender_surrogate, server);
  }
  for (const contact of contacts) {
    const local = (await getPairwiseTransportSequenceState(contact.contact_surrogate)).incoming_sender_seq;
    const server = serverHeads.get(contact.contact_surrogate) ?? null;
    // A missing server head is intentionally silent: it is indistinguishable from
    // a pair that is no longer routable and must not reveal contact deletion.
    if (server === null) continue;
    if (local !== server) {
      broadcast("WORKER_DEBUG", { message: "[Pairwise sequence diagnostic] local/server sender cursor mismatch; contact=" +
        contact.contact_surrogate + " local=" + (local ?? "none") + " server=" + (server ?? "none") + ". No cursor was changed." });
    }
  }
}
async function recoverPairwiseInbox(source = "recovery") {
  if (!client || !userId || !accessToken) return { status: "not_ready", processed: 0 };
  const result = await pairwiseInboxProcessor.drain();
  broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox] recovery source=" + source +
    "; status=" + result.status + "; processed=" + String(result.processed || 0) +
    "; cursor=" + String(result.cursor ?? "none") + "." });
  if (result.status === "pending_gap") scheduleRecoveryRetry();
  if (result.status === "ok" && result.processed) {
    broadcast("PAIRWISE_RECOVERY_DONE", { source, processed: result.processed, cursor: result.cursor });
  }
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
  if (!channel) {
    channel = client.channel("inbox:" + userId, { config: { private: true } })
      .on("broadcast", { event: "INSERT" }, event => {
        // The authenticated recipient channel is the routing boundary.
        // Do not gate durable recovery on an SDK-specific nested payload shape.
        stats.realtime++;
        const payload = event?.payload;
        broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox] Realtime INSERT received; eventKeys=" +
          Object.keys(event || {}).sort().join(",") + "; payloadKeys=" +
          Object.keys(payload || {}).sort().join(",") + "." });
        // The processor itself coalesces concurrent drains. Invoke it directly:
        // a diagnostic/retry queue must never delay a new recipient Inbox event.
        void recoverPairwiseInbox("Realtime").catch(error => {
          broadcast("WORKER_ERROR", { message: "Pairwise Realtime recovery: " + String(error?.message || error).slice(0, 300) });
          scheduleRecoveryRetry();
        });
      })
      .subscribe(status => {
        realtimeStatus = status;
        broadcast("REALTIME_STATUS", { status, snapshot: snapshot() });
        if (status === "SUBSCRIBED") {
          void recoverPairwiseInbox("SUBSCRIBED").catch(error => {
            broadcast("WORKER_ERROR", { message: "Initial pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300) });
            scheduleRecoveryRetry();
          });
          void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
            message: "Initial pairwise outbox retry: " + String(error?.message || error).slice(0, 300)
          }));
          void runPairwiseSenderHeadDiagnostics().catch(error => broadcast("WORKER_ERROR", {
            message: "Initial pairwise sender-head diagnostic: " + String(error?.message || error).slice(0, 300)
          }));
        }
      });
  }
  send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT reading durable Inbox cursor." });
  const cursor = await getPairwiseInboxCursor();
  send(port, "WORKER_DEBUG", { message: "[SharedWorker] CONNECT durable Inbox cursor loaded." });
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
  // A processor may connect after an earlier recovery attempt had no eligible
  // page to acknowledge records. Retry now that one is available.
  scheduleRecoveryRetry();
  send(port, "CONNECTED", { cursor, snapshot: snapshot() });
}
function detachPort(port, reason = "MessagePort отключён.") {
  ports.delete(port);
  connectedPorts.delete(port);
  pendingSessionUpdates.delete(port);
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
  "RECOVER",
  "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE",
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
        // Persist incoming transport rows but pause decryption and receipts.
        await pairwiseInboxProcessor.drain().catch(() => {});
      } else {
        await recoverPairwiseInbox("contact-delete-aborted").catch(() => {});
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
    deletingPairwiseSurrogates.delete(contactSurrogate);
    deletedPairwiseSurrogates.add(contactSurrogate);
    Promise.resolve().then(async () => {
      await pairwiseInboxProcessor.drain().catch(error =>
        broadcast("WORKER_DEBUG", { message: "[Pairwise deletion] Inbox drain ended with: " + String(error?.message || error) }));
      await deletePairwiseContact(contactSurrogate, sharedSecret, ownInvitationUrlToClear);
      broadcast("PAIRWISE_CONTACT_DELETED", { contactSurrogate });
      return { contactSurrogate };
    }).then(result => {
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", { requestId: data.requestId, ok: true, result });
    }).catch(error => {
      send(port, "PAIRWISE_CONTACT_DELETE_RESULT", {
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
        const result = await queueAndSubmitPairwiseMessageV2(client, contact, "text", body, data.dedupeKey || null, data.pushBootstrapSubscriptionId ? { subscriptionId: data.pushBootstrapSubscriptionId, accessToken } : null);
        return { ...result, contact_surrogate: contactSurrogate };
      }
      return queueAndSubmitPairwiseMessageV2(client, contact, data.messageType, data.body, data.dedupeKey || null, data.pushBootstrapSubscriptionId ? { subscriptionId: data.pushBootstrapSubscriptionId, accessToken } : null);
    }).then(result => {
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
      broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind: "message" });
    }).catch(error => {
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", {
        requestId: data.requestId, ok: false,
        error: { name: String(error?.name || "Error"), message: String(error?.message || error).slice(0, 240) }
      });
    });
  } else if (data.type === "RECOVER") {
    void recoverPairwiseInbox("page-request").catch(error =>
      send(port, "WORKER_ERROR", { message: "Pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300) }));
    void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
      message: "Pairwise outbox retry: " + String(error?.message || error).slice(0, 300)
    }));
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
