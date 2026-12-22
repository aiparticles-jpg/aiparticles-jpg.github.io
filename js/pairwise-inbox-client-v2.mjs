import {
  enqueuePairwiseOutboxMessage,
  savePairwiseOutboxEnvelope,
  deletePairwiseOutboxMessage,
  listPairwiseOutboxMessages,
  addPairwiseConversationEvent,
  updatePairwiseConversationDeliveryStatus,
  markPairwisePushBootstrapSent,
  getPairwiseContact,
  updatePairwiseContactRotation
} from "./local-store.js?v=71";
import {
  encryptPairwiseRotationEnvelopeV2,
  decryptPairwiseRotationHeaderV2,
  decryptPairwiseRotationBodyV2
} from "./pairwise-rotation-envelope-v2.mjs?v=2";
import {
  createPairwiseRotationMaterial,
  unwrapPairwiseRotationKey
} from "./pairwise-rotation-keys-v2.mjs?v=2";
import {
  normalizePairwiseKeyState,
  getPairwiseDecryptionCandidates,
  applyPairwiseOutgoingKeyTransition
} from "./pairwise-key-state-v2.mjs?v=2";
import { fingerprintKeyMaterial, fingerprintPairwiseDerivedKey } from "./key-diagnostics.mjs?v=3";

const SURROGATE_RE = /^[0-9a-f]{16}$/;

function validateContact(contact) {
  if (!contact || typeof contact !== "object" ||
      !SURROGATE_RE.test(contact.contact_surrogate) ||
      typeof contact.local_is_canonical_a !== "boolean" ||
      typeof contact.shared_secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.shared_secret)) {
    throw new TypeError("A complete pairwise contact with shared key and canonical role is required.");
  }
  return contact;
}
function validateRpcClient(supabase) {
  if (!supabase || typeof supabase.rpc !== "function") {
    throw new TypeError("A Supabase RPC client is required.");
  }
}
function decimal(value, label, allowZero = false, allowMinusOne = false) {
  const text = String(value);
  const pattern = allowMinusOne ? /^(-1|0|[1-9][0-9]{0,19})$/
    : allowZero ? /^(0|[1-9][0-9]{0,19})$/ : /^[1-9][0-9]{0,19}$/;
  if (!pattern.test(text)) throw new TypeError("Invalid " + label + ".");
  return text;
}

async function submitEnvelope(supabase, contact, senderSeq, envelope, pushBootstrap = null) {
  let data, error;
  if (pushBootstrap?.subscriptionId) {
    if (typeof supabase?.functions?.invoke !== "function" ||
        typeof pushBootstrap.accessToken !== "string" || pushBootstrap.accessToken.length < 20) {
      throw new Error("Trusted pairwise message Edge Function is not available.");
    }
    ({ data, error } = await supabase.functions.invoke("submit-pairwise-message", {
      body: {
        contact_surrogate: contact.contact_surrogate,
        sender_seq: senderSeq,
        payload: envelope,
        subscription_id: pushBootstrap.subscriptionId
      },
      headers: { Authorization: "Bearer " + pushBootstrap.accessToken }
    }));
    if (!error && data?.ok !== true) throw new Error(data?.error || "pairwise_message_submit_failed");
    if (!error) data = { message_id: data.message_id, inbox_seq: data.inbox_seq, created_at: data.created_at };
  } else {
    ({ data, error } = await supabase.rpc("submit_pairwise_message_v1", {
      p_contact_surrogate: contact.contact_surrogate,
      p_sender_seq: senderSeq,
      p_payload: envelope
    }));
  }
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.message_id == null || row.inbox_seq == null ||
      typeof row.created_at !== "string" || Number.isNaN(Date.parse(row.created_at))) {
    throw new Error("Invalid pairwise submit acknowledgement.");
  }
  return Object.freeze({
    message_id: String(row.message_id),
    inbox_seq: decimal(row.inbox_seq, "Inbox sequence", true),
    created_at: row.created_at
  });
}

const rotationPreparationByContact = new Map();

