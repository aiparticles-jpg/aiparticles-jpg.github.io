const DB_NAME = "voicelink-local-pairwise-v2";
const HISTORY_LIMIT = 10;

let databasePromise;

export async function initializeLocalStore() {
  await openDatabase();
}

function openDatabase() {
  if (databasePromise) return databasePromise;

  let openingPromise;
  openingPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME);

    request.onupgradeneeded = () => {
      const db = request.result;
      // This block creates the initial Pairwise v2 schema for a new database only.
      // Existing databases are not transformed or imported here.
      db.createObjectStore("meta", { keyPath: "key" });
      db.createObjectStore("invitations", { keyPath: "id" });
      const contacts = db.createObjectStore("pairwise_contacts", { keyPath: "contact_surrogate" });
      contacts.createIndex("updated_at", "updated_at");
      const conversation = db.createObjectStore("pairwise_conversation", { keyPath: "id" });
      conversation.createIndex("contact_surrogate", "contact_surrogate");
      conversation.createIndex("created_at", "created_at");
      const calls = db.createObjectStore("pairwise_call_history", { keyPath: "id" });
      calls.createIndex("contact_surrogate", "contact_surrogate");
      calls.createIndex("created_at", "created_at");
      const outbox = db.createObjectStore("pairwise_outbox", { keyPath: "id" });
      outbox.createIndex("contact_surrogate", "contact_surrogate");
      outbox.createIndex("status", "status");
      db.createObjectStore("pairwise_sequence", { keyPath: "contact_surrogate" });
      db.createObjectStore("pairwise_transport_sequence", { keyPath: "contact_surrogate" });
      const pending = db.createObjectStore("pairwise_inbox_pending", { keyPath: "id" });
      pending.createIndex("contact_surrogate", "contact_surrogate");
      const quarantine = db.createObjectStore("pairwise_quarantine", { keyPath: "id" });
      quarantine.createIndex("contact_surrogate", "contact_surrogate");
      quarantine.createIndex("inbox_seq", "inbox_seq");
      const pendingCancel = db.createObjectStore("pairwise_pending_call_cancel", { keyPath: "id" });
      pendingCancel.createIndex("contact_surrogate", "contact_surrogate");
      pendingCancel.createIndex("valid_until", "valid_until");
      db.createObjectStore("pairwise_meta", { keyPath: "key" });
    };

    request.onsuccess = () => {
      const db = request.result;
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
      reject(new Error("Local storage reset is blocked by another open tab."));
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


async function listIssuedInvitations() {
  const tx = await openTransaction("invitations", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("invitations").getAll());
  await done;
  return Array.isArray(records) ? records : [];
}

export async function saveIssuedPairwiseInvitation(invitationId, localContactName, keyMaterial = null) {
  if (typeof invitationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitationId)) {
    throw new TypeError("A 256-bit pairwise invitation ID is required.");
  }
  if (localContactName !== undefined && localContactName !== null &&
      (typeof localContactName !== "string" || localContactName.length > 40 ||
       localContactName.trim() !== localContactName || /[\u0000-\u001f\u007f]/.test(localContactName))) {
    throw new TypeError("Pairwise local contact name is invalid.");
  }
  if (keyMaterial !== null && (!keyMaterial || typeof keyMaterial !== "object" ||
      typeof keyMaterial.compactPublicKey !== "string" || !/^[A-Za-z0-9_-]{342}$/.test(keyMaterial.compactPublicKey) ||
      !keyMaterial.privateKey || keyMaterial.privateKey.type !== "private" ||
      keyMaterial.privateKey.algorithm?.name !== "RSA-OAEP" ||
      !keyMaterial.privateKey.usages?.includes("decrypt"))) {
    throw new TypeError("A valid local creator RSA private key and compact public key are required.");
  }
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("invitations");
  const key = "pairwise:" + invitationId;
  const existing = await requestValue(store.get(key));
  const record = { ...(existing || {}), id: key, invitation_id: invitationId, kind: "pairwise", created_at: existing?.created_at || Date.now() };
  if (localContactName) record.local_contact_name = localContactName;
  if (keyMaterial) {
    record.creator_public_key = keyMaterial.compactPublicKey;
    record.creator_private_key = keyMaterial.privateKey;
  }
  store.put(record);
  await done;
  return invitationId;
}
export async function listIssuedPairwiseInvitations() {
  const records = await listIssuedInvitations();
  return records.filter(record => record?.kind === "pairwise" && typeof record.invitation_id === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(record.invitation_id));
}

