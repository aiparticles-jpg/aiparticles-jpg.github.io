const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const peerLocks = new Map();

const DAY_MS = 24 * 60 * 60 * 1000;

/** Normalize an outgoing protocol message and attach grant/rotation metadata in the Worker. */
export async function prepareSupabaseOutboundMessage({
  contact, type, body, now = Date.now(), initiateKeyRotation
} = {}) {
  if (!contact || typeof type !== "string" || !body || typeof body !== "object" ||
      Array.isArray(body) || !Number.isFinite(Number(now))) {
    throw new TypeError("A contact, message type, body and timestamp are required.");
  }
  const prepared = { ...body };
  delete prepared.from;
  delete prepared.to;
  const grantId = prepared.grant_id || prepared.invitation_id ||
    contact.grant_id || contact.invitation_id;
  delete prepared.invitation_id;
  if (typeof grantId === "string" && grantId) prepared.grant_id = grantId;

  let current = contact;
  if (type !== "rotation_response" && !current.rotation_id &&
      !current.pending_secret && !current.previous_secret &&
      Number(now) - (Number(current.shared_secret_created_at) || Number(now)) >= DAY_MS) {
    if (typeof initiateKeyRotation !== "function") {
      throw new TypeError("Key rotation initiation is required for an expired shared key.");
    }
    const initiated = await initiateKeyRotation();
    if (!initiated || initiated.ok !== true) {
      throw new Error("Не удалось инициировать ротацию ключа: " +
        String(initiated?.code || "rotation_initiation_failed") + ".");
    }
    if (initiated.rotation) {
      current = {
        ...current,
        rotation_id: initiated.rotation.rotation_id,
        rotation_public_key: initiated.rotation.public_key
      };
    }
  }
  if (type !== "rotation_response" && !prepared.rotation_request &&
      current.rotation_id && current.rotation_public_key) {
    prepared.rotation_request = {
      rotation_id: current.rotation_id,
      public_key: current.rotation_public_key
    };
  }
  return prepared;
}

function dedupeKey(type, body) {
  const id = body?.message_id ||
    (type === "rotation_response" ? body?.rotation_id : null) ||
    (type === "key_recovery" ? body?.recovery_id : null) ||
    (["hello", "answer", "cancel", "reject"].includes(type) ? body?.sid : null);
  return typeof id === "string" && id ? type + ":" + id : null;
}
function transportError(error, sequence) {
  const failure = new Error(error?.message || String(error));
  failure.name = error?.name || "Error";
  const status = Number(error?.status);
  failure.retryable = error?.retryable === true ||
    ["NetworkError", "AbortError", "TimeoutError"].includes(failure.name) ||
    (failure.name === "TypeError" && /fetch|network|load failed/i.test(failure.message)) ||
    [408, 429].includes(status) || status >= 500 || !Number.isFinite(status);
  failure.queuedSequence = String(sequence);
  return failure;
}
async function withPeerLock(peer, task) {
  const previous = peerLocks.get(peer) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  peerLocks.set(peer, current);
  await previous.catch(() => {});
  try { return await task(); }
  finally {
    release();
    if (peerLocks.get(peer) === current) peerLocks.delete(peer);
  }
}

/**
 * Queue, encrypt and submit one outbound VoiceLink message from the SharedWorker.
 * The outbox row and its exact ciphertext remain durable until submit_message confirms it.
 */
