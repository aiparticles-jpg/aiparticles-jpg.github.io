import { partitionContactsForSupabaseMigration } from "./supabase-contact-migration.mjs";
import { isActiveInvitationGrant, resolveActiveInvitationGrant as resolveActiveInvitationGrantRecord } from "./supabase-grant-validation.mjs";
const DB_NAME = "voicelink-local";
const DB_VERSION = 11;
const HISTORY_LIMIT = 10;
const USER_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVITATION_ID_RE = /^(?:[A-Za-z0-9_-]{43}|[0-9a-f-]{36})$/i;

let databasePromise;

function openDatabase() {
  if (databasePromise) return databasePromise;

  let openingPromise;
  openingPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = event => {
      const db = request.result;
      const oldVersion = event.oldVersion;
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("contacts")) {
        db.createObjectStore("contacts", { keyPath: "user_id" });
      }
      if (!db.objectStoreNames.contains("history")) {
        const history = db.createObjectStore("history", { keyPath: "id" });
        history.createIndex("created_at", "created_at");
      }
      if (!db.objectStoreNames.contains("invitations")) db.createObjectStore("invitations", { keyPath: "id" });
      if (!db.objectStoreNames.contains("conversation")) {
        const conversation = db.createObjectStore("conversation", { keyPath: "id" });
        conversation.createIndex("contact_user_id", "contact_user_id");
      }
      if (!db.objectStoreNames.contains("supabase_outbox")) {
        const outbox = db.createObjectStore("supabase_outbox", { keyPath: "id" });
        outbox.createIndex("peer_id", "peer_id");
      }
      if (!db.objectStoreNames.contains("supabase_inbox_quarantine")) {
        const quarantine = db.createObjectStore("supabase_inbox_quarantine", { keyPath: "id" });
        quarantine.createIndex("sender_id", "sender_id");
        quarantine.createIndex("recipient_id", "recipient_id");
      }
      // Additive pairwise identity store. Legacy UUID-keyed stores are untouched.
      if (!db.objectStoreNames.contains("pairwise_contacts")) {
        const pairwise = db.createObjectStore("pairwise_contacts", { keyPath: "contact_surrogate" });
        pairwise.createIndex("updated_at", "updated_at");
      }
      // Pairwise-native data stores. Legacy UUID-keyed stores remain intact
      // until an explicit, server-authorized mapping migration has completed.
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
      if (!db.objectStoreNames.contains("pairwise_sequence")) {
        db.createObjectStore("pairwise_sequence", { keyPath: "contact_surrogate" });
      }
      if (!db.objectStoreNames.contains("pairwise_transport_sequence")) {
        db.createObjectStore("pairwise_transport_sequence", { keyPath: "contact_surrogate" });
      }
      if (!db.objectStoreNames.contains("pairwise_inbox_pending")) {
        const store = db.createObjectStore("pairwise_inbox_pending", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
      }
      let pairwiseQuarantine;
      if (!db.objectStoreNames.contains("pairwise_quarantine")) {
        pairwiseQuarantine = db.createObjectStore("pairwise_quarantine", { keyPath: "id" });
        pairwiseQuarantine.createIndex("contact_surrogate", "contact_surrogate");
      } else {
        pairwiseQuarantine = request.transaction.objectStore("pairwise_quarantine");
      }
      if (pairwiseQuarantine.indexNames.contains("recipient_seq")) {
        pairwiseQuarantine.deleteIndex("recipient_seq");
      }
      if (!pairwiseQuarantine.indexNames.contains("inbox_seq")) {
        pairwiseQuarantine.createIndex("inbox_seq", "inbox_seq");
      }
      // Rename the local diagnostic field with the server Inbox sequence.
      const quarantineCursor = pairwiseQuarantine.openCursor();
      quarantineCursor.onsuccess = () => {
        const cursor = quarantineCursor.result;
        if (!cursor) return;
        const record = cursor.value;
        if (record.recipient_seq !== undefined && record.inbox_seq === undefined) {
          record.inbox_seq = record.recipient_seq;
          delete record.recipient_seq;
          cursor.update(record);
        }
        cursor.continue();
      };
      if (!db.objectStoreNames.contains("pairwise_pending_call_cancel")) {
        const store = db.createObjectStore("pairwise_pending_call_cancel", { keyPath: "id" });
        store.createIndex("contact_surrogate", "contact_surrogate");
        store.createIndex("valid_until", "valid_until");
      }
      if (!db.objectStoreNames.contains("pairwise_meta")) {
        db.createObjectStore("pairwise_meta", { keyPath: "key" });
      }

      // Version 10 is the coordinated transport cutover. The server migration
      // deletes test Inbox rows and counters, so local transport cursors and
      // pending Inbox rows must restart in the new sequence domain as well.
      // Conversation sequence/history, contacts, identities and keys remain intact.
      // Version 11 intentionally resets local contact identity and contact data.
      // Issued invitation records are preserved so owners can recover the original
      // E2EE secret by matching its SHA-256 hash with the server's pair record.
      if (oldVersion < 11) {
        for (const name of [
          "contacts", "history", "conversation", "supabase_outbox", "supabase_inbox_quarantine",
          "pairwise_contacts", "pairwise_conversation", "pairwise_call_history", "pairwise_outbox",
          "pairwise_sequence", "pairwise_transport_sequence", "pairwise_inbox_pending",
          "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_meta"
        ]) {
          if (db.objectStoreNames.contains(name)) request.transaction.objectStore(name).clear();
        }
      }

      if (oldVersion < 10) {
        request.transaction.objectStore("pairwise_transport_sequence").clear();
        request.transaction.objectStore("pairwise_inbox_pending").clear();
        request.transaction.objectStore("pairwise_meta").delete("pairwise_v3_inbox_cursor");

        const outboxCursor = request.transaction.objectStore("pairwise_outbox").openCursor();
        outboxCursor.onsuccess = () => {
          const cursor = outboxCursor.result;
          if (!cursor) return;
          const record = cursor.value;
          if (record.sender_seq !== undefined || record.payload !== undefined) {
            const canReencrypt = !!record.body && typeof record.body === "object" && !Array.isArray(record.body);
            delete record.sender_seq;
            delete record.payload;
            delete record.key_metadata;
            record.status = canReencrypt ? "preparing" : "legacy_requires_reencrypt";
            record.updated_at = Date.now();
            cursor.update(record);
          }
          cursor.continue();
        };
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // A browser may close an idle connection (or another tab may request
      // a schema upgrade). Never keep a closed connection in the shared cache.
      const invalidateConnection = () => {
        if (databasePromise === openingPromise) databasePromise = null;
      };
      db.onclose = invalidateConnection;
      db.onversionchange = () => {
        db.close();
        invalidateConnection();
      };
      resolve(db);
    };
    request.onerror = () => {
      if (databasePromise === openingPromise) databasePromise = null;
      reject(request.error || new Error("Could not open local storage."));
    };
    request.onblocked = () => {
      if (databasePromise === openingPromise) databasePromise = null;
      reject(new Error("Local storage upgrade is blocked by another open tab."));
    };
  });

  databasePromise = openingPromise;
  return openingPromise;
}

async function openTransaction(storeNames, mode) {
  // A close/versionchange can land between awaiting openDatabase() and
  // creating the transaction. Retry once with a fresh connection.
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await openDatabase();
    try {
      return db.transaction(storeNames, mode);
    } catch (error) {
      if (error?.name !== "InvalidStateError") throw error;
      lastError = error;
      databasePromise = null;
    }
  }
  throw lastError || new Error("IndexedDB connection is unavailable.");
}


export async function createIssuedInvitation({ id, secret, created_at = Date.now(), max_activations = 1, local_contact_name = "" }) {
  if (typeof id !== "string" || !INVITATION_ID_RE.test(id) ||
      typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
      !Number.isFinite(Number(created_at)) || !Number.isInteger(max_activations) || max_activations < 1 ||
      typeof local_contact_name !== "string") {
    throw new TypeError("A valid invitation ID, 256-bit secret, creation time, activation limit, and local contact name are required.");
  }
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("invitations").add({
    id, secret, created_at: Number(created_at), max_activations,
    local_contact_name: local_contact_name.trim().slice(0, 60),
    activations: [], revoked: false
  });
  await done;
}

export async function updateIssuedInvitationLocalName(invitationId, localContactName = "") {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId) ||
      typeof localContactName !== "string") {
    throw new TypeError("A valid invitation ID and local contact name are required.");
  }
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("invitations");
  const invitation = await requestValue(store.get(invitationId));
  if (!invitation) {
    tx.abort();
    try { await done; } catch {}
    return null;
  }
  if (localContactName.trim()) invitation.local_contact_name = localContactName.trim().slice(0, 60);
   else delete invitation.local_contact_name;
  store.put(invitation);
  await done;
  return invitation;
}

export async function getIssuedInvitation(invitationId) {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId)) return null;
  const tx = await openTransaction("invitations", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("invitations").get(invitationId));
  await done;
  return record || null;
}

export async function deleteUnusedIssuedInvitation(invitationId) {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId)) return false;
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("invitations");
  const invitation = await requestValue(store.get(invitationId));
  if (invitation && !(Array.isArray(invitation.activations) && invitation.activations.length)) {
    store.delete(invitationId);
  }
  await done;
  return !!invitation && !(Array.isArray(invitation.activations) && invitation.activations.length);
}

export async function listIssuedInvitations() {
  const tx = await openTransaction("invitations", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("invitations").getAll());
  await done;
  return Array.isArray(records) ? records : [];
}

export async function saveIssuedPairwiseInvitation(invitationId) {
  if (typeof invitationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitationId)) {
    throw new TypeError("A 256-bit pairwise invitation ID is required.");
  }
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("invitations");
  const key = "pairwise:" + invitationId;
  const existing = await requestValue(store.get(key));
  store.put({ ...(existing || {}), id: key, invitation_id: invitationId, kind: "pairwise", created_at: existing?.created_at || Date.now() });
  await done;
  return invitationId;
}

export async function listIssuedPairwiseInvitations() {
  const records = await listIssuedInvitations();
  return records.filter(record => record?.kind === "pairwise" && typeof record.invitation_id === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(record.invitation_id));
}