export async function deleteIssuedPairwiseInvitation(invitationId) {
  if (typeof invitationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitationId)) {
    throw new TypeError("A 256-bit pairwise invitation ID is required.");
  }
  const tx = await openTransaction("invitations", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("invitations");
  const key = "pairwise:" + invitationId;
  const exists = await requestValue(store.getKey(key));
  if (exists !== undefined) store.delete(key);
  await done;
  return exists !== undefined;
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

/** Fresh pairwise v2 local contact persistence. */
const PAIRWISE_SURROGATE_RE = /^[0-9a-f]{16}$/;
const PAIRWISE_PERMISSION_RE = /^v2\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{86}$/;
const PAIRWISE_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PAIRWISE_RSA_PUBLIC_RE = /^[A-Za-z0-9_-]{300,800}$/;
function validPairwisePrivateKey(value) {
  return !!value && value.type === "private" && value.algorithm?.name === "RSA-OAEP" &&
    Array.isArray(value.usages) && value.usages.includes("decrypt");
}

function validatePairwisePrivateKey(value) {
  if (!value || value.type !== "private" || value.algorithm?.name !== "RSA-OAEP" ||
      !value.usages?.includes("decrypt")) {
    throw new TypeError("Invalid local Pairwise RSA private key.");
  }
  return value;
}
function validatePairwiseKeyQueue(value, label) {
  if (!Array.isArray(value) || value.some(secret => typeof secret !== "string" || !PAIRWISE_SECRET_RE.test(secret)) ||
      new Set(value).size !== value.length) {
    throw new TypeError("Invalid Pairwise " + label + " key queue.");
  }
  return value.slice();
}
function validatePairwiseRsaPrivateKeys(value) {
  if (!Array.isArray(value) || value.some(item =>
    !item || typeof item.public_key !== "string" || !PAIRWISE_RSA_PUBLIC_RE.test(item.public_key) ||
    !item.private_key || item.private_key.type !== "private" ||
    item.private_key.algorithm?.name !== "RSA-OAEP" ||
    !item.private_key.usages?.includes("decrypt"))) {
    throw new TypeError("Invalid retained Pairwise RSA private-key list.");
  }
  return value.slice();
}



export async function appendPairwiseInvitationHash(contactSurrogate, invitationHash) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  if (typeof invitationHash !== "string" || !/^[0-9a-f]{64}$/.test(invitationHash)) {
    throw new TypeError("A SHA-256 Pairwise invitation fingerprint is required.");
  }
  const tx = await openTransaction(["pairwise_contacts"], "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(store.get(contact));
  if (!existing) {
    tx.abort();
    try { await done; } catch {}
    throw new Error("pairwise_existing_contact_local_state_missing");
  }
  const hashes = Array.isArray(existing.invitation_hashes) ? existing.invitation_hashes : [];
  if (hashes.includes(invitationHash)) {
    await done;
    return existing;
  }
  const updated = { ...existing, invitation_hashes: [...hashes, invitationHash] };
  store.put(updated);
  await done;
  return updated;
}

export async function savePairwiseContact(contact, { generateDisplayNameIfEmpty = false } = {}) {
  if (!contact || typeof contact !== "object" || Array.isArray(contact)) throw new TypeError("A pairwise contact object is required.");
  const allowedKeys = new Set([
    "contact_surrogate", "display_name", "permission_ciphertext", "current_outgoing_secret", "local_is_canonical_a",
    "peer_proposed_keys", "own_rsa_public_key", "own_rsa_private_key",
    "own_rsa_private_keys", "peer_rsa_public_key", "pending_rotation_secret", "pending_rotation_header",
    "pending_outgoing_secret", "pending_outgoing_rsa_public_key", "pending_outgoing_rsa_private_key",
    "outgoing_rotation_required", "outgoing_key_created_at", "invitation_hashes"
  ]);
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

  if (contact.current_outgoing_secret !== undefined && contact.current_outgoing_secret !== null &&
      (typeof contact.current_outgoing_secret !== "string" || !PAIRWISE_SECRET_RE.test(contact.current_outgoing_secret))) {
    throw new TypeError("Pairwise outgoing key must be a 256-bit Base64URL value.");
  }
  if (contact.invitation_hashes !== undefined &&
      (!Array.isArray(contact.invitation_hashes) ||
       contact.invitation_hashes.some(hash => typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) ||
       new Set(contact.invitation_hashes).size !== contact.invitation_hashes.length)) {
    throw new TypeError("Pairwise invitation fingerprints must be unique SHA-256 hex digests.");
  }

  if (contact.local_is_canonical_a !== undefined && typeof contact.local_is_canonical_a !== "boolean") {
    throw new TypeError("Pairwise canonical role must be boolean.");
  }
  if (contact.outgoing_rotation_required !== undefined && typeof contact.outgoing_rotation_required !== "boolean") {
    throw new TypeError("Pairwise outgoing rotation flag must be boolean.");
  }
  if (contact.outgoing_key_created_at !== undefined && contact.outgoing_key_created_at !== null &&
      (!Number.isSafeInteger(contact.outgoing_key_created_at) || contact.outgoing_key_created_at < 0)) {
    throw new TypeError("Pairwise outgoing key creation time must be a non-negative Unix timestamp in milliseconds.");
  }
  for (const key of ["current_outgoing_secret", "pending_rotation_secret", "pending_outgoing_secret"]) {
    if (contact[key] !== undefined && contact[key] !== null &&
        (typeof contact[key] !== "string" || !PAIRWISE_SECRET_RE.test(contact[key]))) {
      throw new TypeError("Invalid Pairwise " + key + ".");
    }
  }
  if (contact.peer_proposed_keys !== undefined &&
      (!Array.isArray(contact.peer_proposed_keys) ||
       contact.peer_proposed_keys.some(key => typeof key !== "string" || !PAIRWISE_SECRET_RE.test(key)) ||
       new Set(contact.peer_proposed_keys).size !== contact.peer_proposed_keys.length)) {
    throw new TypeError("Invalid Pairwise peer-proposed key queue.");
  }
  for (const key of ["own_rsa_public_key", "peer_rsa_public_key", "pending_outgoing_rsa_public_key"]) {
    if (contact[key] !== undefined && contact[key] !== null &&
        (typeof contact[key] !== "string" || !PAIRWISE_RSA_PUBLIC_RE.test(contact[key]))) {
      throw new TypeError("Invalid Pairwise RSA public key.");
    }
  }
  for (const key of ["own_rsa_private_key", "pending_outgoing_rsa_private_key"]) {
    if (contact[key] !== undefined && contact[key] !== null && !validPairwisePrivateKey(contact[key])) {
      throw new TypeError("Invalid Pairwise RSA private key.");
    }
  }
  if (contact.own_rsa_private_keys !== undefined &&
      (!Array.isArray(contact.own_rsa_private_keys) || contact.own_rsa_private_keys.some(item =>
        !item || typeof item.public_key !== "string" || !PAIRWISE_RSA_PUBLIC_RE.test(item.public_key) ||
        !validPairwisePrivateKey(item.private_key)))) {
    throw new TypeError("Invalid retained Pairwise RSA private-key list.");
  }
  if (contact.pending_rotation_header !== undefined && contact.pending_rotation_header !== null &&
      (!contact.pending_rotation_header || typeof contact.pending_rotation_header !== "object" ||
       typeof contact.pending_rotation_header.new_public_key !== "string" ||
       !PAIRWISE_RSA_PUBLIC_RE.test(contact.pending_rotation_header.new_public_key) ||
       typeof contact.pending_rotation_header.wrapped_symmetric_key !== "string" ||
       !/^[A-Za-z0-9_-]{300,800}$/.test(contact.pending_rotation_header.wrapped_symmetric_key))) {
    throw new TypeError("Invalid pending Pairwise rotation header.");
  }
  const tx = await openTransaction(["pairwise_contacts", "pairwise_outbox", "pairwise_meta"], "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const pendingDeletion = await requestValue(
    tx.objectStore("pairwise_outbox").get("contact-delete:" + contact.contact_surrogate)
  );
  if (pendingDeletion?.operation === "delete_contact") {
    tx.abort(); try { await done; } catch {}
    throw new Error("pairwise_contact_deletion_pending");
  }
  const existing = await requestValue(store.get(contact.contact_surrogate));
  const record = { ...(existing || {}), contact_surrogate: contact.contact_surrogate,
    created_at: existing?.created_at || new Date().toISOString(), updated_at: new Date().toISOString(),
    ...(existing?.last_interaction_at ? { last_interaction_at: existing.last_interaction_at } : {}) };
  let displayName = contact.display_name === undefined ? existing?.display_name : (contact.display_name || undefined);
  const generatedNamePattern = /^Без имени\s+(\d+)$/i;
  const explicitGeneratedName = generatedNamePattern.exec(String(displayName || "").trim());
  const pairwiseMeta = tx.objectStore("pairwise_meta");
  const generatedNameCounterKey = "generated_contact_name_counter";
  if (!existing && generateDisplayNameIfEmpty && !displayName) {
    const contacts = await requestValue(store.getAll());
    const counterRecord = await requestValue(pairwiseMeta.get(generatedNameCounterKey));
    const highestExistingName = contacts.reduce((highest, item) => {
      const match = generatedNamePattern.exec(String(item.display_name || "").trim());
      const number = match ? Number(match[1]) : 0;
      return Number.isSafeInteger(number) ? Math.max(highest, number) : highest;
    }, 0);
    let lastIssuedNumber = Number.isSafeInteger(counterRecord?.last_issued_number) &&
      counterRecord.last_issued_number >= 0
      ? Math.max(counterRecord.last_issued_number, highestExistingName)
      : highestExistingName;
    const normalizedNames = new Set(contacts.map(item =>
      String(item.display_name || "").normalize("NFC").trim().toLocaleLowerCase("ru-RU")
    ));
    do {
      lastIssuedNumber++;
      displayName = "Без имени " + lastIssuedNumber;
    } while (normalizedNames.has(displayName.normalize("NFC").toLocaleLowerCase("ru-RU")));
    pairwiseMeta.put({ key: generatedNameCounterKey, last_issued_number: lastIssuedNumber });
  } else if (explicitGeneratedName) {
    // A manually assigned "Без имени N" also reserves every number up to N.
    const manualNumber = Number(explicitGeneratedName[1]);
    if (Number.isSafeInteger(manualNumber) && manualNumber > 0) {
      const counterRecord = await requestValue(pairwiseMeta.get(generatedNameCounterKey));
      const contacts = counterRecord ? null : await requestValue(store.getAll());
      const highestExistingName = (contacts || []).reduce((highest, item) => {
        const match = generatedNamePattern.exec(String(item.display_name || "").trim());
        const number = match ? Number(match[1]) : 0;
        return Number.isSafeInteger(number) ? Math.max(highest, number) : highest;
      }, 0);
      const lastIssuedNumber = Math.max(
        Number.isSafeInteger(counterRecord?.last_issued_number) ? counterRecord.last_issued_number : 0,
        highestExistingName,
        manualNumber
      );
      pairwiseMeta.put({ key: generatedNameCounterKey, last_issued_number: lastIssuedNumber });
    }
  }
  // Atomic read/check/write: IndexedDB serializes readwrite transactions on
  // pairwise_contacts across tabs, preventing two tabs from saving one name.
  const normalizedDisplayName = String(displayName || "").normalize("NFC").trim().toLocaleLowerCase("ru-RU");
  const normalizedExistingDisplayName = String(existing?.display_name || "").normalize("NFC").trim().toLocaleLowerCase("ru-RU");
  const isNewOrRenamedDisplayName = normalizedDisplayName && (!existing || normalizedDisplayName !== normalizedExistingDisplayName);
  if (isNewOrRenamedDisplayName) {
    const contactsForNameCheck = await requestValue(store.getAll());
    const duplicateName = contactsForNameCheck.some(item =>
      item.contact_surrogate !== contact.contact_surrogate &&
      String(item.display_name || "").normalize("NFC").trim().toLocaleLowerCase("ru-RU") === normalizedDisplayName
    );
    if (duplicateName) {
      tx.abort();
      try { await done; } catch {}
      throw new Error("pairwise_contact_name_conflict");
    }
  }
  const permission = contact.permission_ciphertext === undefined ? existing?.permission_ciphertext : (contact.permission_ciphertext || undefined);
  const outgoingKey = contact.current_outgoing_secret === undefined ? existing?.current_outgoing_secret : (contact.current_outgoing_secret || undefined);
  const canonicalRole = contact.local_is_canonical_a === undefined ? existing?.local_is_canonical_a : contact.local_is_canonical_a;
  if (displayName) record.display_name = displayName;
  if (permission) record.permission_ciphertext = permission;
  if (outgoingKey) record.current_outgoing_secret = outgoingKey;
  if (Object.prototype.hasOwnProperty.call(contact, "invitation_hashes")) {
    record.invitation_hashes = [...new Set([...(existing?.invitation_hashes || []), ...contact.invitation_hashes])];
  }
  if (canonicalRole !== undefined) record.local_is_canonical_a = canonicalRole;
  for (const key of ["current_outgoing_secret", "peer_proposed_keys", "own_rsa_public_key",
    "own_rsa_private_key", "own_rsa_private_keys", "peer_rsa_public_key", "pending_rotation_secret",
    "pending_rotation_header", "pending_outgoing_secret", "pending_outgoing_rsa_public_key",
    "pending_outgoing_rsa_private_key", "outgoing_rotation_required", "outgoing_key_created_at"]) {
    if (Object.prototype.hasOwnProperty.call(contact, key)) {
      if (contact[key] === null) delete record[key];
      else record[key] = contact[key];
    }
  }
  if (existing && Object.prototype.hasOwnProperty.call(existing, "push_bootstrap_sent_at")) record.push_bootstrap_sent_at = existing.push_bootstrap_sent_at;
  store.put(record);
  await done;
  return record;
}

export async function updatePairwiseContactRotation(contactSurrogate, patch) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const allowed = new Set([
    "current_outgoing_secret", "peer_proposed_keys",
    "own_rsa_public_key", "own_rsa_private_key", "own_rsa_private_keys", "peer_rsa_public_key",
    "outgoing_rotation_required", "pending_rotation_header", "pending_rotation_secret",
    "pending_outgoing_secret", "pending_outgoing_rsa_public_key", "pending_outgoing_rsa_private_key",
    "outgoing_key_created_at"
  ]);
  if (!patch || typeof patch !== "object" || Array.isArray(patch) ||
      Object.keys(patch).length === 0 || Object.keys(patch).some(key => !allowed.has(key))) {
    throw new TypeError("Invalid Pairwise key state update.");
  }
  if (Object.prototype.hasOwnProperty.call(patch, "outgoing_rotation_required") && typeof patch.outgoing_rotation_required !== "boolean") {
    throw new TypeError("Invalid Pairwise outgoing rotation flag.");
  }
  if (Object.prototype.hasOwnProperty.call(patch, "outgoing_key_created_at") && patch.outgoing_key_created_at !== null &&
      (!Number.isSafeInteger(patch.outgoing_key_created_at) || patch.outgoing_key_created_at < 0)) {
    throw new TypeError("Invalid Pairwise outgoing key creation time.");
  }
  for (const key of ["current_outgoing_secret", "pending_rotation_secret", "pending_outgoing_secret"]) {
    if (Object.prototype.hasOwnProperty.call(patch, key) &&
        patch[key] !== null && (typeof patch[key] !== "string" || !PAIRWISE_SECRET_RE.test(patch[key]))) {
      throw new TypeError("Pairwise key state must contain a 256-bit Base64URL secret.");
    }
  }
  for (const key of ["peer_proposed_keys"]) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== null) {
      validatePairwiseKeyQueue(patch[key], key);
    }
  }
  for (const key of ["own_rsa_public_key", "peer_rsa_public_key", "pending_outgoing_rsa_public_key"]) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== null &&
        (typeof patch[key] !== "string" || !PAIRWISE_RSA_PUBLIC_RE.test(patch[key]))) {
      throw new TypeError("Invalid Pairwise RSA public key.");
    }
  }
  for (const key of ["own_rsa_private_key", "pending_outgoing_rsa_private_key"]) {
    if (Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== null) {
      validatePairwisePrivateKey(patch[key]);
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, "own_rsa_private_keys") && patch.own_rsa_private_keys !== null) {
    validatePairwiseRsaPrivateKeys(patch.own_rsa_private_keys);
  }
  if (Object.prototype.hasOwnProperty.call(patch, "pending_rotation_header") && patch.pending_rotation_header !== null) {
    const header = patch.pending_rotation_header;
    if (!header || typeof header !== "object" || Array.isArray(header) ||
        Object.keys(header).sort().join(",") !== "new_public_key,wrapped_symmetric_key" ||
        !PAIRWISE_RSA_PUBLIC_RE.test(header.new_public_key) ||
        typeof header.wrapped_symmetric_key !== "string" || !/^[A-Za-z0-9_-]{300,800}$/.test(header.wrapped_symmetric_key)) {
      throw new TypeError("Invalid pending Pairwise rotation header.");
    }
  }
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(store.get(contact));
  if (!existing) {
    tx.abort();
    try { await done; } catch {}
    throw new Error("Pairwise contact disappeared during key rotation.");
  }
  const updated = {
    ...existing,
    updated_at: new Date().toISOString(),
    key_state_revision: Number.isSafeInteger(existing.key_state_revision) ? existing.key_state_revision + 1 : 1
  };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete updated[key];
    else updated[key] = value;
  }
  store.put(updated);
  await done;
  return updated;
}


