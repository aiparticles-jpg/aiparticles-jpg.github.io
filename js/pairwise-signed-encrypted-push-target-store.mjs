import { initializeLocalStore } from "./local-store.js?v=100";

const DB_NAME = "voicelink-local-pairwise-v2";
const DB_VERSION = 2;
const USER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIGNED_ENCRYPTED_PUSH_TARGET_RE = /^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/;

async function openDatabase() {
  await initializeLocalStore();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open VoiceLink IndexedDB."));
    request.onblocked = () => reject(new Error("VoiceLink IndexedDB open is blocked."));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("VoiceLink IndexedDB transaction aborted."));
    tx.onerror = () => reject(tx.error || new Error("VoiceLink IndexedDB transaction failed."));
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("VoiceLink IndexedDB request failed."));
  });
}

async function signedEncryptedPushTargetKey(userId, subscriptionId) {
  if (typeof userId !== "string" || !USER_RE.test(userId)) throw new TypeError("A valid Supabase Auth user ID is required.");
  if (typeof subscriptionId !== "string" || !USER_RE.test(subscriptionId)) throw new TypeError("A valid OneSignal Subscription ID is required.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscriptionId.toLowerCase()));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return "signed_encrypted_push_target:" + userId.toLowerCase() + ":" + fingerprint;
}

export async function getPairwiseSignedEncryptedPushTarget(userId, subscriptionId) {
  const key = await signedEncryptedPushTargetKey(userId, subscriptionId);
  const db = await openDatabase();
  try {
    const tx = db.transaction("pairwise_meta", "readonly");
    const done = transactionDone(tx);
    const record = await requestValue(tx.objectStore("pairwise_meta").get(key));
    await done;
    return typeof record?.value === "string" && SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(record.value) ? record.value : null;
  } finally { db.close(); }
}

export async function setPairwiseSignedEncryptedPushTarget(userId, subscriptionId, signedEncryptedPushTarget) {
  const key = await signedEncryptedPushTargetKey(userId, subscriptionId);
  if (typeof signedEncryptedPushTarget !== "string" || !SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(signedEncryptedPushTarget)) {
    throw new TypeError("A valid signed encrypted push target is required.");
  }
  const db = await openDatabase();
  try {
    const tx = db.transaction("pairwise_meta", "readwrite");
    const done = transactionDone(tx);
    tx.objectStore("pairwise_meta").put({ key, value: signedEncryptedPushTarget, updated_at: Date.now() });
    await done;
    return signedEncryptedPushTarget;
  } finally { db.close(); }
}