export async function consumeIssuedInvitation({ invitationId, userId, requestId }) {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId) ||
      typeof userId !== "string" || !USER_ID_UUID_RE.test(userId) ||
      typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) return { accepted: false, reason: "invalid" };
  const tx = await openTransaction("invitations", "readwrite");
  return new Promise((resolve, reject) => {
    const store = tx.objectStore("invitations");
    let result = { accepted: false, reason: "unknown" };
    const get = store.get(invitationId);
    get.onsuccess = () => {
      const invitation = get.result;
      if (!invitation) { result = { accepted: false, reason: "unknown" }; return; }
      if (invitation.revoked) { result = { accepted: false, reason: "revoked" }; return; }
      const activations = Array.isArray(invitation.activations) ? invitation.activations : [];
      const existing = activations.find(item => item.user_id === userId);
      if (existing) { result = { accepted: true, duplicate: true, activation: existing, created_at: Number(invitation.created_at) }; return; }
      if (activations.length >= Number(invitation.max_activations || 1)) { result = { accepted: false, reason: "used" }; return; }
      const activation = { user_id: userId, request_id: requestId, activated_at: Date.now(), status: "pending" };
      invitation.activations = [...activations, activation];
      store.put(invitation);
      result = { accepted: true, duplicate: false, activation, created_at: Number(invitation.created_at) };
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error || new Error("Invitation activation transaction aborted."));
    tx.onerror = () => reject(tx.error || new Error("Invitation activation transaction failed."));
  });
}

export async function hasActiveInvitationGrant(invitationId, userId) {
  if (typeof invitationId !== "string" || typeof userId !== "string") return false;
  const tx = await openTransaction("invitations", "readonly");
  const done = transactionDone(tx);
  const invitation = await requestValue(tx.objectStore("invitations").get(invitationId));
  await done;
  return isActiveInvitationGrant(invitation, userId);
}

export async function resolveActiveInvitationGrantForUser(userId, claimedId = null) {
  if (typeof userId !== "string" || !USER_ID_UUID_RE.test(userId)) {
    return { ok: false, code: "SENDER_NOT_ACTIVATED" };
  }
  const tx = await openTransaction("invitations", "readonly");
  const done = transactionDone(tx);
  const invitations = await requestValue(tx.objectStore("invitations").getAll());
  await done;
  return resolveActiveInvitationGrantRecord(invitations, userId, claimedId);
}

export async function getNtfyCursor(userId) {
  if (typeof userId !== "string" || !/^[a-f0-9]{64}$/.test(userId)) {
    throw new TypeError("A valid local identity is required for the ntfy cursor.");
  }
  const tx = await openTransaction("meta", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("meta").get("ntfy_cursor:" + userId));
  await done;
  return typeof record?.value === "string" ? record.value : null;
}

export async function saveNtfyCursor(userId, messageId) {
  if (typeof userId !== "string" || !/^[a-f0-9]{64}$/.test(userId) ||
      typeof messageId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(messageId)) {
    throw new TypeError("A valid local identity and ntfy message ID are required.");
  }
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("meta").put({ key: "ntfy_cursor:" + userId, value: messageId, updated_at: Date.now() });
  await done;
  return messageId;
}

export async function saveMyInvitation(url) {
  if (typeof url !== "string" || !url.startsWith("https://")) {
    throw new TypeError("A valid HTTPS invitation URL is required.");
  }
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("meta").put({
    key: "my_invitation",
    value: { url, updated_at: new Date().toISOString() }
  });
  await done;
}

export async function getMyInvitation() {
  const tx = await openTransaction("meta", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("meta").get("my_invitation"));
  await done;
  return record?.value?.url || "";
}

export async function clearMyInvitation(expectedUrl = "") {
  if (typeof expectedUrl !== "string") throw new TypeError("Expected invitation URL must be a string.");
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  const record = await requestValue(store.get("my_invitation"));
  const matches = !expectedUrl || record?.value?.url === expectedUrl;
  if (matches && record) store.delete("my_invitation");
  await done;
  return !!(matches && record);
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted."));
    transaction.onerror = event => {
      const error = transaction.error || event?.target?.error;
      reject(new Error("IndexedDB transaction failed" +
        (error ? ": " + String(error.name || "Error") + " " + String(error.message || "") : ".")));
    };
  });
}

/**
 * Atomically move old client-generated contact IDs to Supabase Auth UUIDs.
 * Existing E2EE keys, activation grants, conversations and call history remain.
 */
export async function migrateContactsToSupabaseIdentity(currentUserId) {
  if (typeof currentUserId !== "string" || !USER_ID_UUID_RE.test(currentUserId)) {
    throw new TypeError("A valid current Supabase Auth UUID is required for local identity migration.");
  }
  const tx = await openTransaction(["contacts", "invitations", "conversation", "history", "meta"], "readwrite");
  const done = transactionDone(tx);
  const contactsStore = tx.objectStore("contacts");
  const invitationsStore = tx.objectStore("invitations");
  const conversationStore = tx.objectStore("conversation");
  const historyStore = tx.objectStore("history");
  const metaStore = tx.objectStore("meta");
  const [contacts, invitations, conversations, history] = await Promise.all([
    requestValue(contactsStore.getAll()),
    requestValue(invitationsStore.getAll()),
    requestValue(conversationStore.getAll()),
    requestValue(historyStore.getAll())
  ]);
  const idMap = new Map();
  const migrated = [];
  const { migratable: candidates, unresolved } = partitionContactsForSupabaseMigration(contacts);
  for (const candidate of candidates) {
    const { contact, oldId, newId, currentKey } = candidate;
    if (oldId !== newId) idMap.set(oldId, newId);
    const grantId = contact.grant_id ||
      (typeof contact.invitation_id === "string" ? contact.invitation_id : currentKey);
    const record = { ...contact, user_id: newId, invitation_id: currentKey, grant_id: grantId,
      shared_secret_created_at: Number(contact.shared_secret_created_at) || Date.now() };
    delete record.supabase_user_id;
    delete record.supabase_invitation_id;
    delete record.invitation_secret;
    migrated.push({ oldId, newId, record });
  }
  for (const item of migrated) {
    if (item.oldId !== item.newId) contactsStore.delete(item.oldId);
    const duplicate = item.oldId !== item.newId ? contacts.find(c => c.user_id === item.newId) : null;
    contactsStore.put(duplicate ? { ...item.record, ...duplicate, user_id: item.newId,
      invitation_id: item.record.invitation_id, grant_id: item.record.grant_id } : item.record);
  }
  for (const invitation of invitations) {
    let changed = false;
    if (Array.isArray(invitation.activations)) {
      invitation.activations = invitation.activations.map(activation => {
        const mapped = idMap.get(activation.user_id);
        if (!mapped) return activation;
        changed = true;
        return { ...activation, user_id: mapped };
      });
    }
    if (changed) invitationsStore.put(invitation);
  }
  for (const event of conversations) {
    const mapped = idMap.get(event.contact_user_id);
    if (mapped) conversationStore.put({ ...event, contact_user_id: mapped });
  }
  for (const entry of history) {
    const mapped = idMap.get(entry.contact_user_id);
    if (mapped) historyStore.put({ ...entry, contact_user_id: mapped });
  }
  const metaKeys = await requestValue(metaStore.getAllKeys());
  for (const key of metaKeys) {
    if (key === "identity" || key === "legacy_public_key_shared_secret_v3" ||
        (typeof key === "string" && key.startsWith("ntfy_cursor:"))) metaStore.delete(key);
  }
  await done;
  return {
    migrated_contacts: migrated.filter(item => item.oldId !== item.newId).length,
    total_contacts: contacts.length,
    unresolved_contacts: unresolved.map(({ contact, reason }) => ({
      name: String(contact?.name || "без имени"),
      reason
    }))
  };
}

const PAIRWISE_SURROGATE_RE = /^[0-9a-f]{16}$/;
const PAIRWISE_PERMISSION_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;
const PAIRWISE_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export async function savePairwiseContact(contact) {
  if (!contact || typeof contact !== "object" || Array.isArray(contact)) throw new TypeError("A pairwise contact object is required.");
  const allowedKeys = new Set(["contact_surrogate", "display_name", "permission_ciphertext", "shared_secret", "local_is_canonical_a", "invitation_key_hash"]);
  if (Object.keys(contact).some(key => !allowedKeys.has(key)) ||
      typeof contact.contact_surrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contact.contact_surrogate)) {
    throw new TypeError("A pairwise contact requires a 64-bit contact surrogate.");
  }
  if (contact.display_name !== undefined && contact.display_name !== null &&
      (typeof contact.display_name !== "string" || contact.display_name.length > 40 ||
       contact.display_name.trim() !== contact.display_name || /[\u0000-\u001f\u007f]/.test(contact.display_name))) {
    throw new TypeError("Pairwise display name is invalid.");
  }
  if (contact.permission_ciphertext !== undefined && contact.permission_ciphertext !== null &&
      (typeof contact.permission_ciphertext !== "string" || !PAIRWISE_PERMISSION_RE.test(contact.permission_ciphertext))) {
    throw new TypeError("Encrypted directional push permission is invalid.");
  }

  if (contact.shared_secret !== undefined && contact.shared_secret !== null &&
      (typeof contact.shared_secret !== "string" || !PAIRWISE_SECRET_RE.test(contact.shared_secret))) {
    throw new TypeError("Pairwise shared secret must be a 256-bit Base64URL value.");
  }

  if (contact.local_is_canonical_a !== undefined && typeof contact.local_is_canonical_a !== "boolean") {
    throw new TypeError("Pairwise canonical role must be boolean.");
  }
  if (contact.invitation_key_hash !== undefined && contact.invitation_key_hash !== null &&
      (typeof contact.invitation_key_hash !== "string" || !/^[0-9a-f]{64}$/.test(contact.invitation_key_hash))) {
    throw new TypeError("Pairwise invitation key hash must be a 256-bit SHA-256 value.");
  }
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(store.get(contact.contact_surrogate));
  const record = { contact_surrogate: contact.contact_surrogate,
    created_at: existing?.created_at || new Date().toISOString(), updated_at: new Date().toISOString(),
    ...(existing?.last_interaction_at ? { last_interaction_at: existing.last_interaction_at } : {}) };
  const displayName = contact.display_name === undefined ? existing?.display_name : (contact.display_name || undefined);
  const permission = contact.permission_ciphertext === undefined ? existing?.permission_ciphertext : (contact.permission_ciphertext || undefined);
  const sharedSecret = contact.shared_secret === undefined ? existing?.shared_secret : (contact.shared_secret || undefined);
  const canonicalRole = contact.local_is_canonical_a === undefined ? existing?.local_is_canonical_a : contact.local_is_canonical_a;
  if (displayName) record.display_name = displayName;
  if (permission) record.permission_ciphertext = permission;
  if (sharedSecret) record.shared_secret = sharedSecret;
  if (canonicalRole !== undefined) record.local_is_canonical_a = canonicalRole;
  const invitationKeyHash = contact.invitation_key_hash === undefined ? existing?.invitation_key_hash : contact.invitation_key_hash;
  if (invitationKeyHash) record.invitation_key_hash = invitationKeyHash;
  if (existing && Object.prototype.hasOwnProperty.call(existing, "push_bootstrap_sent_at")) record.push_bootstrap_sent_at = existing.push_bootstrap_sent_at;
  store.put(record);
  await done;
  return record;
}

