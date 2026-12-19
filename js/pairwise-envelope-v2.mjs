const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const CONTEXT_RE = /^[0-9a-f]{64}$/;
const MAX_UINT64 = 18446744073709551615n;

function requireCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error("Web Crypto API is unavailable.");
  }
}
function encode64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function decode64url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Invalid pairwise Base64URL value.");
  }
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function validateSecret(secret) {
  if (typeof secret !== "string" || !SECRET_RE.test(secret) || decode64url(secret).length !== 32) {
    throw new TypeError("Pairwise shared secret must be exactly 32 bytes.");
  }
  return decode64url(secret);
}
function validateContext(context) {
  if (typeof context !== "string" || !CONTEXT_RE.test(context)) {
    throw new TypeError("A 256-bit pairwise conversation context is required.");
  }
  return context;
}
function validateSequence(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > MAX_UINT64) {
    throw new TypeError("Pairwise sender sequence is outside uint64 range.");
  }
  return value;
}
const FORBIDDEN_IDENTITY_FIELDS = new Set([
  "user_id", "peer_id", "sender_id", "recipient_id",
  "contact_user_id", "from", "to", "subscription_id",
  "push_subscription_id", "recipient_subscription_id"
]);
function assertNoLegacyIdentityFields(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) throw new TypeError("Pairwise message body must be acyclic JSON.");
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertNoLegacyIdentityFields(item, seen);
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_IDENTITY_FIELDS.has(key.toLowerCase())) {
        throw new TypeError("Pairwise message body contains a legacy identity field.");
      }
      assertNoLegacyIdentityFields(item, seen);
    }
  }
  seen.delete(value);
}
function validateMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new TypeError("Invalid pairwise plaintext message.");
  }
  const keys = Object.keys(message).sort();
  if (keys.length !== 3 || keys[0] !== "body" || keys[1] !== "seq" || keys[2] !== "type") {
    throw new TypeError("Pairwise plaintext must contain only type, seq and body.");
  }
  if (typeof message.type !== "string" || !message.type || message.type.length > 64 ||
      !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
    throw new TypeError("Pairwise message type or body is invalid.");
  }
  validateSequence(message.seq);
  assertNoLegacyIdentityFields(message.body);
  return message;
}
function directionForSender(localIsCanonicalA) {
  if (typeof localIsCanonicalA !== "boolean") throw new TypeError("Pairwise canonical role is required.");
  return localIsCanonicalA ? "a-to-b" : "b-to-a";
}
function directionForReceiver(localIsCanonicalA) {
  if (typeof localIsCanonicalA !== "boolean") throw new TypeError("Pairwise canonical role is required.");
  return localIsCanonicalA ? "b-to-a" : "a-to-b";
}
async function deriveKey(secretBytes, context, direction) {
  const material = await crypto.subtle.importKey("raw", secretBytes, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", encoder.encode("voicelink-pairwise-context-v2|" + context));
  return crypto.subtle.deriveKey({
    name: "HKDF",
    hash: "SHA-256",
    salt,
    info: encoder.encode("voicelink-pairwise-envelope-v2|" + direction)
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
function associatedData(context, direction, sequence) {
  return encoder.encode([
    "voicelink-pairwise-envelope",
    "version=2",
    "context=" + context,
    "direction=" + direction,
    "sender_seq=" + sequence
  ].join("|"));
}

/**
 * Encrypt one v2 envelope without Auth UUIDs. Canonical role is the
 * complementary server-derived A/B bit stored with the pairwise contact.
 */
export async function encryptPairwiseEnvelopeV2({ sharedSecret, conversationContext, localIsCanonicalA, message }) {
  requireCrypto();
  const secretBytes = validateSecret(sharedSecret);
  const context = validateContext(conversationContext);
  const direction = directionForSender(localIsCanonicalA);
  const valid = validateMessage(message);
  const key = await deriveKey(secretBytes, context, direction);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM",
    iv,
    additionalData: associatedData(context, direction, valid.seq),
    tagLength: 128
  }, key, encoder.encode(JSON.stringify(valid))));
  const framed = new Uint8Array(iv.length + ciphertext.length);
  framed.set(iv, 0);
  framed.set(ciphertext, iv.length);
  return Object.freeze({ v: 2, data: encode64url(framed) });
}

/** Decrypt using the receiver's complementary role and server-returned row metadata. */
export async function decryptPairwiseEnvelopeV2({
  sharedSecret, conversationContext, localIsCanonicalA, senderSeq, envelope
}) {
  requireCrypto();
  const secretBytes = validateSecret(sharedSecret);
  const context = validateContext(conversationContext);
  const sequence = validateSequence(String(senderSeq));
  const direction = directionForReceiver(localIsCanonicalA);
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      Object.keys(envelope).sort().join(",") !== "data,v" ||
      envelope.v !== 2 || typeof envelope.data !== "string") {
    throw new TypeError("Unsupported or malformed pairwise v2 envelope.");
  }
  const framed = decode64url(envelope.data);
  if (framed.length < 29) throw new TypeError("Pairwise encrypted message is too short.");
  const key = await deriveKey(secretBytes, context, direction);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM",
    iv: framed.slice(0, 12),
    additionalData: associatedData(context, direction, sequence),
    tagLength: 128
  }, key, framed.slice(12));
  const message = validateMessage(JSON.parse(decoder.decode(plaintext)));
  if (message.seq !== sequence) throw new Error("Pairwise envelope sequence does not match its authenticated row.");
  return message;
}