export async function sendSupabaseOutboxMessage({
  contact, senderId, type, body,
  enqueueMessage, listMessages, saveEnvelope, deleteMessage,
  encryptMessage, fingerprintSecret, submitMessage
} = {}) {
  const sender = typeof senderId === "string" ? senderId.toLowerCase() : "";
  const peer = typeof contact?.user_id === "string" ? contact.user_id.toLowerCase() : "";
  if (!UUID_RE.test(sender) || !UUID_RE.test(peer) || sender === peer ||
      typeof contact?.invitation_id !== "string" || !SECRET_RE.test(contact.invitation_id) ||
      (!contact.supabase_invitation_redeemed_at && !contact.supabase_contact_accepted_at) ||
      typeof type !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(type) ||
      !body || typeof body !== "object" || Array.isArray(body) ||
      typeof enqueueMessage !== "function" || typeof listMessages !== "function" ||
      typeof saveEnvelope !== "function" || typeof deleteMessage !== "function" ||
      typeof encryptMessage !== "function" || typeof fingerprintSecret !== "function" ||
      typeof submitMessage !== "function") {
    throw new TypeError("A valid sender, linked contact, message and outbox dependencies are required.");
  }

  return withPeerLock(peer, async () => {
    const queued = await enqueueMessage(peer, type, body, dedupeKey(type, body));
    let encrypted = [];
    const pending = await listMessages(peer);
    for (let message of pending) {
      if (!message.payload) {
        if (!message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
          throw transportError(new Error("В исходящей очереди Supabase повреждено неподготовленное сообщение."), queued.sequence);
        }
        let keyFingerprint;
        let payload;
        try {
          keyFingerprint = await fingerprintSecret({
            sharedSecret: contact.invitation_id, senderId: sender, recipientId: peer
          });
          payload = await encryptMessage({
            sharedSecret: contact.invitation_id,
            senderId: sender,
            recipientId: peer,
            message: { type: message.type, seq: message.sequence, body: message.body }
          });
          message = await saveEnvelope(message.id, payload, {
            keyFingerprint, keySlot: "invitation_id"
          });
        } catch (error) {
          throw transportError(error, queued.sequence);
        }
        encrypted.push({
          sequence: String(message.sequence), keyFingerprint,
          keySlot: "invitation_id", reusedEnvelope: false
        });
      } else {
        encrypted.push({
          sequence: String(message.sequence),
          keyFingerprint: typeof message.key_fingerprint === "string" ? message.key_fingerprint : null,
          keySlot: typeof message.key_slot === "string" ? message.key_slot : "unknown_existing_envelope",
          reusedEnvelope: true
        });
      }

      let response;
      try {
        response = await submitMessage({
          payload: message.payload, recipientId: peer
        });
      } catch (error) {
        throw transportError(error, queued.sequence);
      }
      if (response?.error) throw transportError(response.error, queued.sequence);
      if (typeof response?.data !== "string" || Number.isNaN(Date.parse(response.data))) {
        throw transportError(new Error("Supabase не вернул корректное время для сообщения seq=" +
          message.sequence + "; сообщение оставлено в очереди для безопасного повтора."), queued.sequence);
      }
      try { await deleteMessage(message.id); }
      catch (error) { throw transportError(error, queued.sequence); }
    }

    const keyCandidates = [
      ["pending_secret", contact.pending_secret],
      ["invitation_id", contact.invitation_id],
      ["previous_secret", contact.previous_secret],
      ...(Array.isArray(contact.historical_secrets)
        ? contact.historical_secrets.map((item, index) => ["historical_secret_" + index, item?.secret]) : [])
    ].filter(([, secret]) => typeof secret === "string" && !!secret);
    const keyInventory = [];
    for (const [slot, secret] of keyCandidates) {
      try {
        keyInventory.push({
          slot,
          fingerprint: await fingerprintSecret({ sharedSecret: secret, senderId: sender, recipientId: peer })
        });
      } catch (error) {
        keyInventory.push({ slot, fingerprint_error: String(error?.name || "unknown") });
      }
    }
    const sent = encrypted.find(item => item.sequence === String(queued.sequence)) || null;
    return {
      sequence: queued.sequence,
      queued: false,
      keyFingerprint: sent?.keyFingerprint || null,
      keySlot: sent?.keySlot || "unknown_existing_envelope",
      keyInventory,
      outgoingDiagnostics: encrypted.map(item => ({ ...item, keyInventory })),
      envelopeVersion: sent ? 1 : null
    };
  });
}