async function preparePairwiseRotationForOutgoing(contact) {
  const contactId = contact.contact_surrogate;
  const active = rotationPreparationByContact.get(contactId) || Promise.resolve();
  const operation = active.then(async () => {
    const stored = await getPairwiseContact(contactId);
    if (!stored) throw new Error("Pairwise contact disappeared before key rotation.");
    if (stored.pending_rotation_header) {
      if (typeof stored.pending_rotation_secret !== "string" ||
          typeof stored.pending_outgoing_secret !== "string" ||
          typeof stored.pending_outgoing_rsa_public_key !== "string" ||
          !stored.pending_outgoing_rsa_private_key) {
        throw new Error("pairwise_pending_rotation_state_incomplete");
      }
      return true;
    }
    const lastRotation = Date.parse(stored.last_outgoing_rotation_created_at || "");
    if (Number.isFinite(lastRotation) && Date.now() - lastRotation < 24 * 60 * 60 * 1000) return false;
    if (typeof stored.peer_rsa_public_key !== "string") {
      throw new Error("pairwise_peer_rsa_public_key_missing");
    }
    const generated = await createPairwiseRotationMaterial(stored.peer_rsa_public_key);
    await updatePairwiseContactRotation(contactId, {
      pending_rotation_secret: stored.shared_secret,
      pending_rotation_header: {
        wrapped_symmetric_key: generated.wrappedSymmetricKey,
        new_public_key: generated.newPublicKey
      },
      pending_outgoing_secret: generated.sharedSecret,
      pending_outgoing_rsa_public_key: generated.newPublicKey,
      pending_outgoing_rsa_private_key: generated.newPrivateKey
    });
    return true;
  });
  const settled = operation.finally(() => {
    if (rotationPreparationByContact.get(contactId) === settled) rotationPreparationByContact.delete(contactId);
  });
  rotationPreparationByContact.set(contactId, settled);
  return settled;
}

/** Encrypt and submit through the surrogate-only server RPC (non-durable convenience path). */
export async function submitPairwiseMessageV2(supabase, contactInput, message) {
  if (!message || typeof message !== "object" || typeof message.type !== "string" ||
      !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
    throw new TypeError("A pairwise message body is required.");
  }
  const dedupeKey = typeof message.body.message_id === "string" ? message.body.message_id : null;
  return queueAndSubmitPairwiseMessageV2(
    supabase, contactInput, message.type, message.body, dedupeKey
  );
}

/** Persist plaintext, encrypt once, persist the stable envelope, then submit. */
export async function queueAndSubmitPairwiseMessageV2(supabase, contactInput, type, body, dedupeKey = null, pushBootstrap = null) {
  validateRpcClient(supabase);
  let contact = validateContact(contactInput);
  const existing = await listPairwiseOutboxMessages(contact.contact_surrogate);
  if (existing.length) {
    await retryPairwiseOutboxMessagesV2(supabase, contact, pushBootstrap);
    const remaining = await listPairwiseOutboxMessages(contact.contact_surrogate);
    if (remaining.length) throw new Error("pairwise_outbox_blocked_by_earlier_message");
    contact = await getPairwiseContact(contact.contact_surrogate) || contact;
  }
  await preparePairwiseRotationForOutgoing(contact);
  contact = await getPairwiseContact(contact.contact_surrogate) || contact;
  const queued = await enqueuePairwiseOutboxMessage(contact.contact_surrogate, type, body, dedupeKey);
  if (queued.type === "text" && queued.body && typeof queued.message_id === "string") {
    await addPairwiseConversationEvent({
      id: queued.message_id, contact_surrogate: contact.contact_surrogate,
      type: "text", direction: "outgoing", text: queued.body.text,
      delivery_status: "sending", created_at: new Date(queued.created_at).toISOString()
    });
  }
  const result = await submitPairwiseOutboxMessageV2(supabase, contact, queued, pushBootstrap);
  return Object.freeze({ ...result, message_id: queued.message_id || queued.body?.message_id || null });
}