/**
 * Atomically commit an authenticated Inbox message's peer-key transition,
 * per-contact inner sequence, and pending-row deletion. A retry can therefore
 * never observe pruned keys while the corresponding Inbox row is still pending.
 */
export async function commitPairwiseInboxProcessing({
  contactSurrogate, innerSequence, inboxSequence, keyStatePatch = {}, expectedKeyStateRevision,
  invitationIdToDelete = null
}) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const innerSeq = validatePairwiseSequence(innerSequence, false);
  const inboxSeq = validatePairwiseSequence(inboxSequence, true);
  if (invitationIdToDelete !== null &&
      (typeof invitationIdToDelete !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitationIdToDelete))) {
    throw new TypeError("Invalid Pairwise invitation ID for atomic cleanup.");
  }
  const invitationHashToAdd = invitationIdToDelete === null ? null : await hashStoredInvitationId(invitationIdToDelete);
  if (!keyStatePatch || typeof keyStatePatch !== "object" || Array.isArray(keyStatePatch)) {
    throw new TypeError("Invalid authenticated Pairwise key-state patch.");
  }
  const allowed = new Set([
    "current_outgoing_secret", "peer_proposed_keys",
    "own_rsa_public_key", "own_rsa_private_key", "own_rsa_private_keys", "peer_rsa_public_key"
  ]);
  if (Object.keys(keyStatePatch).some(key => !allowed.has(key))) {
    throw new TypeError("Authenticated Pairwise key-state patch contains unsupported fields.");
  }
  for (const key of ["current_outgoing_secret"]) {
    if (Object.prototype.hasOwnProperty.call(keyStatePatch, key) &&
        keyStatePatch[key] !== null &&
        (typeof keyStatePatch[key] !== "string" || !PAIRWISE_SECRET_RE.test(keyStatePatch[key]))) {
      throw new TypeError("Invalid authenticated Pairwise symmetric key.");
    }
  }
  for (const key of ["peer_proposed_keys"]) {
    if (Object.prototype.hasOwnProperty.call(keyStatePatch, key)) {
      validatePairwiseKeyQueue(keyStatePatch[key], key);
    }
  }
  for (const key of ["own_rsa_public_key", "peer_rsa_public_key"]) {
    if (Object.prototype.hasOwnProperty.call(keyStatePatch, key) &&
        keyStatePatch[key] !== null &&
        (typeof keyStatePatch[key] !== "string" || !PAIRWISE_RSA_PUBLIC_RE.test(keyStatePatch[key]))) {
      throw new TypeError("Invalid authenticated Pairwise RSA public key.");
    }
  }
  if (Object.prototype.hasOwnProperty.call(keyStatePatch, "own_rsa_private_key") &&
      keyStatePatch.own_rsa_private_key !== null) {
    validatePairwisePrivateKey(keyStatePatch.own_rsa_private_key);
  }
  if (Object.prototype.hasOwnProperty.call(keyStatePatch, "own_rsa_private_keys")) {
    validatePairwiseRsaPrivateKeys(keyStatePatch.own_rsa_private_keys);
  }

  const tx = await openTransaction(
    ["pairwise_contacts", "pairwise_sequence", "pairwise_inbox_pending", "invitations"], "readwrite"
  );
  const done = transactionDone(tx);
  const contactStore = tx.objectStore("pairwise_contacts");
  const sequenceStore = tx.objectStore("pairwise_sequence");
  const pendingStore = tx.objectStore("pairwise_inbox_pending");
  const invitationStore = tx.objectStore("invitations");
  const [contactRecord, sequenceRecord, pendingRecord] = await Promise.all([
    requestValue(contactStore.get(contact)),
    requestValue(sequenceStore.get(contact)),
    requestValue(pendingStore.get(inboxSeq))
  ]);
  if (!contactRecord) {
    tx.abort();
    try { await done; } catch {}
    throw new Error("Pairwise contact disappeared before Inbox commit.");
  }
  const actualKeyStateRevision = Number.isSafeInteger(contactRecord.key_state_revision)
    ? contactRecord.key_state_revision : 0;
  if (expectedKeyStateRevision !== undefined &&
      actualKeyStateRevision !== expectedKeyStateRevision) {
    tx.abort();
    try { await done; } catch {}
    throw new Error("pairwise_contact_state_changed");
  }
  if (!pendingRecord) {
    tx.abort();
    try { await done; } catch {}
    return Object.freeze({ alreadyCommitted: true, advanced: false });
  }
  if (pendingRecord.sender_surrogate !== contact) {
    tx.abort();
    try { await done; } catch {}
    throw new Error("pairwise_pending_contact_mismatch");
  }

  const updatedContact = {
    ...contactRecord,
    updated_at: new Date().toISOString(),
    key_state_revision: Number.isSafeInteger(contactRecord.key_state_revision)
      ? contactRecord.key_state_revision + 1 : 1
  };
  if (invitationHashToAdd !== null) {
    updatedContact.invitation_hashes = [...new Set([...(contactRecord.invitation_hashes || []), invitationHashToAdd])];
  }
  for (const [key, value] of Object.entries(keyStatePatch)) {
    if (value === null) delete updatedContact[key];
    else updatedContact[key] = value;
  }

  const state = sequenceRecord || {
    contact_surrogate: contact, outgoing: "0", incoming: "0", handled_out_of_order: []
  };
  let incoming = BigInt(validatePairwiseSequence(state.incoming ?? "0"));
  const value = BigInt(innerSeq);
  let advanced = false;
  const handled = new Set((Array.isArray(state.handled_out_of_order) ? state.handled_out_of_order : [])
    .map(item => validatePairwiseSequence(item, false)));
  if (value > incoming) {
    if (value > incoming + 1n) {
      handled.add(innerSeq);
    } else {
      incoming = value;
      while (handled.has((incoming + 1n).toString())) {
        handled.delete((incoming + 1n).toString());
        incoming += 1n;
      }
      advanced = true;
    }
  }
  state.incoming = incoming.toString();
  state.handled_out_of_order = [...handled].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  state.updated_at = Date.now();

  contactStore.put(updatedContact);
  sequenceStore.put(state);
  pendingStore.delete(inboxSeq);
  if (invitationIdToDelete !== null) invitationStore.delete("pairwise:" + invitationIdToDelete);
  await done;
  return Object.freeze({
    alreadyCommitted: false, advanced, deleted: true,
    invitationDeleted: invitationIdToDelete !== null
  });
}


