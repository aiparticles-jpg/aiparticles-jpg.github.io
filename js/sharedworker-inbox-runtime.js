import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import {
  listPairwiseContacts, getPairwiseInboxCursor, setPairwiseInboxCursor,
  getPairwiseRealtimeReplayState, setPairwiseRealtimeReplaySince,
  advancePairwiseIncomingSequence,
  getPairwiseTransportSequenceState, persistPairwiseInboxPending,
  acceptPairwiseInboxTransportRow, listPairwiseInboxPending, deletePairwiseInboxPending,
  addPairwiseConversationEvent, updatePairwiseConversationDeliveryStatus,
  savePairwiseInboxQuarantine, getPairwiseCallState, setPairwiseCallState, savePairwisePushPermission,
  listIssuedPairwiseInvitations, savePairwiseContact, deletePairwiseContact
} from "./local-store.js?v=66";
import { decryptPairwiseInboxRowV2, fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2, retryPairwiseOutboxMessagesV2 } from "./pairwise-inbox-client-v2.mjs?v=26";
import { createPairwiseSharedWorkerInboxProcessor } from "./pairwise-sharedworker-inbox-v2.mjs?v=20";
import { decryptPairwiseEnvelopeV2 } from "./pairwise-envelope-v2.mjs?v=3";
import { reducePairwiseCallSignal } from "./pairwise-call-domain-v2.mjs?v=2";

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
let senderHeadsDiagnosticsRun = false;
const stats = { realtime: 0, recovery: 0, processed: 0, duplicates: 0, blocked: 0 };
const REPLAY_LIMIT = 100;
const REPLAY_RETENTION_MS = 72 * 60 * 60 * 1000;
const REPLAY_OVERLAP_MS = 1000;
const REPLAY_BATCH_IDLE_MS = 1500;
let replaySinceMs = null;
let replayRetentionExpired = false;
let replayBatchActive = false;
let replayBatchTimer = null;
let replayBatchCount = 0;
let replayBatchMaxInboxSeq = null;
let replayBatchMaxCreatedAt = null;
let replayBatchNeedsRecovery = false;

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
const pairwiseInboxProcessor = createPairwiseSharedWorkerInboxProcessor({
  fetchInbox: (contacts, cursor, limit) => fetchPairwiseInboxV2(client, contacts, cursor, limit),
  decryptMessage: decryptPairwiseInboxRowV2,
  listContacts: async () => (await listPairwiseContacts()).filter(contact => !deletedPairwiseSurrogates.has(contact.contact_surrogate)),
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
  onDiagnostic: event => broadcast("WORKER_DEBUG", { message: "[Pairwise trace] " + event.event + " " + JSON.stringify(Object.fromEntries(Object.entries(event).filter(([key]) => key !== "event"))) }),
  resolveUnknownContact: resolveUnlinkedPairwiseContact,
  handleContactLinked: async ({ message, row }) => {
    broadcast("WORKER_DEBUG", { message: "[Pairwise link] invitation validation started; inbox_seq=" + String(row?.inbox_seq) + "." });
    const issued = await listIssuedPairwiseInvitations();
    const valid = issued.some(item => item?.invitation_id === message?.body?.invitation_id);
    broadcast("WORKER_DEBUG", { message: "[Pairwise link] invitation validation completed; valid=" + String(valid) + "." });
    return valid;
  },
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
  stats.recovery++;
  broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox] one recovery pass; source=" + source +
    "; status=" + result.status + "; processed=" + String(result.processed || 0) +
    "; cursor=" + String(result.cursor ?? "none") + "." });
  if (result.status === "ok" && result.processed) {
    broadcast("PAIRWISE_RECOVERY_DONE", { source, processed: result.processed, cursor: result.cursor });
  }
  return result;
}
async function advancePairwiseReplaySince(value) {
  const raw = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(raw)) return replaySinceMs;
  const candidate = Math.max(0, Math.floor(raw) - REPLAY_OVERLAP_MS);
  if (replaySinceMs !== null && candidate <= replaySinceMs) return replaySinceMs;
  replaySinceMs = await setPairwiseRealtimeReplaySince(candidate);
  if (channel) {
    channel.updateJoinPayload({
      config: { private: true, broadcast: { replay: { since: replaySinceMs, limit: REPLAY_LIMIT } } }
    });
  }
  broadcast("WORKER_DEBUG", { message: "[Pairwise Replay] since advanced to " + String(replaySinceMs) + "." });
  return replaySinceMs;
}
async function runPairwiseInboxFallback(source) {
  const result = await recoverPairwiseInbox(source);
  if (result.status === "ok") {
    if (result.maxCreatedAt !== null && result.maxCreatedAt !== undefined) {
      await advancePairwiseReplaySince(Math.max(result.maxCreatedAt, Date.now() - 60_000));
    } else if (replayRetentionExpired) {
      // The Inbox query completed and there were no newer rows. Move the
      // replay boundary forward so an expired retention window is not queried
      // again on every subsequent connection.
      await advancePairwiseReplaySince(Date.now() - 60_000);
    }
    replayRetentionExpired = false;
  }
  return result;
}
function resetReplayBatch() {
  replayBatchActive = false;
  replayBatchCount = 0;
  replayBatchMaxInboxSeq = null;
  replayBatchMaxCreatedAt = null;
  replayBatchNeedsRecovery = false;
}
function updateReplayBatch(row, replayed) {
  if (!replayBatchActive) replayBatchActive = true;
  if (replayed) replayBatchCount++;
  const inboxSeq = String(row?.inbox_seq ?? "");
  if (/^(0|[1-9][0-9]*)$/.test(inboxSeq) &&
      (replayBatchMaxInboxSeq === null || BigInt(inboxSeq) > BigInt(replayBatchMaxInboxSeq))) {
    replayBatchMaxInboxSeq = inboxSeq;
  }
  const createdAt = Date.parse(row?.created_at);
  if (Number.isFinite(createdAt) &&
      (replayBatchMaxCreatedAt === null || createdAt > replayBatchMaxCreatedAt)) {
    replayBatchMaxCreatedAt = createdAt;
  }
}
function scheduleReplayBatchFlush() {
  if (replayBatchTimer !== null) clearTimeout(replayBatchTimer);
  replayBatchTimer = setTimeout(() => {
    replayBatchTimer = null;
    void flushReplayBatch();
  }, REPLAY_BATCH_IDLE_MS);
}
async function flushReplayBatch() {
  if (!replayBatchActive && !replayRetentionExpired) return;
  const batchCount = replayBatchCount;
  const maxInboxSeq = replayBatchMaxInboxSeq;
  const maxCreatedAt = replayBatchMaxCreatedAt;
  const needsFallback = replayRetentionExpired || batchCount >= REPLAY_LIMIT || replayBatchNeedsRecovery;
  const fallbackSource = replayRetentionExpired ? "Replay retention expired" :
    batchCount >= REPLAY_LIMIT ? "Replay limit reached" : "Realtime sender_seq gap";
  resetReplayBatch();
  try {
    await enqueue(async () => {
      if (needsFallback) {
        const result = await runPairwiseInboxFallback(fallbackSource);
        if (result.status === "ok" && maxCreatedAt !== null) {
          await advancePairwiseReplaySince(Math.max(maxCreatedAt, Date.now() - 60_000));
        }
      } else {
        if (maxInboxSeq !== null) {
          const cursor = await pairwiseInboxProcessor.commitInboxCursor(maxInboxSeq);
          broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox cursor] committed from Realtime batch; cursor=" + cursor + "." });
        }
        if (maxCreatedAt !== null) await advancePairwiseReplaySince(Math.max(maxCreatedAt, Date.now() - 60_000));
        else await advancePairwiseReplaySince(Date.now() - 60_000);
      }
    });
  } catch (error) {
    broadcast("WORKER_ERROR", { message: "Pairwise Replay batch: " + String(error?.message || error).slice(0, 300) });
  }
}
function handlePairwiseRealtimeInsert(event) {
  stats.realtime++;
  const row = event?.payload?.record;
  const replayed = event?.meta?.replayed === true;
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    broadcast("WORKER_DEBUG", { message: "[Pairwise Realtime] INSERT ignored: complete record payload is missing." });
    return;
  }
  const deferredCursor = replayed || replayBatchActive || replayRetentionExpired;
  if (deferredCursor) {
    updateReplayBatch(row, replayed);
    scheduleReplayBatchFlush();
  }
  void enqueue(async () => {
    const result = await pairwiseInboxProcessor.processRealtimeRows([row], { advanceCursor: !deferredCursor });
    stats.processed += result.processed || 0;
    if (deferredCursor) {
      replayBatchNeedsRecovery ||= result.needsRecovery === true;
      if (result.needsRecovery) scheduleReplayBatchFlush();
      return;
    }
    if (result.needsRecovery) {
      await runPairwiseInboxFallback("Realtime sender_seq gap");
    } else if (result.status === "ok" && result.maxCreatedAt !== null) {
      await advancePairwiseReplaySince(result.maxCreatedAt);
    }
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
  if (!channel) {
    const replayState = await getPairwiseRealtimeReplayState();
    replaySinceMs = Number(replayState?.since);
    const invalidReplayCursor = !Number.isSafeInteger(replaySinceMs) || replaySinceMs < 0 || replaySinceMs > Date.now();
    if (invalidReplayCursor) replaySinceMs = Math.max(0, Date.now() - 60_000);
    replayRetentionExpired = invalidReplayCursor || Date.now() - replaySinceMs > REPLAY_RETENTION_MS;
    broadcast("WORKER_DEBUG", { message: "[Pairwise Replay] channel setup; source=" +
      String(replayState?.source || "unknown") + "; since=" + replaySinceMs +
      "; retentionExpired=" + replayRetentionExpired + "; limit=" + REPLAY_LIMIT + "." });
    channel = client.channel("inbox:" + userId, {
      config: {
        private: true,
        broadcast: { replay: { since: replaySinceMs, limit: REPLAY_LIMIT } }
      }
    })
      .on("broadcast", { event: "INSERT" }, handlePairwiseRealtimeInsert)
      .subscribe((status, error) => {
        realtimeStatus = status;
        const errorDetails = describeRealtimeError(error);
        broadcast("REALTIME_STATUS", { status, error: errorDetails, snapshot: snapshot() });
        if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
          pairwiseInboxProcessor.resetGapRecoveryAttempts();
          broadcast("WORKER_DEBUG", { message: "[Pairwise Realtime] channel disconnected/failed; pending gap recovery may be attempted once after a later Replay event." });
        }
        if (errorDetails) {
          broadcast("WORKER_ERROR", { message: "Pairwise Realtime " + status + ": " + JSON.stringify(errorDetails).slice(0, 900) });
        }
        if (status === "SUBSCRIBED") {
          // Finalize the Replay burst locally after the channel joins. This
          // advances only the local Replay boundary; Inbox is read only when
          // retention expired, the Replay limit was reached, or a sender gap
          // was observed.
          replayBatchActive = true;
          scheduleReplayBatchFlush();
          void retryPairwiseOutboxes().catch(error => broadcast("WORKER_ERROR", {
            message: "Initial pairwise outbox retry: " + String(error?.message || error).slice(0, 300)
          }));
          void runPairwiseSenderHeadDiagnostics().catch(error => broadcast("WORKER_ERROR", {
            message: "Initial pairwise sender-head diagnostic: " + String(error?.message || error).slice(0, 300)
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
        await enqueue(() => pairwiseInboxProcessor.drain()).catch(() => {});
      } else {
        await enqueue(async () => {
          const result = await pairwiseInboxProcessor.processPendingContacts();
          if (result.needsRecovery) await runPairwiseInboxFallback("contact-delete-aborted sender_seq gap");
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
    deletingPairwiseSurrogates.delete(contactSurrogate);
    deletedPairwiseSurrogates.add(contactSurrogate);
    Promise.resolve().then(async () => {
      await enqueue(() => pairwiseInboxProcessor.drain()).catch(error =>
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
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] start; type=" + data.messageType + "; contact=" + contactSurrogate + "; identity=" + userId.slice(0, 8) + "." });
      if (!contact) throw new Error("Pairwise contact is not saved on this device.");
      if (data.messageType === "text") {
        const text = typeof data.body.text === "string" ? data.body.text.trim() : "";
        if (!text || text.length > 2000) throw new TypeError("Pairwise text must contain between 1 and 2000 characters.");
        const body = { ...data.body, text, message_id: data.body.message_id || crypto.randomUUID() };
        const result = await queueAndSubmitPairwiseMessageV2(client, contact, "text", body, data.dedupeKey || null, data.pushBootstrapCredential ? { credential: data.pushBootstrapCredential, accessToken } : null);
        return { ...result, contact_surrogate: contactSurrogate };
      }
      return queueAndSubmitPairwiseMessageV2(client, contact, data.messageType, data.body, data.dedupeKey || null, data.pushBootstrapCredential ? { credential: data.pushBootstrapCredential, accessToken } : null);
    }).then(result => {
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] server acknowledgement; type=" + data.messageType + "; inbox_seq=" + String(result?.inbox_seq) + "; message_id=" + String(result?.message_id || "none") + "." });
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", { requestId: data.requestId, ok: true, result });
      broadcast("PAIRWISE_CONVERSATION_UPDATED", { contactSurrogate, kind: "message" });
    }).catch(error => {
      broadcast("WORKER_DEBUG", { message: "[Pairwise outbound] failed; type=" + String(data.messageType || "unknown") + "; error=" + String(error?.message || error).slice(0, 220) + "." });
      send(port, "PAIRWISE_OUTBOUND_MESSAGE_RESULT", {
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
