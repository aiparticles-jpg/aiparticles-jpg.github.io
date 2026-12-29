const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const WRAPPED_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const MAX_UINT64 = 18446744073709551615n;
const MAX_SENDER_SEQ = 9223372036854775807n;
const PROTOCOL = "voicelink-pairwise-payload";

function requireCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) throw new Error("Web Crypto API is unavailable.");
}
function encode64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function decode64url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid pairwise Base64URL value.");
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function validateSecret(secret) {
  if (typeof secret !== "string" || !SECRET_RE.test(secret) || decode64url(secret).length !== 32) {
    throw new TypeError("Pairwise symmetric key must be exactly 32 bytes.");
  }
  return decode64url(secret);
}
function validateSequence(value, label, maximum = MAX_UINT64) {
  const text = String(value);
  if (!/^(0|[1-9][0-9]{0,19})$/.test(text) || BigInt(text) > maximum) {
    throw new TypeError("Pairwise " + label + " is outside its supported range.");
  }
  return text;
}
function assertNoLegacyIdentityFields(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw new TypeError("Pairwise message body must be acyclic JSON.");
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertNoLegacyIdentityFields(item, seen);
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (["user_id", "peer_id", "sender_id", "recipient_id", "contact_user_id", "from", "to",
        "subscription_id", "push_subscription_id", "recipient_subscription_id"].includes(key.toLowerCase())) {
        throw new TypeError("Pairwise message body contains a legacy identity field.");
      }
      assertNoLegacyIdentityFields(item, seen);
    }
  }
  seen.delete(value);
}
function validateMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) throw new TypeError("Invalid pairwise plaintext message.");
  const keys = Object.keys(message).sort();
  if (keys.length !== 3 || keys[0] !== "body" || keys[1] !== "seq" || keys[2] !== "type") {
    throw new TypeError("Pairwise plaintext must contain only type, seq and body.");
  }
  if (typeof message.type !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(message.type) ||
      message.type === "rotation" || message.type === "permissions" ||
      !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
    throw new TypeError("Pairwise message type or body is invalid.");
  }
  validateSequence(message.seq, "inner message sequence");
  assertNoLegacyIdentityFields(message.body);
  return message;
}
function validateRotationHeader(header) {
  if (!header || typeof header !== "object" || Array.isArray(header) ||
      Object.keys(header).sort().join(",") !== "new_public_key,wrapped_symmetric_key" ||
      typeof header.new_public_key !== "string" || !PUBLIC_KEY_RE.test(header.new_public_key) ||
      typeof header.wrapped_symmetric_key !== "string" || !WRAPPED_KEY_RE.test(header.wrapped_symmetric_key)) {
    throw new TypeError("Malformed pairwise rotation header.");
  }
  const publicBytes = decode64url(header.new_public_key);
  const wrappedBytes = decode64url(header.wrapped_symmetric_key);
  if (publicBytes.length < 256 || publicBytes.length > 512 || wrappedBytes.length !== 256) {
    throw new TypeError("Invalid pairwise RSA rotation material size.");
  }
  return header;
}
function validatePermissions(permissions) {
  if (!Array.isArray(permissions) || permissions.length < 1 || permissions.length > 1) {
    throw new TypeError("Pairwise permissions must be a non-empty list with at most one current permission.");
  }
  for (const item of permissions) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).sort().join(",") !== "token,type" ||
        item.type !== "push_permission" || typeof item.token !== "string" ||
        !/^v2\.push_permission\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{86}$/.test(item.token)) {
      throw new TypeError("Malformed pairwise permission.");
    }
  }
  return permissions;
}
function directionForSender(localIsCanonicalA) {
  if (typeof localIsCanonicalA !== "boolean") throw new TypeError("Pairwise canonical role is required.");
  return localIsCanonicalA ? "a-to-b" : "b-to-a";
}
function directionForReceiver(localIsCanonicalA) {
  if (typeof localIsCanonicalA !== "boolean") throw new TypeError("Pairwise canonical role is required.");
  return localIsCanonicalA ? "b-to-a" : "a-to-b";
}
async function deriveKey(secretBytes, direction, purpose) {
  const material = await crypto.subtle.importKey("raw", secretBytes, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", encoder.encode(PROTOCOL + "|v3"));
  return crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256", salt,
    info: encoder.encode([PROTOCOL, "v3", direction, purpose].join("|"))
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
function associatedData({ direction, senderSeq, itemType, itemVersion, index, rotationCiphertext = null }) {
  const fields = [
    PROTOCOL, "version=3", "direction=" + direction,
    "sender_seq=" + validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ),
    "type=" + itemType, "item_version=" + itemVersion, "index=" + index
  ];
  if (rotationCiphertext !== null) fields.push("rotation=" + rotationCiphertext);
  return encoder.encode(fields.join("|"));
}
function frame(iv, ciphertext) {
  const result = new Uint8Array(iv.length + ciphertext.length);
  result.set(iv, 0);
  result.set(ciphertext, iv.length);
  return encode64url(result);
}
function unframe(value, label) {
  const bytes = decode64url(value);
  if (bytes.length < 29) throw new TypeError("Pairwise encrypted " + label + " is too short.");
  return { iv: bytes.slice(0, 12), ciphertext: bytes.slice(12) };
}
async function encryptItem({ secret, direction, senderSeq, itemType, index, plaintext, rotationCiphertext = null }) {
  const itemVersion = 1;
  const key = await deriveKey(validateSecret(secret), direction, "item:" + itemType);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv,
    additionalData: associatedData({ direction, senderSeq, itemType, itemVersion, index, rotationCiphertext }),
    tagLength: 128
  }, key, plaintext));
  return Object.freeze({ type: itemType, v: itemVersion, data: frame(iv, ciphertext) });
}
async function decryptItem({ secret, direction, senderSeq, item, index, rotationCiphertext = null }) {
  const { iv, ciphertext } = unframe(item.data, item.type);
  const key = await deriveKey(validateSecret(secret), direction, "item:" + item.type);
  return crypto.subtle.decrypt({
    name: "AES-GCM", iv,
    additionalData: associatedData({
      direction, senderSeq, itemType: item.type, itemVersion: item.v, index, rotationCiphertext
    }),
    tagLength: 128
  }, key, ciphertext);
}