/** Retry one durable pairwise outbox item without changing its ciphertext or sender_seq. */
export async function submitPairwiseOutboxMessageV2(supabase, contactInput, queuedInput, pushBootstrap = null) {
  validateRpcClient(supabase);
  let contact = validateContact(contactInput);
  if (!queuedInput || typeof queuedInput !== "object" ||
      queuedInput.contact_surrogate !== contact.contact_surrogate ||
      typeof queuedInput.id !== "string") {
    throw new TypeError("A matching pairwise outbox item is required.");
  }
  let queued = queuedInput;
  if (queued.sender_seq == null) {
    if (queued.status !== "preparing" || !queued.body || typeof queued.body !== "object") {
      throw new Error("pairwise_outbox_requires_reencrypt");
    }
    queued = await ensurePairwiseOutboxTransportSequence(queued.id);
  }
  const senderSeq = decimal(queued.sender_seq, "sender sequence", true);
  let envelope = queued.payload;
  if (queued.status === "preparing" && queued.body && typeof queued.body === "object") {
    const message = { type: queued.type, seq: queued.sequence, body: queued.body };
    const rotating = typeof contact.pending_rotation_secret === "string" &&
      typeof contact.pending_outgoing_secret === "string" &&
      contact.pending_rotation_header;
    envelope = await encryptPairwiseRotationEnvelopeV2({
      sharedSecret: rotating ? contact.pending_outgoing_secret : contact.shared_secret,
      localIsCanonicalA: contact.local_is_canonical_a,
      message,
      senderSeq,
      rotationHeader: rotating ? contact.pending_rotation_header : null,
      rotationSecret: rotating ? contact.pending_rotation_secret : null
    });
    queued = await savePairwiseOutboxEnvelope(queued.id, envelope);
  } else if (queued.status !== "pending" || !envelope || envelope.v !== 2) {
    throw new Error("pairwise_outbox_requires_reencrypt");
  }

  const acknowledgement = await submitEnvelope(supabase, contact, senderSeq, envelope, pushBootstrap);
  const latestContact = await getPairwiseContact(contact.contact_surrogate) || contact;
  if (typeof envelope.rotation === "string" &&
      latestContact.pending_rotation_header && latestContact.pending_outgoing_secret &&
      latestContact.pending_outgoing_rsa_public_key && latestContact.pending_outgoing_rsa_private_key) {
    const transitioned = applyPairwiseOutgoingKeyTransition(latestContact, {
      newSecret: latestContact.pending_outgoing_secret,
      newPublicKey: latestContact.pending_outgoing_rsa_public_key,
      newPrivateKey: latestContact.pending_outgoing_rsa_private_key,
      serverCreatedAt: acknowledgement.created_at
    });
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      shared_secret: transitioned.shared_secret,
      current_outgoing_secret: transitioned.current_outgoing_secret,
      locally_proposed_keys: transitioned.locally_proposed_keys,
      own_rsa_public_key: transitioned.own_rsa_public_key,
      own_rsa_private_key: transitioned.own_rsa_private_key,
      own_rsa_private_keys: transitioned.own_rsa_private_keys,
      last_outgoing_rotation_created_at: acknowledgement.created_at,
      pending_rotation_header: null,
      pending_rotation_secret: null,
      pending_outgoing_secret: null,
      pending_outgoing_rsa_public_key: null,
      pending_outgoing_rsa_private_key: null
    });
  }
  if (pushBootstrap?.subscriptionId) await markPairwisePushBootstrapSent(contact.contact_surrogate);
  if (queued.type === "text" && typeof queued.message_id === "string") {
    await updatePairwiseConversationDeliveryStatus(
      contact.contact_surrogate, queued.message_id, "sent", acknowledgement.created_at
    );
  }
  await deletePairwiseOutboxMessage(queued.id);
  return Object.freeze({ ...acknowledgement, outbox_id: queued.id });
}

/** Retry every sendable item; legacy envelopes stay quarantined for explicit re-encryption. */
export async function retryPairwiseOutboxMessagesV2(supabase, contactInput, pushBootstrap = null) {
  validateRpcClient(supabase);
  let contact = validateContact(contactInput);
  const records = await listPairwiseOutboxMessages(contact.contact_surrogate);
  const results = [];
  for (const record of records) {
    if (record.status === "legacy_requires_reencrypt" ||
        (record.sender_seq == null && !(record.status === "preparing" && record.body && typeof record.body === "object"))) {
      results.push({ id: record.id, status: "blocked", reason: "legacy_requires_reencrypt" });
      break;
    }
    try {
      contact = await getPairwiseContact(contact.contact_surrogate) || contact;
      const acknowledgement = await submitPairwiseOutboxMessageV2(supabase, contact, record, pushBootstrap);
      results.push({ id: record.id, status: "sent", acknowledgement });
    } catch (error) {
      results.push({ id: record.id, status: "pending", error: String(error?.message || error) });
      break;
    }
  }
  return Object.freeze(results);
}

