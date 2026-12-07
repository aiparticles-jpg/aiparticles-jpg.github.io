import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";

const INSTANCE_ID = crypto.randomUUID();
const ports = new Set();
const DB_NAME = "voicelink-sharedworker-probe-v1";
const STORE_NAME = "kv";

function openProbeDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Probe IndexedDB open failed"));
  });
}

async function storageOperation(mode, key, value) {
  const db = await openProbeDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let result = null;
      if (mode === "get") {
        const request = store.get(key);
        request.onsuccess = () => { result = request.result?.value ?? null; };
        request.onerror = () => reject(request.error || new Error("Probe storage read failed"));
      } else if (mode === "set") {
        store.put({ key, value });
      } else if (mode === "remove") {
        store.delete(key);
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error("Probe storage transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("Probe storage transaction aborted"));
    });
  } finally {
    db.close();
  }
}

const testStorage = {
  getItem: key => storageOperation("get", "supabase:" + key),
  setItem: (key, value) => storageOperation("set", "supabase:" + key, value),
  removeItem: key => storageOperation("remove", "supabase:" + key)
};

function send(port, type, payload = {}) {
  port.postMessage({ type, instanceId: INSTANCE_ID, ...payload });
}

onconnect = event => {
  const port = event.ports[0];
  ports.add(port);
  port.start();
  send(port, "READY", { connectedPorts: ports.size, sdkVersion: "2.120.0" });

  port.onmessage = async messageEvent => {
    const message = messageEvent.data || {};
    try {
      if (message.type === "PING") {
        send(port, "PONG", { connectedPorts: ports.size });
      } else if (message.type === "TEST_STORAGE") {
        const key = "probe:" + String(message.tabId || "unknown");
        const sample = JSON.stringify({ marker: "worker-storage-roundtrip", tabId: message.tabId });
        await testStorage.setItem(key, sample);
        const readBack = await testStorage.getItem(key);
        await testStorage.removeItem(key);
        send(port, "STORAGE_RESULT", { ok: readBack === sample, removed: await testStorage.getItem(key) === null });
      } else if (message.type === "TEST_SUPABASE_CLIENT") {
        const client = createClient(
          "https://example.supabase.co",
          "probe-publishable-key-not-valid",
          {
            auth: {
              autoRefreshToken: false,
              persistSession: true,
              detectSessionInUrl: false,
              storageKey: "voicelink-worker-probe-auth",
              storage: testStorage
            }
          }
        );
        const { data, error } = await client.auth.getSession();
        send(port, "CLIENT_RESULT", {
          ok: !error && data?.session === null,
          sessionPresent: !!data?.session,
          error: error?.message || null
        });
        await client.removeAllChannels();
      }
    } catch (error) {
      send(port, "ERROR", {
        operation: String(message.type || "unknown"),
        name: String(error?.name || "Error"),
        message: String(error?.message || error).slice(0, 400)
      });
    }
  };
};