export async function encryptPairwisePayloadV3({
  symmetricKey, localIsCanonicalA, message, senderSeq,
  rotationHeader = null, previousSymmetricKey = null, permissions = []
}) {
  requireCrypto();
  const direction = directionForSender(localIsCanonicalA);
  const validMessage = validateMessage(message);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  if (!Array.isArray(permissions)) throw new TypeError("Pairwise permissions must be an array.");
  if (permissions.length) validatePermissions(permissions);
  const items = [];
  let rotationCiphertext = null;
  if (rotationHeader !== null) {
    validateRotationHeader(rotationHeader);
    if (typeof previousSymmetricKey !== "string") throw new TypeError("The prior symmetric key is required for rotation.");
    if (previousSymmetricKey === symmetricKey) throw new TypeError("A rotation must introduce a fresh symmetric key.");
    const item = await encryptItem({
      secret: previousSymmetricKey, direction, senderSeq, itemType: "rotation", index: 0,
      plaintext: encoder.encode(JSON.stringify(rotationHeader))
    });
    items.push(item);
    rotationCiphertext = item.data;
  }
  if (permissions.length) {
    const index = items.length;
    const item = await encryptItem({
      secret: symmetricKey, direction, senderSeq, itemType: "permissions", index,
      rotationCiphertext,
      plaintext: encoder.encode(JSON.stringify({ permissions }))
    });
    items.push(item);
  }
  const messageIndex = items.length;
  items.push(await encryptItem({
    secret: symmetricKey, direction, senderSeq, itemType: validMessage.type, index: messageIndex,
    rotationCiphertext,
    plaintext: encoder.encode(JSON.stringify({ seq: validMessage.seq, body: validMessage.body }))
  }));
  return validatePairwisePayloadV3({ v: 3, items });
}

export async function decryptPairwiseRotationHeaderV3({ symmetricKey, localIsCanonicalA, senderSeq, item }) {
  requireCrypto();
  const direction = directionForReceiver(localIsCanonicalA);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  if (!item || item.type !== "rotation" || item.v !== 1 || typeof item.data !== "string") {
    throw new TypeError("A Pairwise v3 rotation item is required.");
  }
  const plaintext = await decryptItem({
    secret: symmetricKey, direction, senderSeq, item, index: 0
  });
  return validateRotationHeader(JSON.parse(decoder.decode(plaintext)));
}

export async function decryptPairwisePayloadItemsV3({
  symmetricKey, localIsCanonicalA, senderSeq, envelope, rotationCiphertext = null
}) {
  requireCrypto();
  const direction = directionForReceiver(localIsCanonicalA);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  validatePairwisePayloadV3(envelope);
  const items = envelope.items;
  const start = items[0]?.type === "rotation" ? 1 : 0;
  const permissions = [];
  let message = null;
  for (let index = start; index < items.length; index++) {
    const item = items[index];
    const plaintext = await decryptItem({
      secret: symmetricKey, direction, senderSeq, item, index, rotationCiphertext
    });
    const value = JSON.parse(decoder.decode(plaintext));
    if (item.type === "permissions") {
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          Object.keys(value).length !== 1 || !Array.isArray(value.permissions)) {
        throw new TypeError("Malformed decrypted Pairwise permissions item.");
      }
      permissions.push(...validatePermissions(value.permissions));
    } else {
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          Object.keys(value).sort().join(",") !== "body,seq") {
        throw new TypeError("Malformed decrypted Pairwise message item.");
      }
      message = validateMessage({ type: item.type, seq: value.seq, body: value.body });
    }
  }
  if (!message) throw new TypeError("Pairwise payload has no main message item.");
  return Object.freeze({ message, permissions: Object.freeze(permissions) });
}

export function validatePairwisePayloadV3(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.v !== 3 || Object.keys(envelope).sort().join(",") !== "items,v" ||
      !Array.isArray(envelope.items) || envelope.items.length < 1 || envelope.items.length > 3) {
    throw new TypeError("Unsupported or malformed Pairwise v3 payload.");
  }
  const types = envelope.items.map(item => item?.type);
  const allowed =
    (types.length === 1 && !["rotation", "permissions"].includes(types[0])) ||
    (types.length === 2 && (
      (types[0] === "rotation" && !["rotation", "permissions"].includes(types[1])) ||
      (types[0] === "permissions" && !["rotation", "permissions"].includes(types[1]))
    )) ||
    (types.length === 3 && types[0] === "rotation" && types[1] === "permissions" &&
      !["rotation", "permissions"].includes(types[2]));
  if (!allowed) throw new TypeError("Pairwise payload items are not in canonical order.");
  for (const item of envelope.items) {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).sort().join(",") !== "data,type,v" ||
        typeof item.type !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(item.type) ||
        item.v !== 1 || typeof item.data !== "string" || !/^[A-Za-z0-9_-]{40,60000}$/.test(item.data)) {
      throw new TypeError("Malformed Pairwise payload item.");
    }
    unframe(item.data, item.type);
  }
  return envelope;
}

/** Validate and return the complete encrypted transport payload. */
export function extractPairwiseCryptoEnvelopeV3(payload) {
  return validatePairwisePayloadV3(payload);
}