/** Fetch and decrypt sanitized v2 Inbox rows using recipient-view surrogates. */
export async function decryptPairwiseInboxRowV2(contactInput, row) {
  const contact = validateContact(contactInput);
  if (!row || row.sender_surrogate !== contact.contact_surrogate) {
    throw new TypeError("Pairwise Inbox row does not belong to this contact.");
  }
  const inboxSeq = decimal(row.inbox_seq, "Inbox sequence", true);
  const senderSeq = decimal(row.sender_seq, "sender sequence", true);
  const payload = row.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.v !== 2 || typeof payload.data !== "string") {
    throw new TypeError("Malformed encrypted pairwise Inbox payload.");
  }
  const direction = contact.local_is_canonical_a ? "b-to-a" : "a-to-b";
  const state = normalizePairwiseKeyState(contact);
  const candidates = getPairwiseDecryptionCandidates(contact);
  const attempts = [];
  const derivedAttempts = [];
  const successful = [];
  let lastCause = null;
  const decryptFailure = reason => {
    const causeName = String(lastCause?.name || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "Error";
    const causeMessage = String(lastCause?.message || "").replace(/[\\r\\n\\t]/g, " ").slice(0, 120);
    const detail = [
      "pairwise_inbox_decrypt_failed",
      "reason=" + reason,
      "key_sha256=" + (attempts.join(",") || "none"),
      "derived_key_sha256=" + (derivedAttempts.join(",") || "none"),
      "direction=" + direction,
      "inbox_seq=" + inboxSeq,
      "sender_seq=" + senderSeq,
      "message_id=" + String(row.message_id).slice(0, 32),
      "sender_surrogate=" + row.sender_surrogate,
      "envelope_v=" + String(payload.v),
      "data_length=" + payload.data.length,
      "contact_role=" + (contact.local_is_canonical_a ? "canonical_a" : "canonical_b"),
      "error_name=" + causeName,
      "error_message=" + (causeMessage || "unavailable")
    ].join(" ");
    const error = new Error(detail);
    error.name = "PairwiseInboxDecryptError";
    error.code = "pairwise_inbox_decrypt_failed";
    error.inbox_seq = inboxSeq;
    error.sender_seq = senderSeq;
    error.message_id = String(row.message_id);
    error.sender_surrogate = row.sender_surrogate;
    error.cause_name = causeName;
    return error;
  };

  if (payload.rotation !== undefined) {
    if (typeof payload.rotation !== "string") throw new TypeError("Malformed Pairwise rotation block.");
    for (const candidate of candidates) {
      try {
        const header = await decryptPairwiseRotationHeaderV2({
          sharedSecret: candidate.secret,
          localIsCanonicalA: contact.local_is_canonical_a,
          senderSeq,
          envelope: payload
        });
        successful.push({ candidate, header });
      } catch (cause) {
        lastCause = cause;
        try {
          attempts.push(await fingerprintKeyMaterial(candidate.secret, "shared-secret"));
          derivedAttempts.push(await fingerprintPairwiseDerivedKey(candidate.secret, direction));
        } catch {
          attempts.push("unavailable");
          derivedAttempts.push("unavailable");
        }
      }
    }
    if (successful.length !== 1) {
      throw decryptFailure(successful.length ? "rotation_header_ambiguous" : "rotation_header_authentication_failed");
    }
    const { candidate, header } = successful[0];
    const privateKeys = state.own_rsa_private_keys;
    const unwrapped = [];
    for (let index = 0; index < privateKeys.length; index++) {
      try {
        const secret = await unwrapPairwiseRotationKey(privateKeys[index].private_key, header.wrapped_symmetric_key);
        unwrapped.push({ secret, index });
      } catch (cause) { lastCause = cause; }
    }
    if (unwrapped.length !== 1) {
      throw decryptFailure(unwrapped.length ? "rotation_rsa_key_ambiguous" : "rotation_rsa_unwrap_failed");
    }
    const next = unwrapped[0];
    let message;
    try {
      message = await decryptPairwiseRotationBodyV2({
        sharedSecret: next.secret,
        localIsCanonicalA: contact.local_is_canonical_a,
        senderSeq,
        envelope: payload
      });
    } catch (cause) {
      lastCause = cause;
      throw decryptFailure("rotation_body_authentication_failed");
    }
    Object.defineProperty(message, "__pairwise_key_transition", {
      value: Object.freeze({
        authenticatedSecret: next.secret,
        rotation: true,
        newSecret: next.secret,
        newPublicKey: header.new_public_key,
        rsaPrivateKeyIndex: next.index
      }),
      enumerable: false
    });
    Object.defineProperty(message, "__pairwise_key_diagnostic", {
      value: Object.freeze({
        slot: "peer-proposed-rotation",
        key_sha256: await fingerprintKeyMaterial(next.secret, "shared-secret"),
        derived_key_sha256: await fingerprintPairwiseDerivedKey(next.secret, direction)
      }),
      enumerable: false
    });
    return message;
  }

  for (const candidate of candidates) {
    try {
      const message = await decryptPairwiseRotationBodyV2({
        sharedSecret: candidate.secret,
        localIsCanonicalA: contact.local_is_canonical_a,
        senderSeq,
        envelope: payload
      });
      successful.push({ candidate, message });
    } catch (cause) {
      lastCause = cause;
      let fingerprint = "unavailable";
      let derivedFingerprint = "unavailable";
      try { fingerprint = await fingerprintKeyMaterial(candidate.secret, "shared-secret"); } catch {}
      try { derivedFingerprint = await fingerprintPairwiseDerivedKey(candidate.secret, direction); } catch {}
      attempts.push(fingerprint);
      derivedAttempts.push(derivedFingerprint);
    }
  }
  if (successful.length !== 1) {
    throw decryptFailure(successful.length ? "message_key_ambiguous" : "message_decrypt_failed");
  }
  const { candidate, message } = successful[0];
  Object.defineProperty(message, "__pairwise_key_transition", {
    value: Object.freeze({ authenticatedSecret: candidate.secret, rotation: false }),
    enumerable: false
  });
  Object.defineProperty(message, "__pairwise_key_diagnostic", {
    value: Object.freeze({
      slot: candidate.locations.map(location => location.queue).join("+"),
      key_sha256: await fingerprintKeyMaterial(candidate.secret, "shared-secret"),
      derived_key_sha256: await fingerprintPairwiseDerivedKey(candidate.secret, direction)
    }),
    enumerable: false
  });
  return message;
}