export async function getPairwiseContact(contactSurrogate) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate)) return null;
  const tx = await openTransaction("pairwise_contacts", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("pairwise_contacts").get(contactSurrogate));
  await done;
  return record || null;
}

export async function listPairwiseContacts() {
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const records = await requestValue(store.getAll());
  for (const record of records) {
    if (Object.prototype.hasOwnProperty.call(record, "invitation_key_hash") || Object.prototype.hasOwnProperty.call(record, "conversation_context")) {
      delete record.invitation_key_hash;
      delete record.conversation_context;
      store.put(record);
    }
  }
  await done;
  return records.sort((a, b) => String(a.display_name || "").localeCompare(String(b.display_name || "")));
}

export async function touchPairwiseContactActivity(contactSurrogate, timestamp = new Date().toISOString()) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate) ||
      typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    throw new TypeError("A valid pairwise contact and activity timestamp are required.");
  }
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const contact = await requestValue(store.get(contactSurrogate));
  if (!contact) {
    tx.abort();
    try { await done; } catch {}
    return null;
  }
  const activity = new Date(timestamp).toISOString();
  if (!contact.last_interaction_at || Date.parse(activity) > Date.parse(contact.last_interaction_at)) {
    contact.last_interaction_at = activity;
    contact.updated_at = new Date().toISOString();
    store.put(contact);
  }
  await done;
  return contact;
}

export async function markPairwisePushBootstrapSent(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(store.get(contact));
  if (!existing) { tx.abort(); try { await done; } catch {} return null; }
  const updated = { ...existing, push_bootstrap_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  store.put(updated);
  await done;
  return updated;
}

export async function savePairwisePushPermission(contactSurrogate, permissionCiphertext) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate) ||
      typeof permissionCiphertext !== "string" || !PAIRWISE_PERMISSION_RE.test(permissionCiphertext)) {
    throw new TypeError("A valid pairwise contact surrogate and encrypted push permission are required.");
  }
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(store.get(contactSurrogate));
  if (!existing) { tx.abort(); try { await done; } catch {} return null; }
  const updated = { ...existing, permission_ciphertext: permissionCiphertext, updated_at: new Date().toISOString() };
  store.put(updated);
  await done;
  return updated;
}

export async function deletePairwiseContact(contactSurrogate) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate)) return false;
  const stores = ["pairwise_contacts", "pairwise_conversation", "pairwise_call_history",
    "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence",
    "pairwise_inbox_pending", "pairwise_quarantine",
    "pairwise_pending_call_cancel", "pairwise_meta"];
  const tx = await openTransaction(stores, "readwrite");
  const done = transactionDone(tx);
  const contactStore = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(contactStore.get(contactSurrogate));
  if (existing) contactStore.delete(contactSurrogate);
  for (const storeName of ["pairwise_conversation", "pairwise_call_history", "pairwise_outbox",
    "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel"]) {
    const store = tx.objectStore(storeName);
    const keys = await requestValue(store.index("contact_surrogate").getAllKeys(IDBKeyRange.only(contactSurrogate)));
    for (const key of keys) store.delete(key);
  }
  tx.objectStore("pairwise_sequence").delete(contactSurrogate);
  tx.objectStore("pairwise_transport_sequence").delete(contactSurrogate);
  tx.objectStore("pairwise_meta").delete("call_state:" + contactSurrogate);
  await done;
  return !!existing;
}
function validatePairwiseSurrogate(value) {
  if (typeof value !== "string" || !PAIRWISE_SURROGATE_RE.test(value)) {
    throw new TypeError("A valid pairwise contact surrogate is required.");
  }
  return value;
}
function validatePairwiseSequence(value, allowZero = true, allowMinusOne = false) {
  const sequence = String(value);
  const pattern = allowMinusOne
    ? /^(-1|0|[1-9][0-9]{0,19})$/
    : allowZero ? /^(0|[1-9][0-9]{0,19})$/ : /^[1-9][0-9]{0,19}$/;
  if (!pattern.test(sequence) ||
      (sequence !== "-1" && BigInt(sequence) > 18446744073709551615n)) {
    throw new TypeError("Invalid pairwise uint64 sequence.");
  }
  return sequence;
}
const PAIRWISE_FORBIDDEN_FIELDS = new Set([
  "user_id", "peer_id", "sender_id", "recipient_id", "contact_user_id",
  "from", "to", "subscription_id", "push_subscription_id", "recipient_subscription_id"
]);
function validatePairwiseJsonObject(value, label = "pairwise body") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("A JSON object is required for " + label + ".");
  }
  const seen = new WeakSet();
  const visit = item => {
    if (!item || typeof item !== "object") return;
    if (seen.has(item)) throw new TypeError("Pairwise data must be acyclic JSON.");
    seen.add(item);
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
    } else {
      for (const [key, child] of Object.entries(item)) {
        if (PAIRWISE_FORBIDDEN_FIELDS.has(key.toLowerCase())) {
          throw new TypeError("Pairwise data cannot contain legacy UUID-routing fields.");
        }
        visit(child);
      }
    }
    seen.delete(item);
  };
  visit(value);
  return JSON.parse(JSON.stringify(value));
}

export async function addPairwiseConversationEvent(event) {
  const contact = validatePairwiseSurrogate(event?.contact_surrogate);
  if (!event || typeof event.id !== "string" || !event.id ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(event.type) ||
      !["incoming", "outgoing", "system"].includes(event.direction) ||
      !Number.isFinite(Date.parse(event.created_at))) {
    throw new TypeError("A pairwise conversation event requires an id, type, direction and timestamp.");
  }
  const text = event.type === "text" ? String(event.text || "").trim() : "";
  if (event.type === "text" && (!text || text.length > 2000)) {
    throw new TypeError("A pairwise text message must contain between 1 and 2000 characters.");
  }
  const record = {
    id: event.id, contact_surrogate: contact, type: event.type,
    direction: event.direction, text,
    created_at: new Date(event.created_at).toISOString(),
    ...(event.type === "text" && event.direction === "outgoing"
      ? { delivery_status: ["sending", "sent", "delivered"].includes(event.delivery_status) ? event.delivery_status : "sent" }
      : {})
  };
  const tx = await openTransaction("pairwise_conversation", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_conversation");
  const request = store.index("contact_surrogate").getAll(contact);
  request.onsuccess = () => {
    const records = request.result.filter(item => item.id !== record.id);
    records.push(record);
    records.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const retained = records.slice(-100);
    const retainedIds = new Set(retained.map(item => item.id));
    for (const old of request.result) if (!retainedIds.has(old.id)) store.delete(old.id);
    if (retainedIds.has(record.id)) store.put(record);
  };
  await done;
  return record;
}

export async function listPairwiseConversationEvents(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_conversation", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_conversation").index("contact_surrogate").getAll(contact));
  await done;
  return records.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(-100);
}

export async function updatePairwiseConversationDeliveryStatus(contactSurrogate, messageId, status, updatedAt = new Date().toISOString()) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof messageId !== "string" || !messageId || !["sent", "delivered"].includes(status) ||
      !Number.isFinite(Date.parse(updatedAt))) throw new TypeError("Invalid pairwise delivery status update.");
  const tx = await openTransaction("pairwise_conversation", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_conversation");
  const record = await requestValue(store.get(messageId));
  if (record && record.contact_surrogate === contact && record.type === "text" && record.direction === "outgoing") {
    if (status === "delivered" || record.delivery_status !== "delivered") {
      record.delivery_status = status;
      record[status === "delivered" ? "delivered_at" : "sent_at"] = new Date(updatedAt).toISOString();
      store.put(record);
    }
  }
  await done;
  return !!record && record.contact_surrogate === contact;
}

export async function addPairwiseCallHistoryEntry(entry) {
  if (!entry || !entry.outcome || !Number.isFinite(Date.parse(entry.created_at))) {
    throw new TypeError("A pairwise call-history entry requires an outcome and valid timestamp.");
  }
  const contact = entry.contact_surrogate == null ? null : validatePairwiseSurrogate(entry.contact_surrogate);
  const record = {
    id: entry.id || crypto.randomUUID(),
    contact_surrogate: contact,
    contact_name: String(entry.contact_name || "Unknown contact"),
    outcome: String(entry.outcome),
    created_at: new Date(entry.created_at).toISOString()
  };
  const tx = await openTransaction("pairwise_call_history", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_call_history");
  const getAll = store.getAll();
  getAll.onsuccess = () => {
    const records = [...getAll.result.filter(item => item.id !== record.id), record]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const retained = records.slice(0, HISTORY_LIMIT);
    const retainedIds = new Set(retained.map(item => item.id));
    if (retainedIds.has(record.id)) store.put(record);
    for (const old of records) if (!retainedIds.has(old.id)) store.delete(old.id);
  };
  await done;
  return record;
}

export async function listPairwiseCallHistory() {
  const tx = await openTransaction("pairwise_call_history", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_call_history").getAll());
  await done;
  return records.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, HISTORY_LIMIT);
}

export async function getPairwiseSequenceState(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_sequence", "readonly");
  const done = transactionDone(tx);
  const state = await requestValue(tx.objectStore("pairwise_sequence").get(contact));
  await done;
  return {
    outgoing: validatePairwiseSequence(state?.outgoing ?? "0"),
    incoming: validatePairwiseSequence(state?.incoming ?? "0"),
    handled_out_of_order: Array.isArray(state?.handled_out_of_order)
      ? state.handled_out_of_order.map(value => validatePairwiseSequence(value, false)) : []
  };
}

export async function allocatePairwiseOutgoingSequence(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_sequence", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_sequence");
  let allocated = null;
  const request = store.get(contact);
  request.onsuccess = () => {
    const state = request.result || { contact_surrogate: contact, outgoing: "0", incoming: "0" };
    const current = BigInt(validatePairwiseSequence(state.outgoing ?? "0"));
    if (current >= 18446744073709551615n) { tx.abort(); return; }
    allocated = (current + 1n).toString();
    state.outgoing = allocated;
    state.incoming = validatePairwiseSequence(state.incoming ?? "0");
    state.updated_at = Date.now();
    store.put(state);
  };
  await done;
  if (allocated === null) throw new Error("Could not reserve a pairwise outgoing sequence.");
  return allocated;
}

export async function ensurePairwiseOutgoingSequence(contactSurrogate, minimumValue) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const minimum = validatePairwiseSequence(minimumValue, false);
  const tx = await openTransaction("pairwise_sequence", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_sequence");
  const request = store.get(contact);
  request.onsuccess = () => {
    const state = request.result || { contact_surrogate: contact, outgoing: "0", incoming: "0" };
    if (BigInt(validatePairwiseSequence(state.outgoing ?? "0")) < BigInt(minimum)) state.outgoing = minimum;
    state.incoming = validatePairwiseSequence(state.incoming ?? "0");
    state.updated_at = Date.now();
    store.put(state);
  };
  await done;
  return minimum;
}

