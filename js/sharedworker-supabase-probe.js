import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";

const INSTANCE_ID = crypto.randomUUID();
const ports = new Set();
const DB_NAME = "voicelink-sharedworker-probe-v1";
const STORE_NAME = "kv";
const AUTH_STORAGE_KEY = "voicelink-supabase-auth-v1";
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";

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

async function testExistingAuthSession(port, rawSession) {
  if (typeof rawSession !== "string" || rawSession.length < 20 || rawSession.length > 200000) {
    throw new Error("На странице не найдено корректное значение существующей Auth-сессии.");
  }

  let original;
  try { original = JSON.parse(rawSession); }
  catch { throw new Error("Значение существующей Auth-сессии не является корректным JSON."); }

  const originalUserId = original?.user?.id;
  if (typeof originalUserId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(originalUserId) ||
      typeof original.access_token !== "string" ||
      typeof original.refresh_token !== "string") {
    throw new Error("Сохранённое значение не похоже на полную Supabase Auth-сессию.");
  }

  // The production localStorage value is copied only into this worker's memory.
  // No production storage write/delete and no persistent test copy are performed.
  const memory = new Map([[AUTH_STORAGE_KEY, rawSession]]);
  const storageOps = { reads: 0, writes: 0, removals: 0 };
  const memoryStorage = {
    getItem: async key => {
      if (key !== AUTH_STORAGE_KEY) return null;
      storageOps.reads++;
      return memory.get(key) ?? null;
    },
    setItem: async (key, value) => {
      if (key !== AUTH_STORAGE_KEY) return;
      storageOps.writes++;
      memory.set(key, value);
    },
    removeItem: async key => {
      if (key !== AUTH_STORAGE_KEY) return;
      storageOps.removals++;
      memory.delete(key);
    }
  };

  let blockedNetworkAttempts = 0;
  const noNetworkFetch = async () => {
    blockedNetworkAttempts++;
    throw new Error("VoiceLink probe: network access is disabled.");
  };

  const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      autoRefreshToken: false,
      persistSession: true,
      detectSessionInUrl: false,
      storageKey: AUTH_STORAGE_KEY,
      storage: memoryStorage
    },
    global: { fetch: noNetworkFetch }
  });

  try {
    const { data, error } = await client.auth.getSession();
    const session = data?.session || null;
    send(port, "EXISTING_AUTH_RESULT", {
      ok: !error && !!session && session.user?.id?.toLowerCase() === originalUserId.toLowerCase(),
      sessionPresent: !!session,
      userId: session?.user?.id || null,
      originalUserId,
      anonymous: session?.user?.is_anonymous === true,
      storageReads: storageOps.reads,
      memoryOnlyWrites: storageOps.writes,
      memoryOnlyRemovals: storageOps.removals,
      blockedNetworkAttempts,
      error: error?.message || null
    });
  } finally {
    try { client.auth.dispose?.(); } catch {}
    memory.clear();
  }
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
        try { client.auth.dispose?.(); } catch {}
      } else if (message.type === "TEST_EXISTING_AUTH_SESSION") {
        await testExistingAuthSession(port, message.rawSession);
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