async function hashStoredInvitationId(invitationId) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(invitationId)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function getPairwiseContact(contactSurrogate) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate)) return null;
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const record = await requestValue(store.get(contactSurrogate));
  await done;
  return record || null;
}

export async function getLocalPairwiseContacts() {
  const tx = await openTransaction("pairwise_contacts", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_contacts");
  const records = await requestValue(store.getAll());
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

export async function deletePairwiseContact(contactSurrogate, ownInvitationUrlToClear = null) {
  if (typeof contactSurrogate !== "string" || !PAIRWISE_SURROGATE_RE.test(contactSurrogate)) return false;
  if (ownInvitationUrlToClear !== null &&
      (typeof ownInvitationUrlToClear !== "string" || !ownInvitationUrlToClear.startsWith("https://"))) {
    throw new TypeError("A valid HTTPS own invitation URL is required for contact deletion.");
  }
  const contactSnapshot = await getPairwiseContact(contactSurrogate);
  const invitationIdsToDelete = [];
  if (Array.isArray(contactSnapshot?.invitation_hashes) && contactSnapshot.invitation_hashes.length) {
    const issued = await listIssuedPairwiseInvitations();
    for (const invitation of issued) {
      if (contactSnapshot.invitation_hashes.includes(await hashStoredInvitationId(invitation.invitation_id))) {
        invitationIdsToDelete.push(invitation.invitation_id);
      }
    }
  }
  const stores = ["invitations", "meta", "pairwise_contacts", "pairwise_conversation", "pairwise_call_history",
    "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence",
    "pairwise_inbox_pending", "pairwise_quarantine",
    "pairwise_pending_call_cancel", "pairwise_meta"];
  const tx = await openTransaction(stores, "readwrite");
  const done = transactionDone(tx);
  const contactStore = tx.objectStore("pairwise_contacts");
  const existing = await requestValue(contactStore.get(contactSurrogate));
  const outboxStore = tx.objectStore("pairwise_outbox");
  const deletionId = "contact-delete:" + contactSurrogate;
  const outboxRecords = await requestValue(outboxStore.index("contact_surrogate").getAll(contactSurrogate));
  const sendingMessages = outboxRecords.filter(record =>
    record.operation !== "delete_contact" && record.status === "sending" && !record.blocked_at);
  if (sendingMessages.length > 1) {
    tx.abort(); try { await done; } catch {}
    throw new Error("pairwise_outbox_multiple_sending_heads");
  }
  const existingDeletion = outboxRecords.find(record =>
    record.id === deletionId && record.operation === "delete_contact");
  for (const storeName of ["pairwise_conversation", "pairwise_call_history",
    "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel"]) {
    const store = tx.objectStore(storeName);
    const keys = await requestValue(store.index("contact_surrogate").getAllKeys(IDBKeyRange.only(contactSurrogate)));
    for (const key of keys) store.delete(key);
  }
  const outboxKeys = await requestValue(outboxStore.index("contact_surrogate").getAllKeys(IDBKeyRange.only(contactSurrogate)));
  for (const key of outboxKeys) outboxStore.delete(key);
  if (sendingMessages.length) {
    const sending = { ...sendingMessages[0] };
    delete sending.body;
    outboxStore.put(sending);
  }
  if (existingDeletion) {
    outboxStore.put(existingDeletion);
  } else if (existing || sendingMessages.length) {
    outboxStore.put({
      id: deletionId,
      contact_surrogate: contactSurrogate,
      operation: "delete_contact",
      status: "pending",
      created_at: Date.now()
    });
  }
  if (existing) contactStore.delete(contactSurrogate);
  for (const invitationId of invitationIdsToDelete) tx.objectStore("invitations").delete("pairwise:" + invitationId);
  if (ownInvitationUrlToClear !== null) {
    const metaStore = tx.objectStore("meta");
    const ownInvitation = await requestValue(metaStore.get("my_invitation"));
    if (ownInvitation?.value?.url === ownInvitationUrlToClear) metaStore.delete("my_invitation");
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
  if (typeof type !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(type) ||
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
  let deletionPending = false;
  const existingRequest = outbox.index("contact_surrogate").getAll(contact);
  existingRequest.onsuccess = () => {
    const existing = existingRequest.result || [];
    if (existing.some(item => item.operation === "delete_contact")) {
      deletionPending = true;
      return;
    }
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
          ...(type === "call_offer" && typeof bodyCopy.call_id === "string" ? { call_id: bodyCopy.call_id } : {}),
          status: "pending", created_at: Date.now(), ...(dedupeKey ? { dedupe_key: dedupeKey } : {}) };
        outbox.add(queued);
      };
    };
  };
  await done;
  if (deletionPending) throw new Error("pairwise_contact_deletion_pending");
  if (!queued) throw new Error("Could not reserve and persist pairwise outgoing message.");
  return queued;
}

/** Read the contact's durable Outbox in its processing order. */
export async function listPairwiseOutboxMessages(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const tx = await openTransaction("pairwise_outbox", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_outbox").index("contact_surrogate").getAll(contact));
  await done;
  return records.sort((a, b) => {
    if (a.operation === "delete_contact") return b.operation === "delete_contact" ? 0 : 1;
    if (b.operation === "delete_contact") return -1;
    return BigInt(a.sequence) < BigInt(b.sequence) ? -1 : BigInt(a.sequence) > BigInt(b.sequence) ? 1 : 0;
  });
}

export async function listPairwiseContactDeletionOperations() {
  const tx = await openTransaction("pairwise_outbox", "readonly");
  const done = transactionDone(tx);
  const records = await requestValue(tx.objectStore("pairwise_outbox").getAll());
  await done;
  return records.filter(record => record?.operation === "delete_contact" &&
    PAIRWISE_SURROGATE_RE.test(record.contact_surrogate))
    .sort((a, b) => Number(a.created_at || 0) - Number(b.created_at || 0));
}

export async function markPairwiseContactDeletionSending(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const id = "contact-delete:" + contact;
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(id));
  if (!record || record.operation !== "delete_contact" || record.contact_surrogate !== contact) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Pairwise contact deletion operation no longer exists.");
  }
  if (record.status === "sending") {
    await done;
    return record;
  }
  if (record.status !== "pending") {
    tx.abort(); try { await done; } catch {}
    throw new Error("Only a pending pairwise contact deletion can transition to sending.");
  }
  record.status = "sending";
  record.sending_at = Date.now();
  store.put(record);
  await done;
  return record;
}