export async function advancePairwiseIncomingSequence(contactSurrogate, sequenceValue) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const sequence = validatePairwiseSequence(sequenceValue, false);
  const tx = await openTransaction("pairwise_sequence", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_sequence");
  const request = store.get(contact);
  let advanced = false;
  request.onsuccess = () => {
    const state = request.result || { contact_surrogate: contact, outgoing: "0", incoming: "0", handled_out_of_order: [] };
    let incoming = BigInt(validatePairwiseSequence(state.incoming ?? "0"));
    const value = BigInt(sequence);
    if (value <= incoming) return;
    const handled = new Set((Array.isArray(state.handled_out_of_order) ? state.handled_out_of_order : [])
      .map(item => validatePairwiseSequence(item, false)));
    if (value > incoming + 1n) {
      handled.add(sequence);
    } else {
      incoming = value;
      while (handled.has((incoming + 1n).toString())) {
        handled.delete((incoming + 1n).toString());
        incoming += 1n;
      }
      advanced = true;
    }
    state.incoming = incoming.toString();
    state.handled_out_of_order = [...handled].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
    state.updated_at = Date.now();
    store.put(state);
  };
  await done;
  return advanced;
}

function randomPairwiseUint24() {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return String(bytes[0] * 65536 + bytes[1] * 256 + bytes[2]);
}

/** Atomically reserve the unchanged inner message sequence and a separate
 * per-contact outgoing transport sender_seq with the durable outbox record. */
export async function enqueuePairwiseOutboxMessage(contactSurrogate, type, body, dedupeKey = null) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof type !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(type) ||
      (dedupeKey !== null && (typeof dedupeKey !== "string" || !dedupeKey || dedupeKey.length > 256))) {
    throw new TypeError("Invalid pairwise outbox message type or dedupe key.");
  }
  const bodyCopy = validatePairwiseJsonObject(body, "pairwise outbox body");
  const tx = await openTransaction(["pairwise_sequence", "pairwise_transport_sequence", "pairwise_outbox"], "readwrite");
  const done = transactionDone(tx);
  const sequences = tx.objectStore("pairwise_sequence");
  const transport = tx.objectStore("pairwise_transport_sequence");
  const outbox = tx.objectStore("pairwise_outbox");
  let queued = null;
  const existingRequest = outbox.index("contact_surrogate").getAll(contact);
  existingRequest.onsuccess = () => {
    const existing = existingRequest.result || [];
    const duplicate = dedupeKey ? existing.find(item => item.dedupe_key === dedupeKey) : null;
    if (duplicate) { queued = duplicate; return; }
    const request = sequences.get(contact);
    request.onsuccess = () => {
      const state = request.result || { contact_surrogate: contact, outgoing: "0", incoming: "0" };
      const current = BigInt(validatePairwiseSequence(state.outgoing ?? "0"));
      if (current >= 18446744073709551615n) { tx.abort(); return; }
      const sequence = (current + 1n).toString();
      const transportRequest = transport.get(contact);
      transportRequest.onsuccess = () => {
        const transportState = transportRequest.result || { contact_surrogate: contact };
        const previousSenderSeq = transportState.outgoing_sender_seq;
        const senderSeq = previousSenderSeq == null
          ? randomPairwiseUint24()
          : (BigInt(validatePairwiseSequence(previousSenderSeq, true)) + 1n).toString();
        if (BigInt(senderSeq) > 9223372036854775807n) { tx.abort(); return; }
        state.outgoing = sequence;
        state.incoming = validatePairwiseSequence(state.incoming ?? "0");
        state.updated_at = Date.now();
        sequences.put(state);
        transportState.outgoing_sender_seq = senderSeq;
        transportState.updated_at = Date.now();
        transport.put(transportState);
        const id = contact + ":" + sequence;
        queued = { id, contact_surrogate: contact, sequence, sender_seq: senderSeq, type, body: bodyCopy,
          ...(type === "text" && typeof bodyCopy.message_id === "string" ? { message_id: bodyCopy.message_id } : {}),
          status: "preparing", created_at: Date.now(), ...(dedupeKey ? { dedupe_key: dedupeKey } : {}) };
        outbox.add(queued);
      };
    };
  };
  await done;
  if (!queued) throw new Error("Could not reserve and persist pairwise outgoing message.");
  return queued;
}

/** Assign a transport number to an older preparing Outbox item that still
 * has plaintext body. The number and Outbox update commit atomically. */
export async function ensurePairwiseOutboxTransportSequence(messageId) {
  if (typeof messageId !== "string" || !messageId) throw new TypeError("A pairwise Outbox message ID is required.");
  const tx = await openTransaction(["pairwise_outbox", "pairwise_transport_sequence"], "readwrite");
  const done = transactionDone(tx);
  const outbox = tx.objectStore("pairwise_outbox");
  const transport = tx.objectStore("pairwise_transport_sequence");
  let result = null;
  const messageRequest = outbox.get(messageId);
  messageRequest.onsuccess = () => {
    const record = messageRequest.result;
    if (!record) { tx.abort(); return; }
    if (record.sender_seq != null) { result = record; return; }
    if (record.status !== "preparing" || !record.body || typeof record.body !== "object") {
      record.status = "legacy_requires_reencrypt";
      record.updated_at = Date.now();
      outbox.put(record);
      result = record;
      return;
    }
    const stateRequest = transport.get(record.contact_surrogate);
    stateRequest.onsuccess = () => {
      const state = stateRequest.result || { contact_surrogate: record.contact_surrogate };
      const senderSeq = state.outgoing_sender_seq == null ? randomPairwiseUint24()
        : (BigInt(validatePairwiseSequence(state.outgoing_sender_seq, true)) + 1n).toString();
      if (BigInt(senderSeq) > 9223372036854775807n) { tx.abort(); return; }
      state.outgoing_sender_seq = senderSeq;
      state.updated_at = Date.now();
      transport.put(state);
      record.sender_seq = senderSeq;
      record.updated_at = Date.now();
      outbox.put(record);
      result = record;
    };
  };
  await done;
  if (!result) throw new Error("Could not assign a transport sequence to the pairwise Outbox item.");
  return result;
}

export async function listPairwiseOutboxMessages(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_outbox", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_outbox").index("contact_surrogate").getAll(contact));
  await done;
  return records.sort((a, b) => BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0);
}

export async function savePairwiseOutboxEnvelope(messageId, payload, keyMetadata = {}) {
  if (typeof messageId !== "string" || !payload || typeof payload !== "object" ||
      Array.isArray(payload) || payload.v !== 2 || typeof payload.data !== "string" ||
      !/^[A-Za-z0-9_-]+$/.test(payload.data)) {
    throw new TypeError("A valid pairwise v2 encrypted envelope is required.");
  }
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record) { tx.abort(); try { await done; } catch {} throw new Error("Pairwise outbox reservation no longer exists."); }
  record.payload = payload;
  if (typeof keyMetadata.keyFingerprint === "string" && /^[0-9a-f]{16}$/.test(keyMetadata.keyFingerprint)) {
    record.key_fingerprint = keyMetadata.keyFingerprint;
    record.key_slot = typeof keyMetadata.keySlot === "string" ? keyMetadata.keySlot : "unknown";
  }
  delete record.body;
  record.status = "pending";
  record.encrypted_at = Date.now();
  store.put(record);
  await done;
  return record;
}

export async function deletePairwiseOutboxMessage(messageId) {
  if (typeof messageId !== "string" || !messageId) return false;
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const exists = await requestValue(store.getKey(messageId));
  if (exists !== undefined) store.delete(messageId);
  await done;
  return exists !== undefined;
}

/** Read directional transport cursors; these are independent of message.seq. */
export async function getPairwiseTransportSequenceState(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_transport_sequence", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("pairwise_transport_sequence").get(contact));
  await done;
  return {
    outgoing_sender_seq: record?.outgoing_sender_seq == null ? null : validatePairwiseSequence(record.outgoing_sender_seq, true),
    incoming_sender_seq: record?.incoming_sender_seq == null ? null : validatePairwiseSequence(record.incoming_sender_seq, true)
  };
}

/** Persist a decrypted Inbox row before advancing the global Inbox cursor. */
export async function persistPairwiseInboxPending(row) {
  const contact = validatePairwiseSurrogate(row?.sender_surrogate);
  const inboxSeq = validatePairwiseSequence(row?.inbox_seq, true);
  const senderSeq = validatePairwiseSequence(row?.sender_seq, true);
  if (!row || row.message_id == null || !row.payload || typeof row.payload !== "object" ||
      Array.isArray(row.payload) || row.payload.v !== 2 || typeof row.payload.data !== "string" ||
      !Number.isFinite(Date.parse(row.created_at))) {
    throw new TypeError("A complete encrypted pairwise Inbox row is required.");
  }
  const tx = await openTransaction("pairwise_inbox_pending", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_inbox_pending");
  const id = inboxSeq;
  const existing = await requestValue(store.get(id));
  if (existing && (existing.sender_surrogate !== contact || existing.sender_seq !== senderSeq)) {
    tx.abort(); try { await done; } catch {}
    throw new Error("pairwise_inbox_pending_identity_conflict");
  }
  store.put({ ...row, id, contact_surrogate: contact, sender_seq: senderSeq,
    transport_accepted: existing?.transport_accepted === true, persisted_at: existing?.persisted_at || Date.now() });
  await done;
  return id;
}

/** Atomically accept the next directional transport row and mark its durable
 * pending record. A gap remains pending; duplicate transport rows are removed. */
export async function acceptPairwiseInboxTransportRow(contactSurrogate, inboxSeqValue, senderSeqValue) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const inboxSeq = validatePairwiseSequence(inboxSeqValue, true);
  const senderSeq = validatePairwiseSequence(senderSeqValue, true);
  const tx = await openTransaction(["pairwise_transport_sequence", "pairwise_inbox_pending"], "readwrite");
  const done = transactionDone(tx);
  const states = tx.objectStore("pairwise_transport_sequence");
  const pending = tx.objectStore("pairwise_inbox_pending");
  let result = "gap";
  const stateRequest = states.get(contact);
  stateRequest.onsuccess = () => {
    const state = stateRequest.result || { contact_surrogate: contact };
    const rowRequest = pending.get(inboxSeq);
    rowRequest.onsuccess = () => {
      const row = rowRequest.result;
      if (!row || row.contact_surrogate !== contact || row.sender_seq !== senderSeq) {
        tx.abort();
        return;
      }
      const current = state.incoming_sender_seq == null ? null : BigInt(validatePairwiseSequence(state.incoming_sender_seq, true));
      const target = BigInt(senderSeq);
      if (current === null && target > 16777215n) {
        result = "invalid_initial";
        return;
      }
      if (current !== null && target <= current) {
        pending.delete(inboxSeq);
        result = "duplicate";
        return;
      }
      if (current !== null && target !== current + 1n) {
        result = "gap";
        return;
      }
      state.incoming_sender_seq = senderSeq;
      state.updated_at = Date.now();
      states.put(state);
      row.transport_accepted = true;
      row.accepted_at = Date.now();
      pending.put(row);
      result = "accepted";
    };
  };
  await done;
  return result;
}

