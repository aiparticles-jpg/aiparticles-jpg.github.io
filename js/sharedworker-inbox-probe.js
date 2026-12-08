import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";

const INSTANCE_ID = crypto.randomUUID();
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const AUTH_STORAGE_KEY = "voicelink-supabase-auth-v1";
const DB_NAME = "voicelink-local";
const DB_VERSION = 6;
const ports = new Map();
const PORT_STALE_MS = 45000;
let realtimeStatus = "WAITING";
const queue = createSerialQueue();
const seen = new Set();
let client = null;
let channel = null;
let userId = null;
let observedCursor = 0n;
let durableCursor = 0n;
let recoveryPromise = null;
let recoveryRequested = false;
let stats = { realtimeEvents: 0, recoveryRows: 0, accepted: 0, duplicates: 0, gaps: 0, recoveryRuns: 0, syntheticAccepted: 0, syntheticDuplicates: 0 };

function createSerialQueue() {
  let tail = Promise.resolve();
  return task => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
}
function send(port, type, payload = {}) {
  try { port.postMessage({ type, instanceId: INSTANCE_ID, ...payload }); } catch {}
}
function broadcast(type, payload = {}) {
  for (const port of ports.keys()) send(port, type, payload);
}
function registerPort(port, id) {
  ports.set(port, { id, lastSeen: Date.now() });
}
function touchPort(port) {
  const entry = ports.get(port);
  if (entry) entry.lastSeen = Date.now();
}
function unregisterPort(port) {
  ports.delete(port);
}
setInterval(() => {
  const cutoff = Date.now() - PORT_STALE_MS;
  for (const [port, entry] of ports) {
    if (entry.lastSeen < cutoff) unregisterPort(port);
  }
}, 15000);
function snapshot() {
  return {
    userId: userId ? "[UUID present]" : null,
    connectedTabs: ports.size,
    realtimeStatus,
    oneClient: !!client,
    oneRealtimeChannel: !!channel,
    durableCursor: durableCursor.toString(),
    observedCursor: observedCursor.toString(),
    stats: { ...stats }
  };
}
function openExistingDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Не удалось открыть локальную базу."));
    request.onupgradeneeded = () => {
      request.transaction.abort();
      reject(new Error("Probe не имеет права создавать или обновлять рабочую базу IndexedDB."));
    };
  });
}
async function readDurableCursor(id) {
  const db = await openExistingDb();
  try {
    return await new Promise((resolve, reject) => {
      if (!db.objectStoreNames.contains("meta")) return reject(new Error("В существующей базе нет meta store."));
      const tx = db.transaction("meta", "readonly");
      const request = tx.objectStore("meta").get("supabase_inbox_cursor:" + id.toLowerCase());
      request.onsuccess = () => resolve(String(request.result?.recipient_seq ?? "0"));
      request.onerror = () => reject(request.error || new Error("Не удалось прочитать cursor."));
      tx.onerror = () => reject(tx.error || new Error("Ошибка чтения cursor."));
    });
  } finally { db.close(); }
}
async function processObservedRecord(record, source) {
  const seqText = String(record?.recipient_seq ?? "");
  if (!/^[1-9][0-9]*$/.test(seqText) || record?.recipient_id?.toLowerCase() !== userId) {
    stats.gaps++;
    broadcast("ROW_REJECTED", { source, reason: "invalid_record_or_recipient", seq: seqText || null, snapshot: snapshot() });
    return false;
  }
  const seq = BigInt(seqText);
  if (seq <= observedCursor || seen.has(seqText)) {
    stats.duplicates++;
    broadcast("ROW_DUPLICATE", { source, seq: seqText, snapshot: snapshot() });
    return true;
  }
  if (seq !== observedCursor + 1n) {
    stats.gaps++;
    broadcast("ROW_GAP", { source, seq: seqText, expected: (observedCursor + 1n).toString(), snapshot: snapshot() });
    return false;
  }
  // Deliberately transport-only: no decrypt, protocol side effects, quarantine,
  // local contact writes, or durable cursor advancement in this probe.
  seen.add(seqText);
  observedCursor = seq;
  stats.accepted++;
  broadcast("ROW_ACCEPTED", { source, seq: seqText, snapshot: snapshot() });
  return true;
}
function enqueueRecord(record, source) {
  if (source === "realtime") stats.realtimeEvents++;
  return queue(() => processObservedRecord(record, source));
}
async function runRecovery() {
  if (!client || !userId) throw new Error("Сначала подключите существующую Auth-сессию.");
  if (recoveryPromise) {
    recoveryRequested = true;
    return recoveryPromise;
  }
  recoveryPromise = (async () => {
    do {
      recoveryRequested = false;
      stats.recoveryRuns++;
      let cursor = observedCursor.toString();
      let total = 0;
      while (true) {
        const { data, error } = await client.from("messages")
          .select("recipient_seq,sender_id,recipient_id,created_at")
          .eq("recipient_id", userId)
          .gt("recipient_seq", cursor)
          .order("recipient_seq", { ascending: true })
          .limit(500);
        if (error) throw new Error("Inbox recovery read failed: " + error.message);
        const rows = Array.isArray(data) ? data : [];
        if (!rows.length) break;
        for (const row of rows) {
          const accepted = await enqueueRecord(row, "recovery");
          if (!accepted) {
            cursor = observedCursor.toString();
            break;
          }
          cursor = observedCursor.toString();
          total++;
        }
        if (rows.length < 500 || cursor === observedCursor.toString() && rows.some(row => BigInt(row.recipient_seq) > observedCursor)) break;
        if (BigInt(cursor) >= BigInt(rows[rows.length - 1].recipient_seq)) continue;
        break;
      }
      stats.recoveryRows += total;
      broadcast("RECOVERY_DONE", { rows: total, snapshot: snapshot() });
    } while (recoveryRequested);
  })().finally(() => { recoveryPromise = null; });
  return recoveryPromise;
}
async function connect(port, rawSession) {
  if (typeof rawSession !== "string" || rawSession.length < 20 || rawSession.length > 200000) {
    throw new Error("На странице не найдена корректная Auth-сессия.");
  }
  const parsed = JSON.parse(rawSession);
  const id = String(parsed?.user?.id || "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      parsed?.user?.is_anonymous !== true || typeof parsed.access_token !== "string" || typeof parsed.refresh_token !== "string") {
    throw new Error("Сохранённая сессия не является полной anonymous Auth-сессией.");
  }
  if (client) {
    if (id !== userId) throw new Error("Вкладка использует другую Auth identity; общий Worker не переключает пользователя.");
    registerPort(port, id);
    send(port, "CONNECTED", { sameIdentity: true, snapshot: snapshot() });
    return;
  }

  userId = id;
  const memory = new Map([[AUTH_STORAGE_KEY, rawSession]]);
  const storage = {
    getItem: async key => key === AUTH_STORAGE_KEY ? (memory.get(key) ?? null) : null,
    setItem: async (key, value) => { if (key === AUTH_STORAGE_KEY) memory.set(key, value); },
    removeItem: async key => { if (key === AUTH_STORAGE_KEY) memory.delete(key); }
  };
  client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: true,
      detectSessionInUrl: false,
      storageKey: AUTH_STORAGE_KEY,
      storage
    },
    realtime: { params: { eventsPerSecond: 10 } }
  });
  const { data, error } = await client.auth.getSession();
  if (error || !data?.session || data.session.user?.id?.toLowerCase() !== userId) {
    try { client.auth.dispose?.(); } catch {}
    client = null; userId = null;
    throw new Error("SharedWorker не смог подтвердить переданную существующую Auth-сессию.");
  }
  durableCursor = BigInt(await readDurableCursor(userId));
  observedCursor = durableCursor;
  registerPort(port, id);
  channel = client.channel("inbox:" + userId, { config: { private: true } })
    .on("broadcast", { event: "INSERT" }, message => {
      const record = message?.payload?.record || message?.record || null;
      if (!record) {
        broadcast("REALTIME_WITHOUT_RECORD", { snapshot: snapshot() });
        return;
      }
      enqueueRecord(record, "realtime").catch(error => broadcast("PROBE_ERROR", { message: error.message }));
    })
    .subscribe(status => {
      realtimeStatus = status;
      broadcast("REALTIME_STATUS", { status, snapshot: snapshot() });
    });
  broadcast("CONNECTED", { sameIdentity: true, snapshot: snapshot() });
}
onconnect = event => {
  const port = event.ports[0];
  port.start();
  send(port, "READY", { sdkVersion: "2.120.0" });
  port.addEventListener?.("close", () => unregisterPort(port));\n  port.onmessage = async event => {
    const message = event.data || {};
    try {
      if (message.type === "CONNECT") await connect(port, message.rawSession);\n      else if (message.type === "PING") touchPort(port);\n      else if (message.type === "DISCONNECT") unregisterPort(port);
      else if (message.type === "RECOVER") {
        recoveryRequested = true;
        await runRecovery();
      } else if (message.type === "DUPLICATE_TEST") {
        const seq = String(message.seq || "");
        if (!/^[1-9][0-9]*$/.test(seq)) throw new Error("Укажите положительный recipient_seq из журнала.");
        const first = await queue(async () => {
          if (seen.has("synthetic:" + seq)) { stats.syntheticDuplicates++; return "DUPLICATE"; }
          seen.add("synthetic:" + seq); stats.syntheticAccepted++; return "ACCEPTED";
        });
        const second = await queue(async () => {
          if (seen.has("synthetic:" + seq)) { stats.syntheticDuplicates++; return "DUPLICATE"; }
          seen.add("synthetic:" + seq); stats.syntheticAccepted++; return "ACCEPTED";
        });
        send(port, "DUPLICATE_TEST_DONE", { first, second, snapshot: snapshot() });
      } else if (message.type === "STATUS") send(port, "STATUS", { snapshot: snapshot() });
    } catch (error) {
      send(port, "PROBE_ERROR", { message: String(error?.message || error).slice(0, 400), snapshot: snapshot() });
    }
  };
};