export async function deletePairwiseContactDeletionOperation(contactSurrogate) {
  const contact = validatePairwiseSurrogate(contactSurrogate);
  const id = "contact-delete:" + contact;
  const stores = ["pairwise_contacts", "pairwise_conversation", "pairwise_call_history",
    "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence",
    "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_meta"];
  const tx = await openTransaction(stores, "readwrite");
  const done = transactionDone(tx);
  const outbox = tx.objectStore("pairwise_outbox");
  const operation = await requestValue(outbox.get(id));
  if (!operation || operation.operation !== "delete_contact" || operation.contact_surrogate !== contact) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Pairwise contact deletion operation no longer exists.");
  }
  tx.objectStore("pairwise_contacts").delete(contact);
  for (const storeName of ["pairwise_conversation", "pairwise_call_history",
    "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel"]) {
    const store = tx.objectStore(storeName);
    const keys = await requestValue(store.index("contact_surrogate").getAllKeys(IDBKeyRange.only(contact)));
    for (const key of keys) store.delete(key);
  }
  const outboxKeys = await requestValue(outbox.index("contact_surrogate").getAllKeys(IDBKeyRange.only(contact)));
  for (const key of outboxKeys) outbox.delete(key);
  tx.objectStore("pairwise_sequence").delete(contact);
  tx.objectStore("pairwise_transport_sequence").delete(contact);
  tx.objectStore("pairwise_meta").delete("call_state:" + contact);
  await done;
  return true;
}

