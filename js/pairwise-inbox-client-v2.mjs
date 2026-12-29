import {
  enqueuePairwiseOutboxMessage,
  getPairwiseContact,
  updatePairwiseContactRotation,
  savePairwiseOutboxEnvelope,
  markPairwiseOutboxPreparing,
  markPairwiseOutboxSending,
  markPairwiseOutboxBlocked,
  deletePairwiseOutboxMessage,
  listPairwiseOutboxMessages,
  markPairwiseContactDeletionSending,
  deletePairwiseContactDeletionOperation,
  addPairwiseConversationEvent,
  updatePairwiseConversationDeliveryStatus,
  markPairwisePushBootstrapSent
} from "./local-store.js?v=97";
import {
  encryptPairwisePayloadV3,
  decryptPairwiseRotationHeaderV3,
  decryptPairwisePayloadItemsV3,
  extractPairwiseCryptoEnvelopeV3
} from "./pairwise-rotation-envelope-v2.mjs?v=4";
import {
  decryptPairwiseRotationHeaderV2,
  decryptPairwiseRotationBodyV2,
  extractPairwiseCryptoEnvelopeV2
} from "./pairwise-rotation-envelope-legacy-v2.mjs?v=1";
import {
  createPairwiseRotationMaterial,
  unwrapPairwiseRotationKey
} from "./pairwise-rotation-keys-v2.mjs?v=2";
import {
  normalizePairwiseKeyState,
  getPairwiseDecryptionCandidates,
  applyPairwiseIncomingKeyTransition,
  applyPairwiseOutgoingKeyTransition
} from "./pairwise-key-state-v2.mjs?v=2";
import { fingerprintKeyMaterial, fingerprintPairwiseDerivedKey } from "./key-diagnostics.mjs?v=4";

const SURROGATE_RE = /^[0-9a-f]{16}$/;