export async function listPairwiseInboxPending(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_inbox_pending", "readonly");
  const done = transactionDone(tx);
  const rows = await requestValue(tx.objectStore("pairwise_inbox_pending").index("contact_surrogate").getAll(contact));
  await done;
  return (Array.isArray(rows) ? rows : [])
    .sort((a, b) => BigInt(a.sender_seq) < BigInt(b.sender_seq) ? -1 : BigInt(a.sender_seq) > BigInt(b.sender_seq) ? 1 : 0);
}

export async function deletePairwiseInboxPending(inboxSeqValue) {
  const inboxSeq = validatePairwiseSequence(inboxSeqValue, true);
  const tx = await openTransaction("pairwise_inbox_pending", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_inbox_pending");
  const exists = await requestValue(store.getKey(inboxSeq));
  if (exists !== undefined) store.delete(inboxSeq);
  await done;
  return exists !== undefined;
}

export async function getPairwiseInboxCursor() {
  const tx = await openTransaction("pairwise_meta", "readonly");
  const done = transactionDone(tx);
  // New sequence domain after the test-data cutover: never reuse an old cursor.
  const record = await requestValue(tx.objectStore("pairwise_meta").get("pairwise_v3_inbox_cursor"));
  await done;
  return validatePairwiseSequence(record?.inbox_seq ?? "-1", true, true);
}

export async function setPairwiseInboxCursor(value) {
  const cursor = validatePairwiseSequence(value, true, true);
  const tx = await openTransaction("pairwise_meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_meta");
  const key = "pairwise_v3_inbox_cursor";
  const existing = await requestValue(store.get(key));
  if (BigInt(cursor) < BigInt(existing?.inbox_seq ?? "-1")) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Pairwise Inbox cursor cannot move backwards.");
  }
  store.put({ key, inbox_seq: cursor, updated_at: Date.now() });
  await done;
  return cursor;
}

export async function getPairwiseCallState(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const key = "call_state:" + contact;
  const tx = await openTransaction("pairwise_meta", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("pairwise_meta").get(key));
  await done;
  return record?.value && typeof record.value === "object" ? record.value : null;
}

export async function setPairwiseCallState(contactSurrogate, value) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (value !== null && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw new TypeError("A pairwise call state object is required.");
  }
  const key = "call_state:" + contact;
  const tx = await openTransaction("pairwise_meta", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("pairwise_meta").put({ key, value, updated_at: Date.now() });
  await done;
  return value;
}

export async function savePairwiseInboxQuarantine({ contactSurrogate, inboxSeq, payload, reason }) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const sequence = validatePairwiseSequence(inboxSeq, true);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof reason !== "string" || !reason.trim()) {
    throw new TypeError("A pairwise encrypted Inbox row and quarantine reason are required.");
  }
  const id = contact + ":" + sequence;
  const tx = await openTransaction("pairwise_quarantine", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_quarantine");
  const previous = await requestValue(store.get(id));
  store.put({
    id, contact_surrogate: contact, inbox_seq: sequence, payload,
    reason: reason.trim(), first_seen_at: previous?.first_seen_at || Date.now(),
    updated_at: Date.now(), attempts: Number(previous?.attempts || 0) + 1
  });
  await done;
  return id;
}

export async function listPairwiseInboxQuarantine(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_quarantine", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_quarantine").index("contact_surrogate").getAll(contact));
  await done;
  return records.sort((a, b) => BigInt(a.inbox_seq) < BigInt(b.inbox_seq) ? -1 : 1);
}

export async function deletePairwiseInboxQuarantine(contactSurrogate, inboxSeq) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const sequence = validatePairwiseSequence(inboxSeq, true);
  const tx = await openTransaction("pairwise_quarantine", "readwrite");
  const done = transactionDone(tx);
  const id = contact + ":" + sequence;
  const store = tx.objectStore("pairwise_quarantine");
  const exists = await requestValue(store.getKey(id));
  if (exists !== undefined) store.delete(id);
  await done;
  return exists !== undefined;
}

export async function savePairwisePendingCallCancel({ contactSurrogate, sid, expiresAt, receivedAt, kind = "cancel" }) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof sid !== "string" || !sid || sid.length > 128 ||
      !Number.isFinite(Number(expiresAt)) || !Number.isFinite(Number(receivedAt)) ||
      !["cancel", "reject"].includes(kind)) {
    throw new TypeError("A valid pairwise pending call cancellation is required.");
  }
  const id = contact + ":" + sid;
  const tx = await openTransaction("pairwise_pending_call_cancel", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_pending_call_cancel");
  const now = Date.now();
  const existing = await requestValue(store.get(id));
  store.put({
    id, contact_surrogate: contact, sid, expires_at: Number(expiresAt),
    received_at: Number(receivedAt), kind, valid_until: Number(receivedAt) + 10 * 60 * 1000,
    updated_at: now, attempts: Number(existing?.attempts || 0) + 1
  });
  await done;
  return id;
}

export async function getPairwisePendingCallCancel(contactSurrogate, sid) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof sid !== "string" || !sid || sid.length > 128) return null;
  const tx = await openTransaction("pairwise_pending_call_cancel", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_pending_call_cancel");
  const record = await requestValue(store.get(contact + ":" + sid));
  if (record && Number(record.valid_until) <= Date.now()) store.delete(record.id);
  await done;
  if (!record || Number(record.valid_until) <= Date.now()) return null;
  return { sid: record.sid, expiresAt: Number(record.expires_at),
    receivedAt: Number(record.received_at), kind: record.kind === "reject" ? "reject" : "cancel" };
}

export async function deletePairwisePendingCallCancel(contactSurrogate, sid) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof sid !== "string" || !sid || sid.length > 128) return false;
  const tx = await openTransaction("pairwise_pending_call_cancel", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_pending_call_cancel");
  const id = contact + ":" + sid;
  const exists = await requestValue(store.getKey(id));
  if (exists !== undefined) store.delete(id);
  await done;
  return exists !== undefined;
}

export async function saveContact(contact) {
  if (!contact || typeof contact !== "object" ||
      typeof contact.user_id !== "string" || !USER_ID_UUID_RE.test(contact.user_id) ||
      typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id) ||
      (contact.grant_id != null && (typeof contact.grant_id !== "string" || !INVITATION_ID_RE.test(contact.grant_id))) ||
      (contact.push_subscription_id != null && (typeof contact.push_subscription_id !== "string" || !contact.push_subscription_id.trim())) || !contact.name)
    throw new TypeError("A contact requires a Supabase Auth UUID, local name and 256-bit invitation key; push subscription ID is optional.");
  const record={...contact,grant_id:contact.grant_id||contact.invitation_id,name:String(contact.name).trim(),updated_at:new Date().toISOString()};
  delete record.supabase_user_id;
  delete record.supabase_invitation_id;
  delete record.invitation_secret;
  if(!record.name)throw new TypeError("Contact name cannot be empty.");
  const tx=await openTransaction("contacts","readwrite"),done=transactionDone(tx);
  tx.objectStore("contacts").put(record);await done;return record;
}

