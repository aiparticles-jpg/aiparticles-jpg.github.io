import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";
import { decryptSupabaseInboxEnvelope } from "./supabase-inbox-crypto.mjs?v=1";
import { getContact, updateContact, listIssuedInvitations, resolveActiveInvitationGrantForUser, getSupabaseSequenceState, advanceSupabaseIncomingSequence, markSupabaseIncomingSequenceHandledOutOfOrder } from "./local-store.js?v=34";
import { resolveSupabaseInboxSenderGrant } from "./supabase-inbox-grant-domain.mjs?v=1";
import { processSupabaseInboxKeyRotation, promoteSupabaseInboxPendingKey } from "./supabase-inbox-rotation-domain.mjs?v=1";
import { decryptSupabaseInboxWithLocalKeys } from "./supabase-inbox-worker-domain.mjs?v=1";
import { fingerprintSupabaseSharedSecret } from "./supabase-protocol.mjs?v=2";

const INSTANCE_ID = crypto.randomUUID();
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const DB_NAME = "voicelink-local";
const DB_VERSION = 6;
const AUTH_KEY = "voicelink-supabase-auth-v1";
const ports = new Set();
const pendingProcessors = new Map();
let processorPort = null;
let client = null;
let channel = null;
let userId = null;
let accessToken = null;
let realtimeStatus = "WAITING";
let requestCounter = 0;
let queueTail = Promise.resolve();
let recoveryRequested = false;
let recoveryRunning = false;
let recoveryRetryTimer = null;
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
function scheduleRecoveryRetry() {
  if (recoveryRetryTimer !== null) return;
  recoveryRetryTimer = setTimeout(() => {
    recoveryRetryTimer = null;
    enqueue(() => recoverRows()).catch(error =>
      broadcast("WORKER_ERROR", { message: "Повтор Inbox recovery: " + String(error?.message || error).slice(0, 300) }));
  }, 5000);
}
function requestPageProcessing(record, source) {
  if (!processorPort || !ports.has(processorPort)) {
    return Promise.reject(new Error("Нет подключённой вкладки-обработчика Inbox."));
  }
  const requestId = "inbox-" + (++requestCounter);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingProcessors.delete(requestId);
      reject(new Error("Вкладка не подтвердила обработку Inbox за 30 секунд."));
    }, 30000);
    pendingProcessors.set(requestId, { resolve, reject, timeout });
    send(processorPort, "PROCESS_INBOX_RECORD", { requestId, record, source });
  });
}
async function processContiguous(record, source) {
  const seqText = String(record?.recipient_seq ?? "");
  if (!/^[1-9][0-9]*$/.test(seqText) ||
      String(record?.recipient_id || "").toLowerCase() !== userId) {
    stats.blocked++;
    broadcast("WORKER_ERROR", { message: "Inbox отклонил запись с некорректным recipient или recipient_seq." });
    return false;
  }
  const cursor = BigInt(await readCursor());
  const seq = BigInt(seqText);
  if (seq <= cursor) {
    stats.duplicates++;
    return true;
  }
  if (seq !== cursor + 1n) return false;

  const result = await requestPageProcessing(record, source);
  if (result !== true && result !== "QUARANTINED") {
    stats.blocked++;
    scheduleRecoveryRetry();
    return false;
  }
  // The page persists protocol effects/quarantine first; this worker queue is
  // the only writer that commits the recipient cursor for SharedWorker transport.
  await commitCursor(seqText);
  const committed = BigInt(await readCursor());
  if (committed < seq) {
    stats.blocked++;
    broadcast("WORKER_ERROR", { message: "Обработчик подтвердил запись, но durable cursor не был продвинут; очередь остановлена." });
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
async function recoverRows(targetSequence = null) {
  if (recoveryRunning) {
    recoveryRequested = true;
    return;
  }
  recoveryRunning = true;
  let processed = 0;
  try {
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
  } finally {
    recoveryRunning = false;
    broadcast("RECOVERY_DONE", { processed, cursor: await readCursor().catch(() => "unknown"), snapshot: snapshot() });
  }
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
async function connect(port, id, token) {
  const normalizedId = String(id || "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(normalizedId) ||
      typeof token !== "string" || token.length < 20) {
    throw new Error("SharedWorker получил некорректную identity или access token.");
  }
  if (client && normalizedId !== userId) {
    throw new Error("Один SharedWorker не может переключаться между разными Auth identity.");
  }
  processorPort ||= port;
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
      realtime: { params: { eventsPerSecond: 10 } }
    });
  }
  await client.realtime.setAuth(accessToken);
  if (!channel) {
    channel = client.channel("inbox:" + userId, { config: { private: true } })
      .on("broadcast", { event: "INSERT" }, event => {
        const record = event?.payload?.record || event?.record || null;
        if (!record) return;
        stats.realtime++;
        enqueue(() => processRealtimeRecord(record))
          .catch(error => broadcast("WORKER_ERROR", { message: "Realtime queue: " + String(error?.message || error).slice(0, 300) }));
      })
      .subscribe(status => {
        realtimeStatus = status;
        broadcast("REALTIME_STATUS", { status, snapshot: snapshot() });
        if (status === "SUBSCRIBED") {
          enqueue(() => recoverRows()).catch(error => {
            broadcast("WORKER_ERROR", { message: "Initial recovery: " + String(error?.message || error).slice(0, 300) });
            scheduleRecoveryRetry();
          });
        }
      });
  }
  send(port, "CONNECTED", { cursor: await readCursor(), snapshot: snapshot() });
}
function handlePortMessage(port, message) {
  const data = message || {};
  if (data.type === "CONNECT") {
    connect(port, data.userId, data.accessToken).catch(error =>
      send(port, "WORKER_ERROR", { message: String(error?.message || error).slice(0, 400) }));
  } else if (data.type === "SESSION_UPDATE") {
    if (typeof data.accessToken === "string" && userId) {
      accessToken = data.accessToken;
      Promise.resolve(client?.realtime.setAuth(accessToken)).catch(error =>
        broadcast("WORKER_ERROR", { message: "Realtime auth update: " + String(error?.message || error).slice(0, 250) }));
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
  } else if (data.type === "PROCESS_SENDER_SEQUENCE") {
    const operation = String(data.operation || "");
    const peerId = String(data.peerId || "").toLowerCase();
    let task;
    if (operation === "state") task = getSupabaseSequenceState(peerId);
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
  } else if (data.type === "PROCESS_INBOX_KEY_ROTATION") {
    const dependencies = {
      localUserId: String(data.localUserId || "").toLowerCase(),
      payload: data.payload,
      type: data.messageType,
      getContact,
      updateContact,
      resolveGrant: resolveActiveInvitationGrantForUser,
      onDebug: message => broadcast("WORKER_DEBUG", { message })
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
    if (pending) {
      clearTimeout(pending.timeout);
      pendingProcessors.delete(data.requestId);
      pending.resolve(data.result);
    }
  } else if (data.type === "RECOVER") {
    enqueue(() => recoverRows()).catch(error =>
      send(port, "WORKER_ERROR", { message: "Inbox recovery: " + String(error?.message || error).slice(0, 300) }));
  } else if (data.type === "STATUS") {
    send(port, "STATUS", { snapshot: snapshot() });
  } else if (data.type === "DISCONNECT") {
    ports.delete(port);
    if (processorPort === port) processorPort = ports.values().next().value || null;
    for (const [id, pending] of pendingProcessors) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Вкладка-обработчик Inbox отключилась."));
      pendingProcessors.delete(id);
    }
  } else if (data.type === "AUTH_UNAVAILABLE") {
    accessToken = null;
  }
}
onconnect = event => {
  const port = event.ports[0];
  ports.add(port);
  port.start();
  port.onmessage = event => handlePortMessage(port, event.data);
  send(port, "READY", { sdkVersion: "2.120.0" });
};