export async function fetchPairwiseInboxV2(supabase, contacts, afterInboxSeq = "-1", limit = 500) {
  validateRpcClient(supabase);
  if (!Array.isArray(contacts)) throw new TypeError("Pairwise contacts must be an array.");
  const cursor = decimal(afterInboxSeq, "Inbox cursor", true, true);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new TypeError("Invalid pairwise Inbox page size.");
  const bySurrogate = new Map();
  for (const item of contacts) {
    const contact = validateContact(item);
    if (bySurrogate.has(contact.contact_surrogate)) throw new TypeError("Duplicate pairwise contact surrogate.");
    bySurrogate.set(contact.contact_surrogate, contact);
  }
  const { data, error } = await supabase.rpc("fetch_pairwise_inbox_v1", {
    p_after_inbox_seq: cursor,
    p_limit: limit
  });
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Invalid pairwise Inbox response.");
  const result = [];
  let previous = BigInt(cursor);
  for (const row of data) {
    if (!row || row.message_id == null || !SURROGATE_RE.test(row.sender_surrogate)) {
      throw new Error("Malformed pairwise Inbox row.");
    }
    const inboxSeq = decimal(row.inbox_seq, "Inbox sequence", true);
    const seqBig = BigInt(inboxSeq);
    if (seqBig <= previous) throw new Error("Pairwise Inbox rows are not strictly ordered.");
    previous = seqBig;
    if (!row.payload || typeof row.payload !== "object" || Array.isArray(row.payload) ||
        row.payload.v !== 2 || typeof row.payload.data !== "string" ||
        Object.keys(row.payload).some(key => !["v", "data", "push_permission_ciphertext"].includes(key))) {
      throw new Error("Malformed pairwise Inbox payload.");
    }
    const permissionCiphertext = row.payload.push_permission_ciphertext;
    if (permissionCiphertext !== undefined &&
        (typeof permissionCiphertext !== "string" ||
         !/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/.test(permissionCiphertext))) {
      throw new Error("Malformed encrypted pairwise push permission.");
    }
    const senderSeq = decimal(row.sender_seq, "sender sequence", true);
    result.push(Object.freeze({
      message_id: String(row.message_id),
      inbox_seq: inboxSeq,
      sender_surrogate: row.sender_surrogate,
      sender_seq: senderSeq,
      created_at: row.created_at,
      payload: Object.freeze({
        v: row.payload.v,
        data: row.payload.data,
        ...(permissionCiphertext ? { push_permission_ciphertext: permissionCiphertext } : {})
      }),
      ...(permissionCiphertext ? { push_permission_ciphertext: permissionCiphertext } : {})
    }));
  }
  return Object.freeze(result);
}
