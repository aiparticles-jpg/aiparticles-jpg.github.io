import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import {
  listPairwiseContacts, getPairwiseInboxCursor, setPairwiseInboxCursor,
  advancePairwiseIncomingSequence, getPairwiseSequenceState,
  addPairwiseConversationEvent, updatePairwiseConversationDeliveryStatus,
  savePairwiseInboxQuarantine, getPairwiseCallState, setPairwiseCallState, savePairwisePushPermission
} from "./local-store.js?v=43";
import { fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2, retryPairwiseOutboxMessagesV2 } from "./pairwise-inbox-client-v2.mjs?v=3";
import { createPairwiseSharedWorkerInboxProcessor } from "./pairwise-sharedworker-inbox-v2.mjs?v=2";
import { reducePairwiseCallSignal } from "./pairwise-call-domain-v2.mjs?v=2";
import { createInboxRecoveryRetryScheduler } from "./supabase-inbox-recovery-retry.mjs";

const INSTANCE_ID = crypto.randomUUID();
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const DB_NAME = "voicelink-local";
const DB_VERSION = 8;
const AUTH_KEY = "voicelink-supabase-auth-v1";
const ports = new Set();
const pendingSessionUpdates = new Map();
const connectedPorts = new Set();
let client = null;
let channel = null;
let userId = null;
let accessToken = null;
let realtimeStatus = "WAITING";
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
  // Pairwise v2 is the only active Inbox protocol. Retry its durable cursor
  // and encrypted outbox; the retired v1 quarantine/recovery path is no longer loaded.
  recover: async () => {
    await recoverPairwiseInbox("retry");
    await retryPairwiseOutboxes();
  },
  onError: error => broadcast("WORKER_ERROR", {
    message: "Повтор pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300)
  }),
  delayMs: 5000
});
function scheduleRecoveryRetry() {
  recoveryRetryScheduler.schedule();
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
  handlePushBootstrap: async ({ contact, row }) => {
    const { data, error } = await client.functions.invoke("consume-pairwise-push-bootstrap", {
      body: { message_id: Number(row.message_id) },
      headers: { Authorization: "Bearer " + accessToken }
    });
    if (error) throw error;
    if (data?.ok !== true) throw new Error(data?.error || "push_bootstrap_consume_failed");
    if (typeof data.permission_ciphertext === "string" && data.permission_ciphertext) {
      await savePairwisePushPermission(contact.contact_surrogate, data.permission_ciphertext);
      broadcast("PAIRWISE_PUSH_PERMISSION_UPDATED", { contactSurrogate: contact.contact_surrogate });
    }
  },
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
      .on("broadcast", { event: "PAIRWISE_CONTACT_LINKED" }, () => {
        // The invitation owner learns that redemption created the link. The
        // page resolves its own directional surrogate from the authenticated
        // contacts RPC and its locally retained invitation secret.
        broadcast("PAIRWISE_CONTACT_LINKED");
      })
      .on("broadcast", { event: "INSERT" }, event => {
        const record = event?.payload?.record || event?.record || null;
        if (!record) return;
        stats.realtime++;
        if (typeof record.sender_surrogate !== "string") {
          broadcast("WORKER_DEBUG", { message: "[Pairwise Inbox] Non-pairwise Realtime row ignored; only v2 events are accepted." });
          return;
        }
        enqueue(() => recoverPairwiseInbox("Realtime"))
          .catch(error => {
            broadcast("WORKER_ERROR", { message: "Pairwise Realtime queue: " + String(error?.message || error).slice(0, 300) });
            scheduleRecoveryRetry();
          });
      })
      .subscribe(status => {
        realtimeStatus = status;
        broadcast("REALTIME_STATUS", { status, snapshot: snapshot() });
        if (status === "SUBSCRIBED") {
          enqueue(async () => {
            await recoverPairwiseInbox("SUBSCRIBED");
            await retryPairwiseOutboxes();
          }).catch(error => {
            broadcast("WORKER_ERROR", { message: "Initial pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300) });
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
  "PUBLISH_PAIRWISE_OUTBOUND_MESSAGE"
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
    enqueue(async () => {
      await recoverPairwiseInbox("page-request");
      await retryPairwiseOutboxes();
    }).catch(error =>
      send(port, "WORKER_ERROR", { message: "Pairwise Inbox recovery: " + String(error?.message || error).slice(0, 300) }));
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