/** Move the head into preparation, or reset a definitively rejected send for
 * a fresh preparation. The original body and both reserved sequences survive. */
export async function markPairwiseOutboxPreparing(messageId) {
  if (typeof messageId !== "string" || !messageId) throw new TypeError("A pairwise Outbox message ID is required.");
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record || record.operation === "delete_contact") {
    tx.abort(); try { await done; } catch {}
    throw new Error("Pairwise Outbox message reservation no longer exists.");
  }
  if (record.status === "preparing") {
    if (!record.body || typeof record.body !== "object" || Array.isArray(record.body)) {
      tx.abort(); try { await done; } catch {}
      throw new Error("pairwise_outbox_preparing_body_missing");
    }
    await done;
    return record;
  }
  if (!["pending", "sending"].includes(record.status) || record.blocked_at || !record.body ||
      typeof record.body !== "object" || Array.isArray(record.body)) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Only a pending or definitively rejected sending item with its original body can enter preparing.");
  }
  record.status = "preparing";
  delete record.payload;
  delete record.key_fingerprint;
  delete record.key_slot;
  delete record.signed_encrypted_push_target;
  delete record.encrypted_at;
  delete record.sending_at;
  delete record.blocked_at;
  delete record.blocked_reason;
  store.put(record);
  await done;
  return record;
}