/** Flush an already queued peer outbox from the SharedWorker without adding a new message. */
export async function flushSupabaseOutboxQueue({
  contact, senderId, listMessages, saveEnvelope, deleteMessage,
  encryptMessage, fingerprintSecret, submitMessage
} = {}) {
  const sender = typeof senderId === "string" ? senderId.toLowerCase() : "";
  const peer = typeof contact?.user_id === "string" ? contact.user_id.toLowerCase() : "";
  if (!UUID_RE.test(sender) || !UUID_RE.test(peer) || sender === peer ||
      typeof contact?.invitation_id !== "string" || !SECRET_RE.test(contact.invitation_id) ||
      (!contact.supabase_invitation_redeemed_at && !contact.supabase_contact_accepted_at) ||
      typeof listMessages !== "function" || typeof saveEnvelope !== "function" ||
      typeof deleteMessage !== "function" || typeof encryptMessage !== "function" ||
      typeof fingerprintSecret !== "function" || typeof submitMessage !== "function") {
    throw new TypeError("A valid sender, linked contact and outbox dependencies are required.");
  }
  return withPeerLock(peer, async () => {
    const pending = await listMessages(peer);
    const encrypted = [];
    let sent = 0;
    for (let message of pending) {
      if (!message.payload) {
        if (!message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
          throw new Error("В исходящей очереди Supabase повреждено неподготовленное сообщение.");
        }
        const keyFingerprint = await fingerprintSecret({
          sharedSecret: contact.invitation_id, senderId: sender, recipientId: peer
        });
        const payload = await encryptMessage({
          sharedSecret: contact.invitation_id, senderId: sender, recipientId: peer,
          message: { type: message.type, seq: message.sequence, body: message.body }
        });
        message = await saveEnvelope(message.id, payload, {
          keyFingerprint, keySlot: "invitation_id"
        });
        encrypted.push({
          sequence: String(message.sequence), keyFingerprint,
          keySlot: "invitation_id", reusedEnvelope: false
        });
      } else {
        encrypted.push({
          sequence: String(message.sequence),
          keyFingerprint: typeof message.key_fingerprint === "string" ? message.key_fingerprint : null,
          keySlot: typeof message.key_slot === "string" ? message.key_slot : "unknown_existing_envelope",
          reusedEnvelope: true
        });
      }
      const response = await submitMessage({ payload: message.payload, recipientId: peer });
      if (response?.error) throw new Error("Сообщение Supabase seq=" + message.sequence +
        " осталось в исходящей очереди: " + response.error.message);
      if (typeof response?.data !== "string" || Number.isNaN(Date.parse(response.data))) {
        throw new Error("Supabase не вернул корректное время для сообщения seq=" + message.sequence +
          "; сообщение оставлено в очереди для безопасного повтора.");
      }
      await deleteMessage(message.id);
      sent++;
    }
    return { sent, remaining: (await listMessages(peer)).length, encrypted };
  });
}


const historyRecoveryLocks = new Map();

/** Prepare and send a previous shared key recovery once, entirely inside the Worker. */
export async function sendSupabaseHistoricalKeyRecovery({
  peerId, localUserId, getContact, updateContact, fingerprintSecret,
  sendMessage, cryptoImpl = globalThis.crypto, now = Date.now(), onDebug = () => {}
} = {}) {
  const peer = typeof peerId === "string" ? peerId.toLowerCase() : "";
  const sender = typeof localUserId === "string" ? localUserId.toLowerCase() : "";
  if (!UUID_RE.test(peer) || !UUID_RE.test(sender) || peer === sender ||
      typeof getContact !== "function" || typeof updateContact !== "function" ||
      typeof fingerprintSecret !== "function" || typeof sendMessage !== "function" ||
      typeof cryptoImpl?.randomUUID !== "function") {
    throw new TypeError("A valid identity and historical-key recovery dependencies are required.");
  }
  const previous = historyRecoveryLocks.get(peer) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  historyRecoveryLocks.set(peer, current);
  await previous.catch(() => {});
  try {
    const contact = await getContact(peer);
    if (!contact || typeof contact.previous_secret !== "string" || !SECRET_RE.test(contact.previous_secret)) {
      return { sent: false, reason: "NO_PREVIOUS_SECRET" };
    }
    const fingerprint = await fingerprintSecret({
      sharedSecret: contact.previous_secret, senderId: sender, recipientId: peer
    });
    if (contact.previous_secret_recovery_sent_fingerprint === fingerprint) {
      return { sent: false, reason: "ALREADY_SENT", fingerprint };
    }
    const body = {
      recovery_id: cryptoImpl.randomUUID(),
      shared_secret: contact.previous_secret,
      fingerprint,
      created_at: now,
      grant_id: contact.grant_id || contact.invitation_id
    };
    if (contact.rotation_id && typeof contact.rotation_public_key === "string" && contact.rotation_public_key) {
      body.rotation_request = {
        rotation_id: contact.rotation_id, public_key: contact.rotation_public_key
      };
    }
    const result = await sendMessage({
      contact, senderId: sender, type: "key_recovery", body
    });
    const updated = await updateContact(peer, {
      previous_secret_recovery_sent_fingerprint: fingerprint,
      previous_secret_recovery_sent_at: now
    });
    if (!updated) throw new Error("Не удалось сохранить отметку отправки исторического ключа.");
    onDebug("[e2ee] SharedWorker отправил восстановление исторического ключа; peer=" +
      peer.slice(0, 8) + "; fingerprint=" + fingerprint + "; seq=" + result.sequence + ".");
    return { sent: true, fingerprint, result };
  } finally {
    release();
    if (historyRecoveryLocks.get(peer) === current) historyRecoveryLocks.delete(peer);
  }
}