export async function listContacts() {
  const tx = await openTransaction("contacts", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("contacts").getAll());
  await done;
  return records.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getContact(userId) {
  const tx = await openTransaction("contacts", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("contacts").get(userId));
  await done;
  return record || null;
}

/** Compatibility name: contacts are keyed directly by Supabase Auth UUID. */
export async function findContactBySupabaseUserId(supabaseUserId) {
  if (typeof supabaseUserId !== "string" || !USER_ID_UUID_RE.test(supabaseUserId)) return null;
  return getContact(supabaseUserId.toLowerCase());
}

export async function updateContact(userId, updates) {
  if (!userId || !updates || typeof updates !== "object" || Array.isArray(updates)) {
    throw new TypeError("A contact ID and an updates object are required.");
  }
  if (Object.hasOwn(updates, "user_id")) {
    throw new TypeError("A contact user_id cannot be changed; save a newly verified identity instead.");
  }

  const tx = await openTransaction("contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("contacts");
  const existing = await requestValue(store.get(userId));
  if (!existing) {
    tx.abort();
    try { await done; } catch {}
    return null;
  }

  const updated = {
    ...existing,
    ...updates,
    user_id: existing.user_id,
    updated_at: new Date().toISOString()
  };
  if (typeof updated.name !== "string" || !updated.name.trim()) {
    tx.abort();
    try { await done; } catch {}
    throw new TypeError("Contact name cannot be empty.");
  }
  updated.name = updated.name.trim();
  store.put(updated);
  await done;
  return updated;
}

/**
 * Update only a contact's activity timestamp in a Worker-safe IndexedDB transaction.
 * Keeping the read/modify/write inside this store boundary avoids routing UI state
 * or unrelated contact fields through the caller.
 */
export async function touchContactActivity(userId, activityAt = new Date().toISOString()) {
  if (typeof userId !== "string" || !USER_ID_UUID_RE.test(userId) ||
      !Number.isFinite(Date.parse(activityAt))) {
    throw new TypeError("A valid contact UUID and activity timestamp are required.");
  }
  const timestamp = new Date(activityAt).toISOString();
  const tx = await openTransaction("contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("contacts");
  const existing = await requestValue(store.get(userId));
  if (!existing) {
    tx.abort();
    try { await done; } catch {}
    return null;
  }
  const updated = {
    ...existing,
    last_interaction_at: timestamp,
    updated_at: new Date().toISOString()
  };
  store.put(updated);
  await done;
  return updated;
}

export async function deleteContact(userId) {
  const tx = await openTransaction(["contacts", "conversation"], "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("contacts").delete(userId);
  const conversationStore = tx.objectStore("conversation");
  const request = conversationStore.index("contact_user_id").getAll(IDBKeyRange.only(userId));
  request.onsuccess = () => {
    for (const event of request.result) conversationStore.delete(event.id);
  };
  await done;
}


export async function addConversationEvent(event) {
  if (!event || typeof event !== "object" ||
      typeof event.id !== "string" || !event.id ||
      typeof event.contact_user_id !== "string" || !USER_ID_UUID_RE.test(event.contact_user_id) ||
      !["hello", "request", "answer", "reject", "text"].includes(event.type) ||
      !["incoming", "outgoing"].includes(event.direction) ||
      !Number.isFinite(Date.parse(event.created_at))) {
    throw new TypeError("A conversation event requires a contact, type, direction, and valid timestamp.");
  }
  const text = event.type === "text" ? String(event.text || "").trim() : "";
  if (event.type === "text" && (!text || text.length > 2000)) {
    throw new TypeError("A text message must contain between 1 and 2000 characters.");
  }
  const record = {
    id: event.id, contact_user_id: event.contact_user_id, type: event.type,
    direction: event.direction, text, created_at: new Date(event.created_at).toISOString(),
    ...(event.type === "text" && event.direction === "outgoing"
      ? { delivery_status: ["sending", "sent", "delivered"].includes(event.delivery_status) ? event.delivery_status : "sent" }
      : {})
  };
  const tx = await openTransaction("conversation", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("conversation");
  const request = store.index("contact_user_id").getAll(IDBKeyRange.only(record.contact_user_id));
  request.onsuccess = () => {
    const records = request.result.filter(item => item.id !== record.id);
    records.push(record);
    records.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const retained = records.slice(-100);
    const retainedIds = new Set(retained.map(item => item.id));
    for (const oldRecord of request.result) if (!retainedIds.has(oldRecord.id)) store.delete(oldRecord.id);
    if (retainedIds.has(record.id)) store.put(record);
  };
  await done;
  return record;
}

export async function updateConversationMessageDeliveryStatus(contactUserId, messageId, status, updatedAt = new Date().toISOString()) {
  if (typeof contactUserId !== "string" || !USER_ID_UUID_RE.test(contactUserId) ||
      typeof messageId !== "string" || !messageId || !["sent", "delivered"].includes(status) ||
      !Number.isFinite(Date.parse(updatedAt))) {
    throw new TypeError("A valid contact, message ID, delivery status, and timestamp are required.");
  }
  const tx = await openTransaction("conversation", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("conversation");
  const record = await requestValue(store.get(messageId));
  if (record && record.contact_user_id === contactUserId && record.type === "text" && record.direction === "outgoing") {
    if (status === "delivered" || record.delivery_status !== "delivered") {
      record.delivery_status = status;
      if (status === "delivered") record.delivered_at = new Date(updatedAt).toISOString();
      else record.sent_at = new Date(updatedAt).toISOString();
      store.put(record);
    }
  }
  await done;
  return !!record;
}

export async function markConversationMessageDelivered(contactUserId, messageId, deliveredAt = new Date().toISOString()) {
  return updateConversationMessageDeliveryStatus(contactUserId, messageId, "delivered", deliveredAt);
}

export async function listConversationEvents(contactUserId) {
  if (typeof contactUserId !== "string" || !USER_ID_UUID_RE.test(contactUserId)) {
    throw new TypeError("A valid contact ID is required.");
  }
  const tx = await openTransaction("conversation", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(
    tx.objectStore("conversation").index("contact_user_id").getAll(IDBKeyRange.only(contactUserId))
  );
  await done;
  return records.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(-100);
}

export async function addCallHistoryEntry(entry) {
  if (!entry || !entry.outcome || !entry.created_at || !Number.isFinite(Date.parse(entry.created_at))) {
    throw new TypeError("A call-history entry requires an outcome and a valid created_at timestamp.");
  }

  const record = {
    id: entry.id || crypto.randomUUID(),
    contact_user_id: entry.contact_user_id || null,
    contact_name: String(entry.contact_name || "Unknown contact"),
    outcome: String(entry.outcome),
    created_at: entry.created_at
  };

  const tx = await openTransaction("history", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("history");
  const getAll = store.getAll();

  getAll.onsuccess = () => {
    const records = [...getAll.result, record]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const retainedIds = new Set(records.slice(0, HISTORY_LIMIT).map(item => item.id));
    if (retainedIds.has(record.id)) store.put(record);
    for (const oldRecord of records) {
      if (!retainedIds.has(oldRecord.id)) store.delete(oldRecord.id);
    }
  };

  await done;
  return record;
}

export async function listCallHistory() {
  const tx = await openTransaction("history", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("history").getAll());
  await done;
  return records
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, HISTORY_LIMIT);
}

export async function clearCallHistory() {
  const tx = await openTransaction("history", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("history").clear();
  await done;
}


/**
 * Copy legacy UUID-keyed local data to pairwise-native stores.
 * The mapping must come from map_legacy_pairwise_contacts_v1 after Auth.
 * Legacy stores are intentionally retained; this operation is idempotent.
 */
export async function migrateLegacyDataToPairwise({ localUserId, mappings }) {
  if (typeof localUserId !== "string" || !USER_ID_UUID_RE.test(localUserId) ||
      !Array.isArray(mappings) || mappings.length > 500) {
    throw new TypeError("A local Auth UUID and verified legacy contact mappings are required.");
  }
  const byLegacyId = new Map();
  const bySurrogate = new Map();
  for (const item of mappings) {
    if (!item || typeof item !== "object" ||
        typeof item.legacy_user_id !== "string" || !USER_ID_UUID_RE.test(item.legacy_user_id) ||
        typeof item.is_linked !== "boolean") {
      throw new TypeError("Each legacy mapping must contain a UUID and linked status.");
    }
    const legacyId = item.legacy_user_id.toLowerCase();
    if (byLegacyId.has(legacyId)) throw new TypeError("Duplicate legacy contact mapping.");
    if (item.is_linked) {
      if (typeof item.contact_surrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(item.contact_surrogate) ||
          typeof item.local_is_canonical_a !== "boolean") {
        throw new TypeError("A linked mapping requires pairwise surrogate and role.");
      }
      if (bySurrogate.has(item.contact_surrogate)) throw new TypeError("Pairwise surrogate collision in migration input.");
      bySurrogate.set(item.contact_surrogate, legacyId);
    } else if (item.contact_surrogate != null) {
      throw new TypeError("An unlinked mapping must not contain pairwise identity material.");
    }
    byLegacyId.set(legacyId, item);
  }

  const stores = [
    "contacts", "conversation", "history", "meta", "supabase_outbox",
    "supabase_inbox_quarantine", "pairwise_contacts", "pairwise_conversation",
    "pairwise_call_history", "pairwise_outbox", "pairwise_sequence",
    "pairwise_quarantine", "pairwise_pending_call_cancel"
  ];
  const tx = await openTransaction(stores, "readwrite");
  const done = transactionDone(tx);
  const readAll = name => requestValue(tx.objectStore(name).getAll());
  const [contacts, conversations, history, metaRecords, outbox, quarantine,
    existingConversations, existingHistory, existingOutbox, existingQuarantine,
    existingCancels] = await Promise.all([
    readAll("contacts"), readAll("conversation"), readAll("history"),
    readAll("meta"), readAll("supabase_outbox"), readAll("supabase_inbox_quarantine"),
    readAll("pairwise_conversation"), readAll("pairwise_call_history"),
    readAll("pairwise_outbox"), readAll("pairwise_quarantine"),
    readAll("pairwise_pending_call_cancel")
  ]);
  const existingConversationIds = new Set(existingConversations.map(item => item.id));
  const existingHistoryIds = new Set(existingHistory.map(item => item.id));
  const existingOutboxIds = new Set(existingOutbox.map(item => item.id));
  const existingQuarantineIds = new Set(existingQuarantine.map(item => item.id));
  const existingCancelIds = new Set(existingCancels.map(item => item.id));
  const targetContacts = tx.objectStore("pairwise_contacts");
  const targetConversation = tx.objectStore("pairwise_conversation");
  const targetHistory = tx.objectStore("pairwise_call_history");
  const targetOutbox = tx.objectStore("pairwise_outbox");
  const targetSequence = tx.objectStore("pairwise_sequence");
  const targetQuarantine = tx.objectStore("pairwise_quarantine");
  const targetCancels = tx.objectStore("pairwise_pending_call_cancel");

  const report = {
    linked_contacts: 0, unresolved_contacts: 0, conversations: 0,
    call_history: 0, outbox_requiring_reencrypt: 0, quarantined: 0,
    pending_call_cancels: 0, skipped_unmapped_records: 0
  };
  const localContacts = new Map(contacts.map(item => [String(item.user_id || "").toLowerCase(), item]));
  for (const [legacyId, mapping] of byLegacyId) {
    const local = localContacts.get(legacyId);
    if (!mapping.is_linked) {
      report.unresolved_contacts++;
      continue;
    }
    if (!local) continue;
    const record = {
      contact_surrogate: mapping.contact_surrogate,
      display_name: String(local.name || "Contact").trim().slice(0, 40) || "Contact",
      ...(typeof local.invitation_id === "string" && PAIRWISE_SECRET_RE.test(local.invitation_id) ? { shared_secret: local.invitation_id } : {}),
      ...(Number.isFinite(Date.parse(local.last_interaction_at || "")) ? { last_interaction_at: new Date(local.last_interaction_at).toISOString() } : {}),
      created_at: local.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      local_is_canonical_a: mapping.local_is_canonical_a
    };
    const existing = await requestValue(targetContacts.get(mapping.contact_surrogate));
    targetContacts.put({ ...record, ...(existing || {}),
      contact_surrogate: mapping.contact_surrogate,
      local_is_canonical_a: mapping.local_is_canonical_a,
      display_name: record.display_name });
    report.linked_contacts++;
  }

  for (const event of conversations) {
    const mapping = byLegacyId.get(String(event.contact_user_id || "").toLowerCase());
    if (!mapping?.is_linked) { report.skipped_unmapped_records++; continue; }
    const { contact_user_id, ...safeEvent } = event;
    if (!existingConversationIds.has(safeEvent.id)) {
      targetConversation.put({ ...safeEvent, contact_surrogate: mapping.contact_surrogate });
      existingConversationIds.add(safeEvent.id);
      report.conversations++;
    }
  }
  for (const entry of history) {
    const legacyId = String(entry.contact_user_id || "").toLowerCase();
    const mapping = legacyId ? byLegacyId.get(legacyId) : null;
    if (legacyId && !mapping?.is_linked) { report.skipped_unmapped_records++; continue; }
    const { contact_user_id, ...safeEntry } = entry;
    if (!existingHistoryIds.has(safeEntry.id)) {
      targetHistory.put({ ...safeEntry, contact_surrogate: mapping?.contact_surrogate || null });
      existingHistoryIds.add(safeEntry.id);
      report.call_history++;
    }
  }

  const metaByKey = new Map(metaRecords.map(item => [item.key, item]));
  for (const [legacyId, mapping] of byLegacyId) {
    if (!mapping.is_linked) continue;
    const state = metaByKey.get("supabase_sequence:" + legacyId);
    const existingState = await requestValue(targetSequence.get(mapping.contact_surrogate));
    if (state || existingState) {
      const legacyOutgoing = BigInt(String(state?.outgoing || "0"));
      const legacyIncoming = BigInt(String(state?.incoming || "0"));
      const currentOutgoing = BigInt(String(existingState?.outgoing || "0"));
      const currentIncoming = BigInt(String(existingState?.incoming || "0"));
      targetSequence.put({
        ...(existingState || {}),
        contact_surrogate: mapping.contact_surrogate,
        outgoing: (legacyOutgoing > currentOutgoing ? legacyOutgoing : currentOutgoing).toString(),
        incoming: (legacyIncoming > currentIncoming ? legacyIncoming : currentIncoming).toString(),
        updated_at: Date.now()
      });
    }
    const skips = metaByKey.get("supabase_sequence_skips:" + legacyId);
    if (skips && Array.isArray(skips.sequences)) {
      const current = await requestValue(targetSequence.get(mapping.contact_surrogate));
      const mergedSkips = new Set([...(Array.isArray(current?.handled_out_of_order) ? current.handled_out_of_order : []), ...skips.sequences.map(String)]);
      targetSequence.put({ ...(current || { contact_surrogate: mapping.contact_surrogate, outgoing: "0", incoming: "0" }),
        handled_out_of_order: [...mergedSkips], updated_at: Date.now() });
    }
  }

  for (const item of outbox) {
    const mapping = byLegacyId.get(String(item.peer_id || "").toLowerCase());
    if (!mapping?.is_linked) { report.skipped_unmapped_records++; continue; }
    const { peer_id, ...safeItem } = item;
    const id = mapping.contact_surrogate + ":" + String(item.sequence);
    if (!existingOutboxIds.has(id)) {
      targetOutbox.put({
        ...safeItem, id, contact_surrogate: mapping.contact_surrogate,
        status: "legacy_requires_reencrypt",
        legacy_envelope_version: item.payload?.v ?? null,
        migrated_at: Date.now()
      });
      existingOutboxIds.add(id);
      report.outbox_requiring_reencrypt++;
    }
  }

  for (const item of quarantine) {
    const record = item.record || {};
    const legacyPeer = String(record.sender_id || "").toLowerCase() === localUserId.toLowerCase()
      ? String(record.recipient_id || "").toLowerCase()
      : String(record.sender_id || "").toLowerCase();
    const mapping = byLegacyId.get(legacyPeer);
    if (!mapping?.is_linked) { report.skipped_unmapped_records++; continue; }
    const { sender_id, recipient_id, ...safeRecord } = record;
    const quarantineId = mapping.contact_surrogate + ":" + String(item.recipient_seq);
    if (existingQuarantineIds.has(quarantineId)) continue;
    targetQuarantine.put({
      id: quarantineId,
      contact_surrogate: mapping.contact_surrogate,
      inbox_seq: String(item.recipient_seq),
      record: safeRecord,
      reason: item.reason,
      key_fingerprints: Array.isArray(item.key_fingerprints) ? item.key_fingerprints : [],
      first_seen_at: item.first_seen_at,
      updated_at: item.updated_at,
      attempts: item.attempts
    });
    existingQuarantineIds.add(quarantineId);
    report.quarantined++;
  }

  // The retired UUID Inbox cursor is intentionally not migrated: pairwise v2
  // has its own inbox_seq domain, which starts independently at a random uint24 origin.

  const pendingPrefix = "supabase_pending_call_cancel:" + localUserId.toLowerCase() + ":";
  for (const item of metaRecords) {
    if (typeof item.key !== "string" || !item.key.startsWith(pendingPrefix) ||
        !item.value || typeof item.value !== "object") continue;
    const legacyPeer = String(item.value.peer_id || "").toLowerCase();
    const mapping = byLegacyId.get(legacyPeer);
    if (!mapping?.is_linked) { report.skipped_unmapped_records++; continue; }
    const { user_id, peer_id, ...safeValue } = item.value;
    const cancelId = mapping.contact_surrogate + ":" + String(item.value.sid || "");
    if (existingCancelIds.has(cancelId)) continue;
    targetCancels.put({
      id: cancelId,
      contact_surrogate: mapping.contact_surrogate,
      ...safeValue,
      valid_until: Number(item.value.valid_until) || 0,
      migrated_at: Date.now()
    });
    existingCancelIds.add(cancelId);
    report.pending_call_cancels++;
  }

  await done;
  return report;
}

const SUPABASE_UUID_SEQUENCE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPABASE_MAX_SEQUENCE = 18446744073709551615n;

function validateSupabasePeerId(peerId) {
  if (typeof peerId !== "string" || !SUPABASE_UUID_SEQUENCE_RE.test(peerId)) {
    throw new TypeError("A valid Supabase peer UUID is required.");
  }
  return peerId.toLowerCase();
}

function validateSupabaseSequence(value) {
  const text = String(value);
  if (!/^(0|[1-9][0-9]{0,19})$/.test(text) || BigInt(text) > SUPABASE_MAX_SEQUENCE) {
    throw new TypeError("Supabase sequence is outside uint64 range.");
  }
  return text;
}

/** Atomically reserve a sequence and persist its message body before encryption. */
export async function enqueueSupabaseOutboxMessage(peerId, type, body, dedupeKey = null) {
  const peer = validateSupabasePeerId(peerId);
  if (typeof type !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(type) ||
      !body || typeof body !== "object" || Array.isArray(body) ||
      (dedupeKey !== null && (typeof dedupeKey !== "string" || !dedupeKey || dedupeKey.length > 256))) {
    throw new TypeError("A valid Supabase message type, body and optional deduplication key are required.");
  }
  const bodyCopy = JSON.parse(JSON.stringify(body));
  const tx = await openTransaction(["meta", "supabase_outbox"], "readwrite");
  const done = transactionDone(tx);
  const meta = tx.objectStore("meta");
  const outbox = tx.objectStore("supabase_outbox");
  let queued = null;
  const existingRequest = outbox.index("peer_id").getAll(peer);
  existingRequest.onsuccess = () => {
    const existing = Array.isArray(existingRequest.result) ? existingRequest.result : [];
    const duplicate = dedupeKey ? existing.find(item => item.dedupe_key === dedupeKey) : null;
    if (duplicate) { queued = duplicate; return; }
    const request = meta.get("supabase_sequence:" + peer);
    request.onsuccess = () => {
      const state = request.result || { key: "supabase_sequence:" + peer, outgoing: "0", incoming: "0" };
      const current = BigInt(validateSupabaseSequence(state.outgoing ?? "0"));
      if (current >= SUPABASE_MAX_SEQUENCE) { tx.abort(); return; }
      const sequence = (current + 1n).toString();
      const id = peer + ":" + sequence;
      state.outgoing = sequence;
      state.incoming = validateSupabaseSequence(state.incoming ?? "0");
      state.updated_at = Date.now();
      meta.put(state);
      queued = { id, peer_id: peer, sequence, type, body: bodyCopy, status: "preparing", created_at: Date.now(), ...(dedupeKey ? { dedupe_key: dedupeKey } : {}) };
      outbox.add(queued);
    };
  };
  await done;
  if (!queued) throw new Error("Could not reserve and persist the Supabase outgoing message.");
  return queued;
}

/** Read pending messages in numeric sequence order for one recipient. */
export async function listSupabaseOutboxMessages(peerId) {
  const peer = validateSupabasePeerId(peerId);
  const tx = await openTransaction("supabase_outbox", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("supabase_outbox").index("peer_id").getAll(peer));
  await done;
  return (Array.isArray(records) ? records : []).sort((a, b) =>
    BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0
  );
}

/** Save the stable encrypted envelope; plaintext body is no longer needed. */
export async function saveSupabaseOutboxEnvelope(messageId, payload, keyMetadata = {}) {
  if (typeof messageId !== "string" || !payload || typeof payload !== "object" ||
      Array.isArray(payload) || payload.v !== 1 || typeof payload.data !== "string") {
    throw new TypeError("A valid outbox message ID and encrypted Supabase envelope are required.");
  }
  const tx = await openTransaction("supabase_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("supabase_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record) { tx.abort(); try { await done; } catch {} throw new Error("Supabase outbox reservation no longer exists."); }
  record.payload = payload;
  if (typeof keyMetadata.keyFingerprint === "string" && /^[0-9a-f]{16}$/.test(keyMetadata.keyFingerprint)) {
    record.key_fingerprint = keyMetadata.keyFingerprint;
    record.key_slot = typeof keyMetadata.keySlot === "string" ? keyMetadata.keySlot : "unknown";
  }
  delete record.body;
  record.status = "pending";
  record.encrypted_at = Date.now();
  store.put(record);
  await done;
  return record;
}

/** Remove a message only after submit_message confirms it was accepted. */
export async function deleteSupabaseOutboxMessage(messageId) {
  if (typeof messageId !== "string" || !messageId) return false;
  const tx = await openTransaction("supabase_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("supabase_outbox");
  const exists = await requestValue(store.getKey(messageId));
  if (exists !== undefined) store.delete(messageId);
  await done;
  return exists !== undefined;
}

/** Read durable per-peer counters. Counters are strings to preserve uint64 precision. */
export async function getSupabaseSequenceState(peerId) {
  const peer = validateSupabasePeerId(peerId);
  const tx = await openTransaction("meta", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("meta").get("supabase_sequence:" + peer));
  await done;
  return {
    outgoing: validateSupabaseSequence(record?.outgoing ?? "0"),
    incoming: validateSupabaseSequence(record?.incoming ?? "0")
  };
}

/** Reserve the next outgoing number atomically across tabs sharing this IndexedDB. */
export async function allocateSupabaseOutgoingSequence(peerId) {
  const peer = validateSupabasePeerId(peerId);
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  let allocated = null;
  const request = store.get("supabase_sequence:" + peer);
  request.onsuccess = () => {
    const record = request.result || { key: "supabase_sequence:" + peer, outgoing: "0", incoming: "0" };
    const current = BigInt(validateSupabaseSequence(record.outgoing ?? "0"));
    if (current >= SUPABASE_MAX_SEQUENCE) {
      tx.abort();
      return;
    }
    allocated = (current + 1n).toString();
    record.outgoing = allocated;
    record.incoming = validateSupabaseSequence(record.incoming ?? "0");
    record.updated_at = Date.now();
    store.put(record);
  };
  await done;
  if (allocated === null) throw new Error("Could not reserve a Supabase outgoing sequence.");
  return allocated;
}

/** Persist a known first outgoing sequence after the one-time contact acceptance. */
export async function ensureSupabaseOutgoingSequence(peerId, minimumValue) {
  const peer = validateSupabasePeerId(peerId);
  const minimum = validateSupabaseSequence(minimumValue);
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  const request = store.get("supabase_sequence:" + peer);
  request.onsuccess = () => {
    const record = request.result || { key: "supabase_sequence:" + peer, outgoing: "0", incoming: "0" };
    if (BigInt(validateSupabaseSequence(record.outgoing ?? "0")) < BigInt(minimum)) record.outgoing = minimum;
    record.incoming = validateSupabaseSequence(record.incoming ?? "0");
    record.updated_at = Date.now();
    store.put(record);
  };
  await done;
  return minimum;
}

/** Advance incoming state and consume any authenticated out-of-order control sequences. */
export async function advanceSupabaseIncomingSequence(peerId, sequenceValue) {
  const peer = validateSupabasePeerId(peerId);
  const sequence = validateSupabaseSequence(sequenceValue);
  if (sequence === "0") throw new TypeError("Incoming sequence must start at one.");
  const target = BigInt(sequence);
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  let result = "gap";
  const request = store.get("supabase_sequence:" + peer);
  request.onsuccess = () => {
    const record = request.result || { key: "supabase_sequence:" + peer, outgoing: "0", incoming: "0" };
    const current = BigInt(validateSupabaseSequence(record.incoming ?? "0"));
    if (target <= current) result = "duplicate";
    else if (target === current + 1n) {
      let advanced = target;
      const skipKey = "supabase_sequence_skips:" + peer;
      const skipRequest = store.get(skipKey);
      skipRequest.onsuccess = () => {
        const skipRecord = skipRequest.result || { key: skipKey, sequences: [] };
        const skipped = new Set((Array.isArray(skipRecord.sequences) ? skipRecord.sequences : [])
          .map(value => validateSupabaseSequence(value)));
        skipped.delete(sequence);
        while (advanced < SUPABASE_MAX_SEQUENCE && skipped.has((advanced + 1n).toString())) {
          advanced += 1n;
          skipped.delete(advanced.toString());
        }
        record.incoming = advanced.toString();
        record.outgoing = validateSupabaseSequence(record.outgoing ?? "0");
        record.updated_at = Date.now();
        store.put(record);
        if (skipped.size) {
          skipRecord.sequences = [...skipped].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
          store.put(skipRecord);
        } else store.delete(skipKey);
        result = "advanced";
      };
    }
  };
  await done;
  return result;
}

/**
 * Remember a control envelope already authenticated with the current key and
 * grant, even when earlier sender messages are missing. Its sequence is
 * consumed automatically once the missing earlier messages are restored.
 */
export async function markSupabaseIncomingSequenceHandledOutOfOrder(peerId, sequenceValue) {
  const peer = validateSupabasePeerId(peerId);
  const sequence = validateSupabaseSequence(sequenceValue);
  if (sequence === "0") throw new TypeError("Incoming sequence must start at one.");
  const target = BigInt(sequence);
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  let result = "duplicate";
  const stateRequest = store.get("supabase_sequence:" + peer);
  stateRequest.onsuccess = () => {
    const state = stateRequest.result || { key: "supabase_sequence:" + peer, outgoing: "0", incoming: "0" };
    const current = BigInt(validateSupabaseSequence(state.incoming ?? "0"));
    if (target <= current) return;
    if (target === current + 1n) {
      result = "next";
      return;
    }
    if (target - current > 64n) {
      result = "out_of_window";
      return;
    }
    const skipKey = "supabase_sequence_skips:" + peer;
    const skipRequest = store.get(skipKey);
    skipRequest.onsuccess = () => {
      const skipRecord = skipRequest.result || { key: skipKey, sequences: [] };
      const skipped = new Set((Array.isArray(skipRecord.sequences) ? skipRecord.sequences : [])
        .map(value => validateSupabaseSequence(value)));
      if (!skipped.has(sequence) && skipped.size >= 8) {
        result = "limit";
        return;
      }
      if (!skipped.has(sequence)) {
        skipped.add(sequence);
        skipRecord.sequences = [...skipped].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1);
        store.put(skipRecord);
      }
      result = "deferred";
    };
  };
  await done;
  return result;
}



const SUPABASE_INBOX_CURSOR_RE = /^(0|[1-9][0-9]*)$/;

/** Read the last durably processed recipient_seq for this local inbox. */
export async function getSupabaseInboxCursor(userId) {
  const peer = validateSupabasePeerId(userId);
  const tx = await openTransaction("meta", "readonly");
  const done = transactionDone(tx);
  const record = await requestValue(tx.objectStore("meta").get("supabase_inbox_cursor:" + peer));
  await done;
  // Legacy message_id-only cursors intentionally restart at zero during the
  // one-time transition; per-sender seq makes replayed rows idempotent.
  const value = String(record?.recipient_seq ?? "0");
  if (!SUPABASE_INBOX_CURSOR_RE.test(value)) {
    throw new Error("Stored Supabase recipient cursor is invalid.");
  }
  return value;
}

/** Persist a monotonically increasing recipient_seq after a row is processed. */
export async function setSupabaseInboxCursor(userId, recipientSeqValue) {
  const peer = validateSupabasePeerId(userId);
  const recipientSeq = String(recipientSeqValue);
  if (!SUPABASE_INBOX_CURSOR_RE.test(recipientSeq)) {
    throw new TypeError("A valid Supabase recipient_seq is required.");
  }
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  const key = "supabase_inbox_cursor:" + peer;
  const request = store.get(key);
  request.onsuccess = () => {
    const record = request.result || { key, recipient_seq: "0" };
    const current = String(record.recipient_seq ?? "0");
    if (BigInt(recipientSeq) > BigInt(current)) {
      record.recipient_seq = recipientSeq;
      delete record.message_id;
      record.updated_at = Date.now();
      store.put(record);
    }
  };
  await done;
  return recipientSeq;
}


const SUPABASE_QUARANTINE_SEQ_RE = /^[1-9][0-9]*$/;

/** Keep the encrypted inbox row locally when it cannot currently be processed. */
export async function saveSupabaseInboxQuarantine({ userId, record, reason, keyFingerprints = [] }) {
  const recipient = validateSupabasePeerId(userId);
  if (!record || record.recipient_id?.toLowerCase() !== recipient ||
      typeof record.sender_id !== "string" || !USER_ID_UUID_RE.test(record.sender_id) ||
      !SUPABASE_QUARANTINE_SEQ_RE.test(String(record.recipient_seq ?? "")) ||
      typeof reason !== "string" || !reason.trim() ||
      !Array.isArray(keyFingerprints) || keyFingerprints.some(value => typeof value !== "string")) {
    throw new TypeError("A valid encrypted Supabase inbox record and quarantine reason are required.");
  }
  const recipientSeq = String(record.recipient_seq);
  const id = recipient + ":" + recipientSeq;
  const tx = await openTransaction("supabase_inbox_quarantine", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("supabase_inbox_quarantine");
  const previous = await requestValue(store.get(id));
  store.put({
    id, recipient_id: recipient, sender_id: record.sender_id.toLowerCase(),
    recipient_seq: recipientSeq, record, reason,
    key_fingerprints: [...new Set(keyFingerprints)].sort(),
    first_seen_at: previous?.first_seen_at || Date.now(),
    updated_at: Date.now(),
    attempts: Number(previous?.attempts || 0) + 1
  });
  await done;
  return id;
}

export async function listSupabaseInboxQuarantine(userId) {
  const recipient = validateSupabasePeerId(userId);
  const tx = await openTransaction("supabase_inbox_quarantine", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("supabase_inbox_quarantine").index("recipient_id").getAll(recipient));
  await done;
  return Array.isArray(records) ? records.sort((a, b) => BigInt(a.recipient_seq) < BigInt(b.recipient_seq) ? -1 : 1) : [];
}

export async function deleteSupabaseInboxQuarantine(userId, recipientSeqValue) {
  const recipient = validateSupabasePeerId(userId);
  const recipientSeq = String(recipientSeqValue);
  if (!SUPABASE_QUARANTINE_SEQ_RE.test(recipientSeq)) throw new TypeError("A valid quarantined recipient_seq is required.");
  const tx = await openTransaction("supabase_inbox_quarantine", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("supabase_inbox_quarantine").delete(recipient + ":" + recipientSeq);
  await done;
  return true;
}

const PENDING_CALL_CANCEL_PREFIX = "supabase_pending_call_cancel:";
export async function savePendingSupabaseCallCancel({ userId, peerId, sid, expiresAt, receivedAt, kind = "cancel" }) {
  const recipient = validateSupabasePeerId(userId);
  const peer = validateSupabasePeerId(peerId);
  if (recipient === peer || typeof sid !== "string" || !sid || sid.length > 128 ||
      !Number.isFinite(Number(expiresAt)) || !Number.isFinite(Number(receivedAt)) || !["cancel", "reject"].includes(kind)) {
    throw new TypeError("A valid authenticated pending call cancellation is required.");
  }
  const key = PENDING_CALL_CANCEL_PREFIX + recipient + ":" + peer + ":" + sid;
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  const now = Date.now();
  const records = await requestValue(store.getAll());
  const prefix = PENDING_CALL_CANCEL_PREFIX + recipient + ":" + peer + ":";
  const existing = records.filter(item => typeof item?.key === "string" && item.key.startsWith(prefix));
  for (const item of existing) {
    if (Number(item.value?.valid_until) <= now) store.delete(item.key);
  }
  const retained = existing.filter(item => Number(item.value?.valid_until) > now && item.key !== key)
    .sort((a, b) => Number(a.updated_at || 0) - Number(b.updated_at || 0));
  while (retained.length >= 50) store.delete(retained.shift().key);
  store.put({
    key, value: { user_id: recipient, peer_id: peer, sid,
      expires_at: Number(expiresAt), received_at: Number(receivedAt), kind,
      valid_until: Number(receivedAt) + 10 * 60 * 1000 },
    updated_at: now
  });
  await done;
  return key;
}

export async function getPendingSupabaseCallCancel(userId, peerId, sid) {
  const recipient = validateSupabasePeerId(userId);
  const peer = validateSupabasePeerId(peerId);
  if (recipient === peer || typeof sid !== "string" || !sid || sid.length > 128) return null;
  const key = PENDING_CALL_CANCEL_PREFIX + recipient + ":" + peer + ":" + sid;
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("meta");
  const record = await requestValue(store.get(key));
  const value = record?.value;
  if (value && Number(value.valid_until) <= Date.now()) store.delete(key);
  await done;
  if (!value || Number(value.valid_until) <= Date.now() ||
      value.user_id !== recipient || value.peer_id !== peer || value.sid !== sid ||
      !Number.isFinite(Number(value.expires_at)) || !Number.isFinite(Number(value.received_at))) return null;
  return { sid, expiresAt: Number(value.expires_at), receivedAt: Number(value.received_at), kind: value.kind === "reject" ? "reject" : "cancel" };
}

export async function deletePendingSupabaseCallCancel(userId, peerId, sid) {
  const recipient = validateSupabasePeerId(userId);
  const peer = validateSupabasePeerId(peerId);
  if (recipient === peer || typeof sid !== "string" || !sid || sid.length > 128) return false;
  const key = PENDING_CALL_CANCEL_PREFIX + recipient + ":" + peer + ":" + sid;
  const tx = await openTransaction("meta", "readwrite");
  const done = transactionDone(tx);
  tx.objectStore("meta").delete(key);
  await done;
  return true;
}

