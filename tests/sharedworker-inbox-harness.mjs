import { encryptSupabaseMessage } from "../js/supabase-protocol.mjs";

const LOCAL_USER = "11111111-1111-4111-8111-111111111111";
const SENDER = "22222222-2222-4222-8222-222222222222";
const SECRET = "A".repeat(43);
const GRANT_ID = "G".repeat(43);
const MESSAGE_ID = "33333333-3333-4333-8333-333333333333";
const CREATED_AT = new Date().toISOString();
const TOKEN = "ci-sharedworker-integration-token-".padEnd(64, "x");
const TOKEN_REFRESHED = "ci-sharedworker-integration-token-refreshed".padEnd(72, "y");

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("voicelink-local", 8);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      if (!db.objectStoreNames.contains("contacts")) db.createObjectStore("contacts", { keyPath: "user_id" });
      if (!db.objectStoreNames.contains("history")) {
        const store = db.createObjectStore("history", { keyPath: "id" }); store.createIndex("created_at", "created_at");
      }
      if (!db.objectStoreNames.contains("invitations")) db.createObjectStore("invitations", { keyPath: "id" });
      if (!db.objectStoreNames.contains("conversation")) {
        const store = db.createObjectStore("conversation", { keyPath: "id" }); store.createIndex("contact_user_id", "contact_user_id");
      }
      if (!db.objectStoreNames.contains("supabase_outbox")) {
        const store = db.createObjectStore("supabase_outbox", { keyPath: "id" }); store.createIndex("peer_id", "peer_id");
      }
      if (!db.objectStoreNames.contains("supabase_inbox_quarantine")) {
        const store = db.createObjectStore("supabase_inbox_quarantine", { keyPath: "id" });
        store.createIndex("sender_id", "sender_id"); store.createIndex("recipient_id", "recipient_id");
      }
      if (!db.objectStoreNames.contains("pairwise_contacts")) {
        const store = db.createObjectStore("pairwise_contacts", { keyPath: "contact_surrogate" });
        store.createIndex("updated_at", "updated_at");
      }
      if (!db.objectStoreNames.contains("pairwise_conversation")) {
        const store = db.createObjectStore("pairwise_conversation", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("created_at", "created_at");
      }
      if (!db.objectStoreNames.contains("pairwise_call_history")) {
        const store = db.createObjectStore("pairwise_call_history", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("created_at", "created_at");
      }
      if (!db.objectStoreNames.contains("pairwise_outbox")) {
        const store = db.createObjectStore("pairwise_outbox", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("status", "status");
      }
      if (!db.objectStoreNames.contains("pairwise_sequence")) db.createObjectStore("pairwise_sequence", { keyPath: "contact_surrogate" });
      if (!db.objectStoreNames.contains("pairwise_quarantine")) {
        const store = db.createObjectStore("pairwise_quarantine", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("recipient_seq", "recipient_seq");
      }
      if (!db.objectStoreNames.contains("pairwise_pending_call_cancel")) {
        const store = db.createObjectStore("pairwise_pending_call_cancel", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("valid_until", "valid_until");
      }
      if (!db.objectStoreNames.contains("pairwise_meta")) db.createObjectStore("pairwise_meta", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
  });
}
async function seed() {
  const db = await openDatabase();
  const tx = db.transaction(["meta", "contacts", "invitations", "conversation"], "readwrite");
  tx.objectStore("meta").put({ key: "supabase_inbox_cursor:" + LOCAL_USER, recipient_seq: "0" });
  tx.objectStore("meta").put({ key: "supabase_sequence:" + SENDER, incoming: "0", outgoing: "0" });
  tx.objectStore("meta").put({ key: "ci_sharedworker_inbox_rows", rows: [window.__inboxFixture] });
  tx.objectStore("contacts").put({
    user_id: SENDER, name: "CI peer", invitation_id: SECRET, grant_id: GRANT_ID
  });
  tx.objectStore("invitations").put({
    id: GRANT_ID, revoked: false, activations: [{ user_id: SENDER }]
  });
  tx.objectStore("conversation").put({
    id: MESSAGE_ID, contact_user_id: SENDER, type: "text", direction: "outgoing",
    text: "CI delivery receipt target", delivery_status: "sent", created_at: CREATED_AT
  });
  await transactionDone(tx);
  db.close();
}
async function readState() {
  const db = await openDatabase();
  const tx = db.transaction(["meta", "conversation"], "readonly");
  const meta = tx.objectStore("meta");
  const cursor = await new Promise((resolve, reject) => {
    const req = meta.get("supabase_inbox_cursor:" + LOCAL_USER);
    req.onsuccess = () => resolve(req.result?.recipient_seq ?? "0"); req.onerror = () => reject(req.error);
  });
  const sequence = await new Promise((resolve, reject) => {
    const req = meta.get("supabase_sequence:" + SENDER);
    req.onsuccess = () => resolve(req.result?.incoming ?? "0"); req.onerror = () => reject(req.error);
  });
  const conversation = await new Promise((resolve, reject) => {
    const req = tx.objectStore("conversation").get(MESSAGE_ID);
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
  await transactionDone(tx); db.close();
  return { cursor: String(cursor), senderSequence: String(sequence), deliveryStatus: conversation?.delivery_status || null };
}

const message = {
  type: "delivered", seq: "1",
  body: { grant_id: GRANT_ID, message_id: MESSAGE_ID, created_at: Date.now() }
};
const payload = await encryptSupabaseMessage({
  sharedSecret: SECRET, senderId: SENDER, recipientId: LOCAL_USER, message
});
window.__inboxFixture = {
  recipient_id: LOCAL_USER, recipient_seq: "1", sender_id: SENDER,
  payload, created_at: CREATED_AT
};
const preserveState = new URLSearchParams(location.search).has("preserve");
if (!preserveState) await seed();

const tabs = [];
const events = [];
const realtimeControl = new BroadcastChannel("voicelink-ci-realtime-control");
realtimeControl.addEventListener("message", event => events.push({ tab: -1, ...event.data, at: Date.now() }));
function connectTab() {
  const worker = new SharedWorker("./sharedworker-inbox-runtime.test-worker.generated.mjs", {
    name: "voicelink-inbox-runtime-v1", type: "module"
  });
  const port = worker.port;
  const tab = { worker, port, connected: false };
  port.addEventListener("message", event => {
    const data = event.data || {};
    events.push({ tab: tabs.indexOf(tab), ...data, at: Date.now() });
    if (data.type === "READY") {
      port.postMessage({ type: "CONNECT", userId: LOCAL_USER, accessToken: TOKEN });
      // Reproduce the page's immediate INITIAL_SESSION callback racing CONNECT.
      port.postMessage({ type: "SESSION_UPDATE", accessToken: TOKEN_REFRESHED });
    } else if (data.type === "CONNECTED") {
      tab.connected = true;
    }
  });
  port.start();
  tabs.push(tab);
  return tab;
}
window.__harness = {
  connectTab,
  events,
  readState,
  processChat(tabIndex, requestId, record, message, keySlot) {
    tabs[tabIndex].port.postMessage({
      type: "PROCESS_CHAT_INBOX_EVENT", requestId, record, message, keySlot
    });
  },
  ack(tabIndex, requestId, result = true) {
    tabs[tabIndex].port.postMessage({ type: "PROCESS_RESULT", requestId, result });
  },
  updateSession(tabIndex) { tabs[tabIndex].port.postMessage({ type: "SESSION_UPDATE", accessToken: TOKEN_REFRESHED }); },
  simulateRealtimeReconnect(expectedToken) { realtimeControl.postMessage({ type: "RECONNECT", expectedToken }); },
  recover(tabIndex) { tabs[tabIndex].port.postMessage({ type: "RECOVER" }); },
  status(tabIndex) { tabs[tabIndex].port.postMessage({ type: "STATUS" }); },
  close(tabIndex) { tabs[tabIndex].port.postMessage({ type: "DISCONNECT" }); tabs[tabIndex].port.close(); },
  getTabState() { return tabs.map(tab => ({ connected: tab.connected })); }
};
window.__harnessReady = true;
document.querySelector("#status").textContent = "ready";