export async function savePairwiseOutboxEnvelope(messageId, payload, keyMetadata = {}) {
  const items = payload?.items;
  const types = Array.isArray(items) ? items.map(item => item?.type) : [];
  const validOrder = (
    (types.length === 1 && !["rotation", "permissions"].includes(types[0])) ||
    (types.length === 2 && (
      (types[0] === "rotation" && !["rotation", "permissions"].includes(types[1])) ||
      (types[0] === "permissions" && !["rotation", "permissions"].includes(types[1]))
    )) ||
    (types.length === 3 && types[0] === "rotation" && types[1] === "permissions" &&
      !["rotation", "permissions"].includes(types[2]))
  );
  const validItems = Array.isArray(items) && items.every(item =>
    item && typeof item === "object" && !Array.isArray(item) &&
    Object.keys(item).sort().join(",") === "data,type,v" &&
    typeof item.type === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(item.type) &&
    item.v === 1 && typeof item.data === "string" &&
    /^[A-Za-z0-9_-]{40,60000}$/.test(item.data)
  );
  if (typeof messageId !== "string" || !payload || typeof payload !== "object" ||
      Array.isArray(payload) || payload.v !== 3 ||
      Object.keys(payload).sort().join(",") !== "items,v" ||
      !validItems || !validOrder) {
    const details = {
      version: payload?.v ?? null,
      payload_keys: payload && typeof payload === "object" ? Object.keys(payload).sort() : [],
      item_count: Array.isArray(items) ? items.length : null,
      item_types: types,
      valid_order: validOrder,
      valid_items: validItems,
      item_data_lengths: Array.isArray(items) ? items.map(item => typeof item?.data === "string" ? item.data.length : null) : []
    };
    throw new TypeError("A valid typed Pairwise v3 encrypted payload is required: " + JSON.stringify(details));
  }
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record) { tx.abort(); try { await done; } catch {} throw new Error("Pairwise outbox reservation no longer exists."); }
  if (record.status !== "preparing") {
    tx.abort(); try { await done; } catch {}
    throw new Error("Only a preparing pairwise Outbox item can receive its encrypted envelope.");
  }
  if (!record.body || typeof record.body !== "object" || Array.isArray(record.body)) {
    tx.abort(); try { await done; } catch {}
    throw new Error("pairwise_outbox_preparing_body_missing");
  }
  record.payload = payload;
  delete record.signed_encrypted_push_target;
  delete record.sending_at;
  delete record.key_fingerprint;
  delete record.key_slot;
  if (typeof keyMetadata.keyFingerprint === "string" && /^[0-9a-f]{16}$/.test(keyMetadata.keyFingerprint)) {
    record.key_fingerprint = keyMetadata.keyFingerprint;
    record.key_slot = typeof keyMetadata.keySlot === "string" ? keyMetadata.keySlot : "unknown";
  }
  record.status = "preparing";
  record.encrypted_at = Date.now();
  store.put(record);
  await done;
  return record;
}