function validateContactAddress(contact) {
  if (!contact || typeof contact !== "object" || !SURROGATE_RE.test(contact.contact_surrogate)) {
    throw new TypeError("A valid pairwise contact address is required.");
  }
  return contact;
}
function validateContact(contact) {
  validateContactAddress(contact);
  if (typeof contact.local_is_canonical_a !== "boolean" ||
      typeof contact.current_outgoing_secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.current_outgoing_secret)) {
    throw new TypeError("A complete pairwise contact with current outgoing key and canonical role is required.");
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

async function submitEnvelope(supabase, contact, senderSeq, envelope) {
  const { data, error } = await supabase.rpc("submit_pairwise_message_v1", {
    p_contact_surrogate: contact.contact_surrogate, p_sender_seq: senderSeq, p_payload: envelope
  });
  if (error) {
    const failure = error instanceof Error ? error : new Error(String(error?.message || "pairwise_message_submit_failed"));
    failure.pairwiseSubmitAmbiguous = classifyPairwiseSubmitError(error) === "ambiguous";
    throw failure;
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.message_id == null || row.inbox_seq == null || typeof row.created_at !== "string" || Number.isNaN(Date.parse(row.created_at))) {
    const failure = new Error("Invalid pairwise submit acknowledgement."); failure.pairwiseSubmitAmbiguous = true; throw failure;
  }
  return Object.freeze({ message_id: String(row.message_id), inbox_seq: decimal(row.inbox_seq, "Inbox sequence", true), created_at: row.created_at });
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

/** Persist an outgoing message locally. Network submission is owned by the
 * SharedWorker's per-contact queue processor and only runs while SUBSCRIBED. */
export async function queueAndSubmitPairwiseMessageV2(supabase, contactInput, type, body, dedupeKey = null) {
  validateRpcClient(supabase);
  const contact = validateContact(contactInput);
  const queued = await enqueuePairwiseOutboxMessage(contact.contact_surrogate, type, body, dedupeKey);
  if (queued.type === "text" && queued.body && typeof queued.message_id === "string") {
    await addPairwiseConversationEvent({
      id: queued.message_id, contact_surrogate: contact.contact_surrogate,
      type: "text", direction: "outgoing", text: queued.body.text,
      delivery_status: "sending", created_at: new Date(queued.created_at).toISOString()
    });
  }
  return Object.freeze({
    queued: true,
    submitted: false,
    outbox_id: queued.id,
    message_id: queued.message_id || queued.body?.message_id || null
  });
}

function classifyPairwiseSubmitError(error) {
  const status = Number(error?.status ?? error?.statusCode ?? error?.context?.status);
  if (status === 408 || status >= 500) return "ambiguous";
  if (status >= 400 && status < 500) return "definitive";
  if (error?.code) {
    const code = String(error.code).toUpperCase();
    if (/^(FETCH_ERROR|NETWORK_ERROR|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ECONNABORTED|UND_ERR_.*TIMEOUT|UND_ERR_SOCKET)$/.test(code)) return "ambiguous";
    return "definitive";
  }
  const failureName = String(error?.name || "");
  const failureText = String(error?.message || "");
  const causeName = String(error?.cause?.name || "");
  const causeText = String(error?.cause?.message || "");
  if (/FetchError|NetworkError|TimeoutError|RelayError/i.test(failureName) ||
      failureName === "AbortError" ||
      ((failureName === "TypeError" || causeName === "TypeError" || causeName === "AbortError") &&
       /fetch|network|load failed|timeout|connection/i.test(failureText + " " + causeText))) {
    return "ambiguous";
  }
  return error?.pairwiseSubmitAmbiguous === true ? "ambiguous" : "definitive";
}

/** Rebuild the head envelope from its retained plaintext body. It remains
 * replaceable until the separate atomic transition to sending. */
const rotationPreparationByContact = new Map();

const PAIRWISE_OUTGOING_ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

async function preparePairwiseOutboxEnvelope(contact, queued, preparePermission = null) {
  if (queued.status !== "preparing") return queued;
  if (!queued.body || typeof queued.body !== "object") {
    throw new Error("pairwise_outbox_preparing_body_missing");
  }

  const contactId = contact.contact_surrogate;
  const active = rotationPreparationByContact.get(contactId) || Promise.resolve();
  const operation = active.then(async () => {
    let stored = await getPairwiseContact(contactId);
    if (!stored) throw new Error("Pairwise contact disappeared before Outbox preparation.");

    const hasPendingRotation = !!stored.pending_rotation_header;
    if (hasPendingRotation &&
        (typeof stored.pending_rotation_secret !== "string" ||
         typeof stored.pending_outgoing_secret !== "string" ||
         typeof stored.pending_outgoing_rsa_public_key !== "string" ||
         !stored.pending_outgoing_rsa_private_key)) {
      throw new Error("pairwise_pending_rotation_state_incomplete");
    }

    // A contact without the peer's RSA key can still send ordinary Pairwise
    // messages. Rotation becomes possible after the authenticated link installs it.
    if (typeof stored.peer_rsa_public_key === "string") {
      const createdAt = stored.outgoing_key_created_at;
      const timestampMissing = createdAt === undefined || createdAt === null;
      if (!timestampMissing && (!Number.isSafeInteger(createdAt) || createdAt < 0)) {
        throw new Error("pairwise_outgoing_key_created_at_invalid");
      }
      const now = Date.now();
      const intervalElapsed = timestampMissing || now - createdAt >= PAIRWISE_OUTGOING_ROTATION_INTERVAL_MS;
      // A pending key is already the candidate for this message. Reuse it while
      // it is fresh; if preparation is repeated after the interval, replace it
      // from the last key the peer could actually know.
      const shouldRotate = hasPendingRotation
        ? intervalElapsed
        : (stored.outgoing_rotation_required !== false || intervalElapsed);

      if (shouldRotate) {
        const previousOutgoing = hasPendingRotation
          ? stored.pending_rotation_secret
          : stored.current_outgoing_secret;
        let rotationBase = stored;
        if (hasPendingRotation) {
          // The pending RSA key was never sent (we are still in preparing).
          // Remove it before generating its replacement; the prior RSA history
          // remains the only history the peer could have learned.
          const priorKeys = (stored.own_rsa_private_keys || [])
            .filter(item => item.public_key !== stored.pending_outgoing_rsa_public_key);
          const latestPriorKey = priorKeys.at(-1) || null;
          rotationBase = {
            ...stored,
            current_outgoing_secret: previousOutgoing,
            own_rsa_private_keys: priorKeys,
            own_rsa_public_key: latestPriorKey?.public_key || null,
            own_rsa_private_key: latestPriorKey?.private_key || null
          };
        }
        const generated = await createPairwiseRotationMaterial(stored.peer_rsa_public_key);
        const generatedAt = Date.now();
        const transitioned = applyPairwiseOutgoingKeyTransition(rotationBase, {
          newSecret: generated.symmetricKey,
          newPublicKey: generated.newPublicKey,
          newPrivateKey: generated.newPrivateKey
        });
        await updatePairwiseContactRotation(contactId, {
          current_outgoing_secret: transitioned.current_outgoing_secret,
          own_rsa_public_key: transitioned.own_rsa_public_key,
          own_rsa_private_key: transitioned.own_rsa_private_key,
          own_rsa_private_keys: transitioned.own_rsa_private_keys,
          pending_rotation_secret: previousOutgoing,
          pending_rotation_header: {
            wrapped_symmetric_key: generated.wrappedSymmetricKey,
            new_public_key: generated.newPublicKey
          },
          pending_outgoing_secret: generated.symmetricKey,
          pending_outgoing_rsa_public_key: generated.newPublicKey,
          pending_outgoing_rsa_private_key: generated.newPrivateKey,
          outgoing_key_created_at: generatedAt
        });
        stored = await getPairwiseContact(contactId);
        if (!stored) throw new Error("Pairwise contact disappeared after Outbox key preparation.");
      }
    }

    const rotating = typeof stored.pending_rotation_secret === "string" &&
      typeof stored.pending_outgoing_secret === "string" &&
      !!stored.pending_rotation_header;
    const message = { type: queued.type, seq: queued.sequence, body: queued.body };
    const permissions = [];
    if (typeof preparePermission === "function") {
      const permissionToken = await preparePermission();
      if (typeof permissionToken === "string" && permissionToken) permissions.push({ type: "push_permission", token: permissionToken });
    }
    const envelope = await encryptPairwisePayloadV3({
      symmetricKey: rotating ? stored.pending_outgoing_secret : stored.current_outgoing_secret,
      localIsCanonicalA: stored.local_is_canonical_a, message,
      senderSeq: decimal(queued.sender_seq, "sender sequence", true),
      rotationHeader: rotating ? stored.pending_rotation_header : null,
      previousSymmetricKey: rotating ? stored.pending_rotation_secret : null,
      permissions
    });
    const outgoingSecret = rotating ? stored.pending_outgoing_secret : stored.current_outgoing_secret;
    try {
      const keyFingerprint = await fingerprintKeyMaterial(outgoingSecret, "symmetric-key");
      const direction = stored.local_is_canonical_a ? "a-to-b" : "b-to-a";
      const derivedFingerprint = await fingerprintPairwiseDerivedKey(outgoingSecret, direction);
      console.info("[Pairwise key fingerprint] outgoing prepared " + JSON.stringify({
        contact: contactId.slice(0, 8), direction,
        key_sha256: keyFingerprint, derived_key_sha256: derivedFingerprint,
        rotation: rotating, sender_seq: String(queued.sender_seq)
      }));
    } catch {}
    return savePairwiseOutboxEnvelope(queued.id, envelope);
  });
  const settled = operation.finally(() => {
    if (rotationPreparationByContact.get(contactId) === settled) {
      rotationPreparationByContact.delete(contactId);
    }
  });
  rotationPreparationByContact.set(contactId, settled);
  return settled;
}


/** Send the head item only. Its exact ciphertext, sender_seq and optional push
 * target are persisted before the request and reused unchanged after ambiguity. */
export async function submitPairwiseOutboxMessageV2(supabase, contactInput, queuedInput, isContactBeingDeleted = () => false) {
  validateRpcClient(supabase);
  const contact = validateContactAddress(contactInput);
  if (!queuedInput || typeof queuedInput !== "object" ||
      queuedInput.contact_surrogate !== contact.contact_surrogate ||
      typeof queuedInput.id !== "string") {
    throw new TypeError("A matching pairwise outbox item is required.");
  }
  const queued = queuedInput;
  if (queued.status !== "sending") {
    throw new Error("pairwise_outbox_head_is_not_sending");
  }
  if (queued.sender_seq == null) {
    throw new Error("pairwise_outbox_missing_sender_seq");
  }
  const senderSeq = decimal(queued.sender_seq, "sender sequence", true);
  if (!queued.payload || queued.payload.v !== 3 || !Array.isArray(queued.payload.items)) {
    throw new Error("pairwise_outbox_sending_envelope_missing");
  }
  let acknowledgement;
  try { acknowledgement = await submitEnvelope(supabase, contact, senderSeq, queued.payload); }
  catch (error) { error.pairwiseSubmitAmbiguous = classifyPairwiseSubmitError(error) === "ambiguous"; throw error; }
  try {
    if (!isContactBeingDeleted() && queued.payload.items[0]?.type === "rotation") {
      const latestContact = await getPairwiseContact(contact.contact_surrogate);
      if (latestContact?.pending_rotation_header) {
        await updatePairwiseContactRotation(contact.contact_surrogate, {
          outgoing_rotation_required: false,
          pending_rotation_header: null,
          pending_rotation_secret: null,
          pending_outgoing_secret: null,
          pending_outgoing_rsa_public_key: null,
          pending_outgoing_rsa_private_key: null
        });
      }
    }
    if (!isContactBeingDeleted()) {
      if (queued.payload.items.some(item => item.type === "permissions")) await markPairwisePushBootstrapSent(contact.contact_surrogate);
      if (queued.type === "text" && typeof queued.message_id === "string") {
        await updatePairwiseConversationDeliveryStatus(
          contact.contact_surrogate, queued.message_id, "sent", acknowledgement.created_at
        );
      }
    }
    await deletePairwiseOutboxMessage(queued.id);
  } catch (error) {
    // The server acknowledged the immutable Inbox insert. A local cleanup
    // failure is therefore safe to resolve by retrying the same sending head.
    error.pairwiseSubmitAmbiguous = true;
    throw error;
  }
  return Object.freeze({
    ...acknowledgement,
    outbox_id: queued.id,
    type: queued.type,
    call_id: queued.call_id || null,
    push_call_id: queued.type === "text" ? queued.message_id : queued.call_id || null
  });
}

/** Drain one contact in strict sequence. A preparing or ambiguous head
 * blocks later items until a later SUBSCRIBED pass can safely resume it. */
export async function retryPairwiseOutboxMessagesV2(supabase, contactInput, requestPushTarget = null, accessTokenValue = null, isSubscribed = () => true, processContactDeletion = null, isContactBeingDeleted = () => false) {
  validateRpcClient(supabase);
  const contact = validateContactAddress(contactInput);
  const results = [];
  let bootstrapSent = !!contact.push_bootstrap_sent_at;
  while (true) {
    if (!isSubscribed()) break;
    const records = await listPairwiseOutboxMessages(contact.contact_surrogate);
    const record = records[0];
    if (!record) break;
    const deletionQueued = records.some(item => item.operation === "delete_contact");
    if (record.blocked_at) {
      if (deletionQueued && record.operation !== "delete_contact") {
        try {
          await deletePairwiseOutboxMessage(record.id);
          results.push({ id: record.id, status: "discarded", reason: "definitive_rejection_before_contact_deletion" });
          continue;
        } catch (error) {
          results.push({ id: record.id, status: "blocked", error: String(error?.message || error) });
          break;
        }
      }
      results.push({ id: record.id, status: "blocked", reason: record.blocked_reason || "definitive_submit_rejection" });
      break;
    }
    if (record.operation === "delete_contact") {
      if (typeof processContactDeletion !== "function") {
        results.push({ id: record.id, status: "blocked", reason: "delete_contact_dispatcher_missing" });
        break;
      }
      try {
        await markPairwiseContactDeletionSending(contact.contact_surrogate);
        if (!isSubscribed()) break;
        await processContactDeletion(contact.contact_surrogate);
        await deletePairwiseContactDeletionOperation(contact.contact_surrogate);
        results.push({ id: record.id, status: "deleted" });
      } catch (error) {
        const ambiguous = error?.pairwiseSubmitAmbiguous === true;
        if (!ambiguous) {
          try { await markPairwiseOutboxBlocked(record.id, String(error?.message || error)); }
          catch (persistError) {
            results.push({ id: record.id, status: "blocked", error: String(persistError?.message || persistError) });
            break;
          }
        }
        results.push({
          id: record.id,
          status: ambiguous ? "ambiguous" : "blocked",
          error: String(error?.message || error)
        });
        break;
      }
      continue;
    }
    if (record.sender_seq == null) {
      results.push({ id: record.id, status: "blocked", reason: "missing_sender_seq" });
      break;
    }
    let sendRecord = record;
    let sendContact = contact;
    if (record.status === "pending" || record.status === "preparing") {
      try {
        if (sendRecord.status === "pending") {
          sendRecord = await markPairwiseOutboxPreparing(sendRecord.id);
        }
        sendContact = await getPairwiseContact(contact.contact_surrogate) || contact;
        validateContact(sendContact);
        // Message assembly decides whether this real outgoing message carries
        // a rotation. The resulting key state and exact envelope are durable
        // before the separate immutable sending boundary.
        sendRecord = await preparePairwiseOutboxEnvelope(sendContact, sendRecord, async () => {
          if (bootstrapSent || typeof requestPushTarget !== "function") return null;
          const signedEncryptedPushTarget = await requestPushTarget();
          if (typeof signedEncryptedPushTarget !== "string" || !signedEncryptedPushTarget) return null;
          if (typeof supabase?.functions?.invoke !== "function" || typeof accessTokenValue !== "string" || accessTokenValue.length < 20)
            throw new Error("Permission creation Edge Function is not available.");
          const { data, error } = await supabase.functions.invoke("create-permission", {
            body: { permission_name: "push_permission", contact_surrogate: contact.contact_surrogate, signed_encrypted_push_target: signedEncryptedPushTarget },
            headers: { Authorization: "Bearer " + accessTokenValue }
          });
          if (error) throw error;
          if (data?.ok !== true) throw new Error(data?.error || "push_permission_creation_failed");
          return data.permission_ciphertext ?? null;
        });
        if (!isSubscribed()) break;
        sendRecord = await markPairwiseOutboxSending(sendRecord.id);
      } catch (error) {
        results.push({
          id: record.id,
          status: "preparing",
          reason: String(error?.message || error)
        });
        break;
      }
    } else if (record.status !== "sending") {
      results.push({ id: record.id, status: "blocked", reason: "invalid_outbox_status" });
      break;
    }
    if (!isSubscribed()) break;
    try {
      const acknowledgement = await submitPairwiseOutboxMessageV2(supabase, sendContact, sendRecord, isContactBeingDeleted);
      if (sendRecord.payload?.items?.some(item => item.type === "permissions")) bootstrapSent = true;
      results.push({ id: record.id, status: "sent", acknowledgement });
    } catch (error) {
      const ambiguous = error?.pairwiseSubmitAmbiguous === true;
      if (!ambiguous && deletionQueued) {
        try {
          await deletePairwiseOutboxMessage(record.id);
          results.push({ id: record.id, status: "discarded", reason: "definitive_rejection_before_contact_deletion" });
          continue;
        } catch (cleanupError) {
          results.push({ id: record.id, status: "blocked", error: String(cleanupError?.message || cleanupError) });
          break;
        }
      }
      if (!ambiguous) {
        try {
          // A definitive rejection means this exact envelope was not accepted.
          // Keep the original body and sequences, discard the prepared data,
          // and wait for the next SUBSCRIBED before rebuilding it.
          await markPairwiseOutboxPreparing(record.id);
          results.push({
            id: record.id,
            status: "preparing",
            reason: String(error?.message || error)
          });
        } catch (resetError) {
          try { await markPairwiseOutboxBlocked(record.id, String(resetError?.message || resetError)); }
          catch {}
          results.push({
            id: record.id,
            status: "blocked",
            error: String(resetError?.message || resetError)
          });
        }
        break;
      }
      results.push({
        id: record.id,
        status: "ambiguous",
        error: String(error?.message || error)
      });
      break;
    }
  }
  return Object.freeze(results);
}

/** Fetch and decrypt sanitized v2 Inbox rows using recipient-view surrogates. */
async function decryptLegacyPairwiseInboxRowV2(contact, row) {
  const inboxSeq = decimal(row.inbox_seq, "Inbox sequence", true);
  const senderSeq = decimal(row.sender_seq, "sender sequence", true);
  const envelope = extractPairwiseCryptoEnvelopeV2(row.payload);
  const direction = contact.local_is_canonical_a ? "b-to-a" : "a-to-b";
  const candidates = getPairwiseDecryptionCandidates(contact);
  const state = normalizePairwiseKeyState(contact);
  let lastCause = null;
  const attempts = [], derivedAttempts = [];
  const rememberFailure = async candidate => {
    try {
      attempts.push(await fingerprintKeyMaterial(candidate.secret, "symmetric-key"));
      derivedAttempts.push(await fingerprintPairwiseDerivedKey(candidate.secret, direction));
    } catch { attempts.push("unavailable"); derivedAttempts.push("unavailable"); }
  };
  let message = null;
  let transition = null;
  let diagnostic = null;
  if (typeof envelope.rotation === "string") {
    const headers = [];
    for (const candidate of candidates) {
      try {
        headers.push({
          candidate,
          header: await decryptPairwiseRotationHeaderV2({
            symmetricKey: candidate.secret, localIsCanonicalA: contact.local_is_canonical_a,
            senderSeq, envelope
          })
        });
      } catch (cause) { lastCause = cause; await rememberFailure(candidate); }
    }
    if (headers.length !== 1) {
      const error = new Error("pairwise_inbox_legacy_v2_rotation_header_failed inbox_seq=" + inboxSeq +
        " sender_seq=" + senderSeq + " key_sha256=" + (attempts.join(",") || "none") +
        " derived_key_sha256=" + (derivedAttempts.join(",") || "none"));
      error.name = "PairwiseInboxDecryptError"; error.code = "pairwise_inbox_decrypt_failed";
      throw error;
    }
    const { candidate, header } = headers[0];
    const unwrapped = [];
    for (let index = 0; index < state.own_rsa_private_keys.length; index++) {
      try {
        unwrapped.push({
          secret: await unwrapPairwiseRotationKey(state.own_rsa_private_keys[index].private_key, header.wrapped_symmetric_key),
          index
        });
      } catch (cause) { lastCause = cause; }
    }
    if (unwrapped.length !== 1) throw new Error("pairwise_inbox_legacy_v2_rotation_rsa_unwrap_failed");
    const next = unwrapped[0];
    message = await decryptPairwiseRotationBodyV2({
      symmetricKey: next.secret, localIsCanonicalA: contact.local_is_canonical_a, senderSeq, envelope
    });
    transition = Object.freeze({
      authenticatedSecret: candidate.secret, rotation: true, newSecret: next.secret,
      newPublicKey: header.new_public_key, rsaPrivateKeyIndex: next.index
    });
    diagnostic = Object.freeze({
      slot: "legacy-v2-peer-proposed",
      key_sha256: await fingerprintKeyMaterial(next.secret, "symmetric-key"),
      derived_key_sha256: await fingerprintPairwiseDerivedKey(next.secret, direction)
    });
  } else {
    const successful = [];
    for (const candidate of candidates) {
      try {
        successful.push({
          candidate,
          message: await decryptPairwiseRotationBodyV2({
            symmetricKey: candidate.secret, localIsCanonicalA: contact.local_is_canonical_a,
            senderSeq, envelope
          })
        });
      } catch (cause) { lastCause = cause; await rememberFailure(candidate); }
    }
    if (successful.length !== 1) {
      const error = new Error("pairwise_inbox_legacy_v2_message_failed inbox_seq=" + inboxSeq +
        " sender_seq=" + senderSeq + " key_sha256=" + (attempts.join(",") || "none") +
        " derived_key_sha256=" + (derivedAttempts.join(",") || "none"));
      error.name = "PairwiseInboxDecryptError"; error.code = "pairwise_inbox_decrypt_failed";
      throw error;
    }
    const found = successful[0];
    message = found.message;
    transition = Object.freeze({ authenticatedSecret: found.candidate.secret, rotation: false });
    diagnostic = Object.freeze({
      slot: found.candidate.locations.map(location => location.queue).join("+"),
      key_sha256: await fingerprintKeyMaterial(found.candidate.secret, "symmetric-key"),
      derived_key_sha256: await fingerprintPairwiseDerivedKey(found.candidate.secret, direction)
    });
  }
  const legacyPermission = row.payload?.push_permission_ciphertext;
  const permissions = typeof legacyPermission === "string"
    ? [{ type: "push_permission", token: legacyPermission }]
    : [];
  Object.defineProperty(message, "__pairwise_permissions", { value: permissions, enumerable: false });
  Object.defineProperty(message, "__pairwise_key_transition", { value: transition, enumerable: false });
  Object.defineProperty(message, "__pairwise_key_diagnostic", { value: diagnostic, enumerable: false });
  return message;
}

export async function decryptPairwiseInboxRowV2(contactInput, row) {
  const contact = validateContact(contactInput);
  if (!row || row.sender_surrogate !== contact.contact_surrogate) throw new TypeError("Pairwise Inbox row does not belong to this contact.");
  const inboxSeq = decimal(row.inbox_seq, "Inbox sequence", true);
  const senderSeq = decimal(row.sender_seq, "sender sequence", true);
  if (row.payload?.v === 2) return decryptLegacyPairwiseInboxRowV2(contact, row);
  const payload = extractPairwiseCryptoEnvelopeV3(row.payload);
  const direction = contact.local_is_canonical_a ? "b-to-a" : "a-to-b";
  const state = normalizePairwiseKeyState(contact);
  const candidates = getPairwiseDecryptionCandidates(contact);
  const attempts = [], derivedAttempts = [];
  let lastCause = null;
  const decryptFailure = reason => {
    const causeName = String(lastCause?.name || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40) || "Error";
    const causeMessage = String(lastCause?.message || "").replace(/[\\r\\n\\t]/g, " ").slice(0, 120);
    const error = new Error([
      "pairwise_inbox_decrypt_failed", "reason=" + reason,
      "key_sha256=" + (attempts.join(",") || "none"),
      "derived_key_sha256=" + (derivedAttempts.join(",") || "none"),
      "direction=" + direction, "inbox_seq=" + inboxSeq, "sender_seq=" + senderSeq,
      "message_id=" + String(row.message_id).slice(0, 32), "sender_surrogate=" + row.sender_surrogate,
      "envelope_v=" + String(payload.v), "item_count=" + payload.items.length,
      "contact_role=" + (contact.local_is_canonical_a ? "canonical_a" : "canonical_b"),
      "error_name=" + causeName, "error_message=" + (causeMessage || "unavailable")
    ].join(" "));
    error.name = "PairwiseInboxDecryptError"; error.code = "pairwise_inbox_decrypt_failed";
    error.inbox_seq = inboxSeq; error.sender_seq = senderSeq;
    error.message_id = String(row.message_id); error.sender_surrogate = row.sender_surrogate;
    error.cause_name = causeName;
    return error;
  };
  const rotationItem = payload.items[0]?.type === "rotation" ? payload.items[0] : null;
  if (rotationItem) {
    const successful = [];
    for (const candidate of candidates) {
      try {
        const header = await decryptPairwiseRotationHeaderV3({
          symmetricKey: candidate.secret, localIsCanonicalA: contact.local_is_canonical_a,
          senderSeq, item: rotationItem
        });
        successful.push({ candidate, header });
      } catch (cause) {
        lastCause = cause;
        try {
          attempts.push(await fingerprintKeyMaterial(candidate.secret, "symmetric-key"));
          derivedAttempts.push(await fingerprintPairwiseDerivedKey(candidate.secret, direction));
        } catch { attempts.push("unavailable"); derivedAttempts.push("unavailable"); }
      }
    }
    if (successful.length !== 1) throw decryptFailure(successful.length ? "rotation_header_ambiguous" : "rotation_header_authentication_failed");
    const { candidate, header } = successful[0];
    const unwrapped = [];
    const privateKeys = state.own_rsa_private_keys;
    for (let index = 0; index < privateKeys.length; index++) {
      try { unwrapped.push({ secret: await unwrapPairwiseRotationKey(privateKeys[index].private_key, header.wrapped_symmetric_key), index }); }
      catch (cause) { lastCause = cause; }
    }
    if (unwrapped.length !== 1) throw decryptFailure(unwrapped.length ? "rotation_rsa_key_ambiguous" : "rotation_rsa_unwrap_failed");
    const next = unwrapped[0];
    let decrypted;
    try {
      decrypted = await decryptPairwisePayloadItemsV3({
        symmetricKey: next.secret, localIsCanonicalA: contact.local_is_canonical_a,
        senderSeq, envelope: payload, rotationCiphertext: rotationItem.data
      });
    } catch (cause) { lastCause = cause; throw decryptFailure("rotation_payload_authentication_failed"); }
    const message = decrypted.message;
    Object.defineProperty(message, "__pairwise_permissions", { value: decrypted.permissions, enumerable: false });
    Object.defineProperty(message, "__pairwise_key_transition", {
      value: Object.freeze({
        authenticatedSecret: candidate.secret, rotation: true, newSecret: next.secret,
        newPublicKey: header.new_public_key, rsaPrivateKeyIndex: next.index
      }), enumerable: false
    });
    Object.defineProperty(message, "__pairwise_key_diagnostic", {
      value: Object.freeze({
        slot: "peer-proposed", key_sha256: await fingerprintKeyMaterial(next.secret, "symmetric-key"),
        derived_key_sha256: await fingerprintPairwiseDerivedKey(next.secret, direction)
      }), enumerable: false
    });
    return message;
  }
  const successful = [];
  for (const candidate of candidates) {
    try {
      const decrypted = await decryptPairwisePayloadItemsV3({
        symmetricKey: candidate.secret, localIsCanonicalA: contact.local_is_canonical_a,
        senderSeq, envelope: payload
      });
      successful.push({ candidate, ...decrypted });
    } catch (cause) {
      lastCause = cause;
      let fingerprint = "unavailable", derivedFingerprint = "unavailable";
      try { fingerprint = await fingerprintKeyMaterial(candidate.secret, "symmetric-key"); } catch {}
      try { derivedFingerprint = await fingerprintPairwiseDerivedKey(candidate.secret, direction); } catch {}
      attempts.push(fingerprint); derivedAttempts.push(derivedFingerprint);
    }
  }
  if (successful.length !== 1) throw decryptFailure(successful.length ? "message_key_ambiguous" : "message_decrypt_failed");
  const { candidate, message, permissions } = successful[0];
  Object.defineProperty(message, "__pairwise_permissions", { value: permissions, enumerable: false });
  Object.defineProperty(message, "__pairwise_key_transition", {
    value: Object.freeze({ authenticatedSecret: candidate.secret, rotation: false }), enumerable: false
  });
  Object.defineProperty(message, "__pairwise_key_diagnostic", {
    value: Object.freeze({
      slot: candidate.locations.map(location => location.queue).join("+"),
      key_sha256: await fingerprintKeyMaterial(candidate.secret, "symmetric-key"),
      derived_key_sha256: await fingerprintPairwiseDerivedKey(candidate.secret, direction)
    }), enumerable: false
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
    let payload;
    if (row.payload?.v === 2) {
      const legacy = extractPairwiseCryptoEnvelopeV2(row.payload);
      const permission = row.payload.push_permission_ciphertext;
      if (permission !== undefined &&
          (typeof permission !== "string" ||
           !/^v2(?:\.push_permission)?\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{86}$/.test(permission))) {
        throw new Error("Malformed legacy Pairwise push permission.");
      }
      payload = Object.freeze({ ...legacy, ...(permission ? { push_permission_ciphertext: permission } : {}) });
    } else {
      payload = extractPairwiseCryptoEnvelopeV3(row.payload);
    }
    const senderSeq = decimal(row.sender_seq, "sender sequence", true);
    result.push(Object.freeze({
      message_id: String(row.message_id),
      inbox_seq: inboxSeq,
      sender_surrogate: row.sender_surrogate,
      sender_seq: senderSeq,
      created_at: row.created_at,
      payload
    }));
  }
  return Object.freeze(result);
}
