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
} from "./local-store.js?v=66";
import {
  encryptPairwiseEnvelopeV2,
  decryptPairwiseEnvelopeV2
} from "./pairwise-envelope-v2.mjs?v=3";
import { fingerprintKeyMaterial, fingerprintPairwiseDerivedKey } from "./key-diagnostics.mjs?v=3";
import { createPairwiseRotationRequest } from "./pairwise-key-rotation-v2.mjs?v=1";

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

async function preparePairwiseRotationForOutgoing(contact, type) {
  if (type === "rotation_request" || type === "rotation_response") return null;
  const contactId = contact.contact_surrogate;
  const active = rotationPreparationByContact.get(contactId) || Promise.resolve();
  const operation = active.then(async () => {
    const stored = await getPairwiseContact(contactId);
    if (!stored) throw new Error("Pairwise contact disappeared before key rotation.");
    if (stored.rotation_request_id && stored.rotation_request_public_key &&
        stored.rotation_request_private_key) {
      return stored.rotation_request_sent_at ? null : {
        request_id: stored.rotation_request_id,
        public_key: stored.rotation_request_public_key
      };
    }
    if (stored.pending_secret) return null;
    const createdAt = Date.parse(stored.shared_secret_created_at || stored.created_at || "");
    if (!Number.isFinite(createdAt) || Date.now() - createdAt < 24 * 60 * 60 * 1000) return null;
    const generated = await createPairwiseRotationRequest();
    await updatePairwiseContactRotation(contactId, {
      rotation_request_id: generated.request.request_id,
      rotation_request_public_key: generated.request.public_key,
      rotation_request_private_key: generated.privateKey
    });
    return generated.request;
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
  const contact = validateContact(contactInput);
  const rotationRequest = await preparePairwiseRotationForOutgoing(contact, type);
  if (rotationRequest) {
    await queueAndSubmitPairwiseMessageV2(
      supabase, contact, "rotation_request", rotationRequest,
      "rotation-request:" + rotationRequest.request_id, pushBootstrap
    );
  }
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
  const contact = validateContact(contactInput);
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
    envelope = await encryptPairwiseEnvelopeV2({
      sharedSecret: contact.shared_secret,
      localIsCanonicalA: contact.local_is_canonical_a,
      message
    });
    queued = await savePairwiseOutboxEnvelope(queued.id, envelope);
  } else if (queued.status !== "pending" || !envelope || envelope.v !== 2) {
    throw new Error("pairwise_outbox_requires_reencrypt");
  }
  const acknowledgement = await submitEnvelope(supabase, contact, senderSeq, envelope, pushBootstrap);
  if (queued.type === "rotation_request") {
    await updatePairwiseContactRotation(contact.contact_surrogate, {
      rotation_request_sent_at: new Date().toISOString()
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
export async function retryPairwiseOutboxMessagesV2(supabase, contactInput) {
  validateRpcClient(supabase);
  const contact = validateContact(contactInput);
  const records = await listPairwiseOutboxMessages(contact.contact_surrogate);
  const results = [];
  for (const record of records) {
    if (record.status === "legacy_requires_reencrypt" ||
        (record.sender_seq == null && !(record.status === "preparing" && record.body && typeof record.body === "object"))) {
      results.push({ id: record.id, status: "blocked", reason: "legacy_requires_reencrypt" });
      continue;
    }
    try {
      const acknowledgement = await submitPairwiseOutboxMessageV2(supabase, contact, record);
      results.push({ id: record.id, status: "sent", acknowledgement });
    } catch (error) {
      results.push({ id: record.id, status: "pending", error: String(error?.message || error) });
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
  const candidates = [
    { slot: "current", secret: contact.shared_secret },
    { slot: "pending", secret: contact.pending_secret },
    { slot: "previous", secret: contact.previous_secret }
  ].filter(item => typeof item.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(item.secret));
  const attempts = [];
  let lastCause = null;
  for (const candidate of candidates) {
    try {
      const message = await decryptPairwiseEnvelopeV2({
        sharedSecret: candidate.secret,
        localIsCanonicalA: contact.local_is_canonical_a,
        envelope: { v: payload.v, data: payload.data }
      });
      Object.defineProperty(message, "__pairwise_key_slot", {
        value: candidate.slot, enumerable: false, configurable: false
      });
      const fingerprint = await fingerprintKeyMaterial(candidate.secret, "shared-secret");
      const derivedFingerprint = await fingerprintPairwiseDerivedKey(candidate.secret, direction);
      message.__pairwise_key_diagnostic = Object.freeze({
        slot: candidate.slot, key_sha256: fingerprint, derived_key_sha256: derivedFingerprint
      });
      return message;
    } catch (cause) {
      lastCause = cause;
      let keyFingerprint = "unavailable";
      let derivedKeyFingerprint = "unavailable";
      try { keyFingerprint = await fingerprintKeyMaterial(candidate.secret, "shared-secret"); } catch {}
      try { derivedKeyFingerprint = await fingerprintPairwiseDerivedKey(candidate.secret, direction); } catch {}
      attempts.push(candidate.slot + ":" + keyFingerprint + ":" + derivedKeyFingerprint);
    }
  }
  const cause = lastCause || new Error("No valid Pairwise decryption key is available.");
  const errorName = String(cause?.name || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "Error";
  const errorMessage = String(cause?.message || "").replace(/[\r\n\t]/g, " ").slice(0, 120);
  const diagnostic = [
    "pairwise_inbox_decrypt_failed",
    "key_attempts=" + (attempts.join(",") || "none"),
    "direction=" + direction,
    "inbox_seq=" + inboxSeq,
    "sender_seq=" + senderSeq,
    "message_id=" + String(row.message_id).slice(0, 32),
    "sender_surrogate=" + row.sender_surrogate,
    "envelope_v=" + String(payload.v),
    "data_length=" + payload.data.length,
    "contact_role=" + (contact.local_is_canonical_a ? "canonical_a" : "canonical_b"),
    "error_name=" + errorName,
    "error_message=" + (errorMessage || "unavailable")
  ].join(" ");
  const failure = new Error(diagnostic);
  failure.name = "PairwiseInboxDecryptError";
  failure.code = "pairwise_inbox_decrypt_failed";
  failure.inbox_seq = inboxSeq;
  failure.sender_seq = senderSeq;
  failure.message_id = String(row.message_id);
  failure.sender_surrogate = row.sender_surrogate;
  failure.cause_name = errorName;
  throw failure;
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