/** Atomically freeze the push target at the only permitted preparing -> sending transition. */
export async function markPairwiseOutboxSending(messageId, signedEncryptedPushTarget = null) {
  if (typeof messageId !== "string" || !messageId) throw new TypeError("A pairwise Outbox message ID is required.");
  if (signedEncryptedPushTarget !== null &&
      (typeof signedEncryptedPushTarget !== "string" || !/^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(signedEncryptedPushTarget))) {
    throw new TypeError("Invalid signed encrypted push target.");
  }
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Pairwise outbox reservation no longer exists.");
  }
  if (record.status === "sending") {
    if (signedEncryptedPushTarget !== null &&
        record.signed_encrypted_push_target !== signedEncryptedPushTarget) {
      tx.abort(); try { await done; } catch {}
      throw new Error("A sending Outbox item's push target is immutable.");
    }
    await done;
    return record;
  }
  if (record.status !== "preparing" || !record.payload || record.payload.v !== 3 ||
      !Array.isArray(record.payload.items) || record.payload.items.length < 1 ||
      record.payload.items.length > 3 || !record.body ||
      typeof record.body !== "object" || Array.isArray(record.body)) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Only a fully prepared pairwise Outbox item can transition to sending.");
  }
  if (signedEncryptedPushTarget !== null) record.signed_encrypted_push_target = signedEncryptedPushTarget;
  else delete record.signed_encrypted_push_target;
  record.status = "sending";
  record.sending_at = Date.now();
  store.put(record);
  await done;
  return record;
}

/** Persist a malformed or otherwise unrecoverable local Outbox record as
 * blocked. Definitive submit rejections use markPairwiseOutboxPreparing instead. */
export async function markPairwiseOutboxBlocked(messageId, reason) {
  if (typeof messageId !== "string" || !messageId || typeof reason !== "string" || !reason) {
    throw new TypeError("A pairwise Outbox ID and rejection reason are required.");
  }
  const tx = await openTransaction("pairwise_outbox", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_outbox");
  const record = await requestValue(store.get(messageId));
  if (!record || !["pending", "sending"].includes(record.status)) {
    tx.abort(); try { await done; } catch {}
    throw new Error("Only a pending or sending pairwise Outbox item can be blocked.");
  }
  record.blocked_at = Date.now();
  record.blocked_reason = reason.slice(0, 300);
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
  const validLegacyPayload = row?.payload?.v === 2 && typeof row.payload.data === "string";
  const validCurrentPayload = row?.payload?.v === 3 && Array.isArray(row.payload.items) &&
    row.payload.items.length >= 1 && row.payload.items.length <= 3;
  if (!row || row.message_id == null || !row.payload || typeof row.payload !== "object" ||
      Array.isArray(row.payload) || (!validLegacyPayload && !validCurrentPayload) ||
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
  const record = await requestValue(tx.objectStore("pairwise_meta").get("pairwise_inbox_cursor"));
  await done;
  return validatePairwiseSequence(record?.inbox_seq ?? "-1", true, true);
}

export async function setPairwiseInboxCursor(value) {
  const cursor = validatePairwiseSequence(value, true, true);
  const tx = await openTransaction("pairwise_meta", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("pairwise_meta");
  const key = "pairwise_inbox_cursor";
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


