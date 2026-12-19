const INSTANCE_ID = crypto.randomUUID();
const DB_NAME = "voicelink-local";
const DB_VERSION = 8;
const REQUIRED_STORES = ["contacts", "conversation", "meta", "invitations", "supabase_outbox", "supabase_inbox_quarantine", "pairwise_contacts", "pairwise_conversation", "pairwise_call_history", "pairwise_outbox", "pairwise_sequence", "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_meta"];
const ports = new Set();
let queue = Promise.resolve();

function send(port, type, payload = {}) {
  try { port.postMessage({ type, instanceId: INSTANCE_ID, ...payload }); } catch {}
}
function broadcast(type, payload = {}) {
  for (const port of ports) send(port, type, payload);
}
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}
function openExistingDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);
    request.onupgradeneeded = () => {
      try { request.transaction.abort(); } catch {}
      reject(new Error("База отсутствует или требует upgrade; probe не создаёт и не обновляет её."));
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Не удалось открыть существующую IndexedDB."));
    request.onblocked = () => reject(new Error("Открытие IndexedDB заблокировано другой вкладкой."));
  });
}
function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted."));
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed."));
  });
}
async function preflightDatabase() {
  if (typeof indexedDB.databases !== "function") {
    throw new Error("Браузер не предоставляет indexedDB.databases(); безопасная проверка без создания базы невозможна.");
  }
  const databases = await indexedDB.databases();
  const info = databases.find(item => item.name === DB_NAME);
  if (!info) throw new Error("Существующая база voicelink-local не найдена; probe не будет её создавать.");
  if (info.version !== DB_VERSION) {
    throw new Error("Ожидалась схема IndexedDB v" + DB_VERSION + ", обнаружена v" + String(info.version) + ". Никаких изменений не выполнено.");
  }
  const db = await openExistingDatabase();
  try {
    if (db.version !== DB_VERSION) throw new Error("Версия базы изменилась во время проверки.");
    const missing = REQUIRED_STORES.filter(name => !db.objectStoreNames.contains(name));
    if (missing.length) throw new Error("В существующей базе отсутствуют stores: " + missing.join(", "));
    return { version: db.version, stores: REQUIRED_STORES.length };
  } finally {
    db.close();
  }
}
async function insertFixture(db, record) {
  const tx = db.transaction("contacts", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("contacts").add(record);
  await done;
}
async function runStorageProbe() {
  const preflight = await preflightDatabase();
  const store = await import("./local-store.js?v=36");
  const userId = crypto.randomUUID();
  const marker = "sharedworker-local-store-probe-v1";
  const originalTimestamp = "2000-01-01T00:00:00.000Z";
  const testTimestamp = "2026-12-08T12:34:56.000Z";
  let fixtureInserted = false;
  const steps = [];
  try {
    const db = await openExistingDatabase();
    try {
      await insertFixture(db, {
        user_id: userId,
        name: "__VL_WORKER_STORAGE_PROBE_TEMP__",
        probe_marker: marker,
        last_interaction_at: originalTimestamp
      });
      fixtureInserted = true;
    } finally { db.close(); }
    steps.push("test_fixture_created_without_schema_upgrade");

    const before = await store.getContact(userId);
    if (!before || before.probe_marker !== marker || before.last_interaction_at !== originalTimestamp) {
      throw new Error("local-store.getContact() не прочитал тестовую запись.");
    }
    steps.push("local_store_read_existing_record");

    const updated = await store.touchContactActivity(userId, testTimestamp);
    if (!updated || updated.last_interaction_at !== testTimestamp || updated.probe_marker !== marker) {
      throw new Error("local-store.touchContactActivity() вернул неожиданные данные.");
    }
    steps.push("local_store_write_activity_timestamp");

    const after = await store.getContact(userId);
    if (!after || after.last_interaction_at !== testTimestamp || after.probe_marker !== marker ||
        after.name !== "__VL_WORKER_STORAGE_PROBE_TEMP__") {
      throw new Error("Повторное чтение не подтвердило сохранённое значение или изменились посторонние поля.");
    }
    steps.push("local_store_read_after_write_verified");

    const listed = await store.listContacts();
    if (!listed.some(item => item.user_id === userId && item.last_interaction_at === testTimestamp)) {
      throw new Error("local-store.listContacts() не увидел запись, сохранённую Worker.");
    }
    steps.push("local_store_list_contacts_verified");

    return {
      ok: true,
      dbVersion: preflight.version,
      requiredStores: preflight.stores,
      workerModule: "js/local-store.js",
      steps
    };
  } finally {
    if (fixtureInserted) {
      await store.deleteContact(userId);
      const removed = await store.getContact(userId);
      if (removed) throw new Error("Не удалось удалить временную тестовую запись.");
    }
  }
}

onconnect = event => {
  const port = event.ports[0];
  ports.add(port);
  port.start();
  send(port, "READY", { workerShared: true });
  port.onmessage = event => {
    const message = event.data || {};
    if (message.type === "PING") {
      send(port, "PONG", { connectedTabs: ports.size });
      return;
    }
    if (message.type === "RUN_STORAGE_PROBE") {
      enqueue(async () => {
        broadcast("PROBE_STARTED", { requestedBy: message.tabId || "unknown" });
        try {
          const result = await runStorageProbe();
          broadcast("PROBE_DONE", result);
        } catch (error) {
          broadcast("PROBE_ERROR", { message: String(error?.message || error).slice(0, 500) });
        }
      });
    }
  };
  port.addEventListener?.("close", () => ports.delete(port));
};
