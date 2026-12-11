import { resolveSupabaseInboxSenderGrant } from "./supabase-inbox-grant-domain.mjs?v=2";
import { validateSupabaseProtocolPayload } from "./supabase-inbox-protocol-domain.mjs";
import { createPendingKeyPromotion } from "./supabase-key-rotation.mjs";

const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function encodeBase64Url(value) {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function decodeBase64Url(value) {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function authorize({ payload, localUserId, getContact, resolveGrant, onDebug }) {
  return resolveSupabaseInboxSenderGrant({
    payload,
    localUserId,
    getPeerIdentity: async peerId => {
      const contact = await getContact(peerId);
      if (!contact || typeof contact.invitation_id !== "string" || !SECRET_RE.test(contact.invitation_id)) {
        throw new Error("Контакт не найден или у него отсутствует общий ключ.");
      }
      return { user_id: contact.user_id };
    },
    resolveGrant,
    onDebug
  });
}

/**
 * Runs incoming key-rotation protocol state transitions in the SharedWorker.
 * The caller remains responsible only for publishing a returned rotation response.
 */
export async function processSupabaseInboxKeyRotation({
  type, payload, localUserId, getContact, updateContact, resolveGrant,
  cryptoImpl = globalThis.crypto, now = Date.now(), onDebug = () => {}, publishRotationResponse = null
} = {}) {
  if (typeof localUserId !== "string" || typeof getContact !== "function" ||
      typeof updateContact !== "function" || typeof resolveGrant !== "function" ||
      !payload || !validateSupabaseProtocolPayload(type, payload, now) ||
      payload.to !== localUserId || typeof payload.from !== "string" ||
      payload.from === localUserId) {
    return { ok: false, code: "INVALID_PROTOCOL_PAYLOAD" };
  }

  const grant = await authorize({ payload, localUserId, getContact, resolveGrant, onDebug });
  if (!grant.ok) return { ok: false, code: grant.code || "GRANT_REJECTED" };

  const peer = payload.from;
  const request = payload.rotation_request;
  if (request) {
    let contact = await getContact(peer);
    if (!contact) return { ok: false, code: "CONTACT_NOT_FOUND" };

    if (contact.rotation_id && contact.rotation_private_key) {
      if (localUserId < peer) return { ok: true, rotationIgnored: "LOCAL_ROTATION_WINS" };
      await updateContact(peer, {
        rotation_id: null, rotation_public_key: null, rotation_private_key: null, rotation_started_at: null
      });
      contact = await getContact(peer);
    }

    if (contact.pending_secret && contact.pending_rotation_id !== request.rotation_id) {
      return { ok: true, rotationIgnored: "OTHER_PENDING_ROTATION_EXISTS" };
    }

    let encryptedKey = contact.rotation_response_id === request.rotation_id
      ? contact.rotation_response_ciphertext : null;
    if (typeof encryptedKey !== "string" || !encryptedKey) {
      const publicKey = await cryptoImpl.subtle.importKey(
        "spki", decodeBase64Url(request.public_key),
        { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]
      );
      const next = cryptoImpl.getRandomValues(new Uint8Array(32));
      try {
        encryptedKey = encodeBase64Url(new Uint8Array(await cryptoImpl.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, next)));
        const pendingSecret = encodeBase64Url(next);
        const updated = await updateContact(peer, {
          pending_secret: pendingSecret,
          pending_rotation_id: request.rotation_id,
          rotation_response_id: request.rotation_id,
          rotation_response_ciphertext: encryptedKey
        });
        if (!updated) throw new Error("Не удалось сохранить pending_secret.");
      } finally {
        next.fill(0);
      }
      onDebug("[e2ee] SharedWorker создал и сохранил pending_secret для входящей ротации; peer=" + peer.slice(0, 8) + "; rotation_id=" + request.rotation_id + ".");
    }
    const rotationResponse = {
      from: localUserId, to: peer, rotation_id: request.rotation_id, encrypted_key: encryptedKey
    };
    if (typeof publishRotationResponse === "function") {
      await publishRotationResponse({ peerId: peer, response: rotationResponse });
      onDebug("[e2ee] SharedWorker опубликовал ответ на входящую ротацию через собственную outbox-очередь; peer=" + peer.slice(0, 8) + ".");
      return { ok: true, rotationResponseSent: true };
    }
    return { ok: true, rotationResponse };
  }

  if (type === "rotation_response") {
    const contact = await getContact(peer);
    if (!contact?.rotation_private_key || contact.rotation_id !== payload.rotation_id) {
      return { ok: true, rotationApplied: false };
    }
    const raw = new Uint8Array(await cryptoImpl.subtle.decrypt(
      { name: "RSA-OAEP" }, contact.rotation_private_key, decodeBase64Url(payload.encrypted_key)
    ));
    if (raw.length !== 32) {
      raw.fill(0);
      return { ok: false, code: "INVALID_ROTATION_KEY_LENGTH" };
    }
    const next = encodeBase64Url(raw);
    raw.fill(0);
    const timestamp = now;
    const updated = await updateContact(peer, {
      previous_secret: contact.invitation_id,
      previous_secret_at: timestamp,
      invitation_id: next,
      shared_secret_created_at: timestamp,
      rotation_id: null,
      rotation_public_key: null,
      rotation_private_key: null,
      rotation_started_at: null
    });
    if (!updated) return { ok: false, code: "CONTACT_UPDATE_FAILED" };
    onDebug("[e2ee] SharedWorker применил ответ ротации; peer=" + peer.slice(0, 8) + "; rotation_id=" + payload.rotation_id + ".");
    return { ok: true, rotationApplied: true };
  }

  return { ok: true, rotationApplied: false };
}

/** Promote pending_secret only after the Inbox record was decrypted with it and the sender grant passes. */
export async function promoteSupabaseInboxPendingKey({
  type, payload, localUserId, getContact, updateContact, resolveGrant, now = Date.now(), onDebug = () => {}
} = {}) {
  if (typeof localUserId !== "string" || typeof getContact !== "function" ||
      typeof updateContact !== "function" || typeof resolveGrant !== "function" ||
      !payload || !validateSupabaseProtocolPayload(type, payload, now) ||
      payload.to !== localUserId || typeof payload.from !== "string" || payload.from === localUserId) {
    return { ok: false, code: "INVALID_PROTOCOL_PAYLOAD" };
  }
  const grant = await authorize({ payload, localUserId, getContact, resolveGrant, onDebug });
  if (!grant.ok) return { ok: false, code: grant.code || "GRANT_REJECTED" };
  const contact = await getContact(payload.from);
  if (!contact) return { ok: false, code: "CONTACT_NOT_FOUND" };
  const patch = createPendingKeyPromotion(contact, now);
  if (!patch) return { ok: true, promoted: false };
  const updated = await updateContact(payload.from, patch);
  if (!updated) return { ok: false, code: "CONTACT_UPDATE_FAILED" };
  onDebug("[e2ee] SharedWorker активировал pending_secret после успешной аутентификации; peer=" + payload.from.slice(0, 8) + ".");
  return { ok: true, promoted: true };
}


const rotationInitiationLocks = new Map();

/** Generate and persist an outgoing rotation key inside the SharedWorker. */
export async function initiateSupabaseInboxKeyRotation({
  peerId, localUserId, getContact, updateContact,
  cryptoImpl = globalThis.crypto, now = Date.now(), onDebug = () => {}
} = {}) {
  const peer = typeof peerId === "string" ? peerId.toLowerCase() : "";
  const local = typeof localUserId === "string" ? localUserId.toLowerCase() : "";
  if (!UUID_RE.test(peer) || !UUID_RE.test(local) || peer === local ||
      typeof getContact !== "function" || typeof updateContact !== "function" ||
      !cryptoImpl?.subtle || typeof cryptoImpl.randomUUID !== "function") {
    return { ok: false, code: "INVALID_ROTATION_INITIATION" };
  }
  const pending = rotationInitiationLocks.get(peer);
  if (pending) return pending;
  const task = (async () => {
    const contact = await getContact(peer);
    if (!contact || String(contact.user_id || "").toLowerCase() !== peer ||
        typeof contact.invitation_id !== "string" || !SECRET_RE.test(contact.invitation_id)) {
      return { ok: false, code: "CONTACT_OR_SHARED_KEY_NOT_FOUND" };
    }
    if (contact.rotation_id && contact.rotation_private_key &&
        typeof contact.rotation_public_key === "string" && contact.rotation_public_key) {
      return { ok: true, rotation: {
        rotation_id: contact.rotation_id, public_key: contact.rotation_public_key
      }, reused: true };
    }
    if (contact.pending_secret || contact.previous_secret) {
      return { ok: true, rotation: null,
        reason: contact.pending_secret ? "PENDING_SECRET_EXISTS" : "PREVIOUS_SECRET_EXISTS" };
    }
    const pair = await cryptoImpl.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true, ["encrypt", "decrypt"]
    );
    const publicBytes = new Uint8Array(await cryptoImpl.subtle.exportKey("spki", pair.publicKey));
    const privateBytes = new Uint8Array(await cryptoImpl.subtle.exportKey("pkcs8", pair.privateKey));
    let privateKey;
    try {
      privateKey = await cryptoImpl.subtle.importKey(
        "pkcs8", privateBytes, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]
      );
    } finally {
      privateBytes.fill(0);
    }
    const rotation = {
      rotation_id: cryptoImpl.randomUUID(),
      public_key: encodeBase64Url(publicBytes)
    };
    publicBytes.fill(0);
    const updated = await updateContact(peer, {
      rotation_id: rotation.rotation_id,
      rotation_public_key: rotation.public_key,
      rotation_private_key: privateKey,
      rotation_started_at: now
    });
    if (!updated) return { ok: false, code: "CONTACT_UPDATE_FAILED" };
    onDebug("[e2ee] SharedWorker инициировал исходящую ротацию ключа; peer=" +
      peer.slice(0, 8) + "; rotation_id=" + rotation.rotation_id + ".");
    return { ok: true, rotation, reused: false };
  })();
  rotationInitiationLocks.set(peer, task);
  try {
    return await task;
  } finally {
    if (rotationInitiationLocks.get(peer) === task) rotationInitiationLocks.delete(peer);
  }
}
