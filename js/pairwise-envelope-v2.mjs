const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const WRAPPED_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const MAX_UINT64 = 18446744073709551615n;
const MAX_SENDER_SEQ = 9223372036854775807n;
const PROTOCOL = "voicelink-pairwise-envelope";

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
function validateSequence(value, label, maximum = MAX_UINT64) {
  const text = String(value);
  if (!/^(0|[1-9][0-9]{0,19})$/.test(text) || BigInt(text) > maximum) {
    throw new TypeError("Pairwise " + label + " is outside its supported range.");
  }
  return text;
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
  validateSequence(message.seq, "inner message sequence");
  return message;
}
function validateRotationHeader(header) {
  if (!header || typeof header !== "object" || Array.isArray(header) ||
      Object.keys(header).sort().join(",") !== "new_public_key,wrapped_symmetric_key" ||
      typeof header.new_public_key !== "string" || !PUBLIC_KEY_RE.test(header.new_public_key) ||
      typeof header.wrapped_symmetric_key !== "string" || !WRAPPED_KEY_RE.test(header.wrapped_symmetric_key)) {
    throw new TypeError("Malformed pairwise rotation header.");
  }
  decode64url(header.new_public_key);
  decode64url(header.wrapped_symmetric_key);
  return header;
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
  const salt = await crypto.subtle.digest("SHA-256", encoder.encode(PROTOCOL + "|v2"));
  return crypto.subtle.deriveKey({
    name: "HKDF",
    hash: "SHA-256",
    salt,
    info: encoder.encode([PROTOCOL, "v2", direction, purpose].join("|"))
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
function associatedData({ direction, senderSeq, purpose, rotationCiphertext = null }) {
  const fields = [
    PROTOCOL,
    "version=2",
    "direction=" + direction,
    "sender_seq=" + validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ),
    "purpose=" + purpose
  ];
  if (purpose === "message-body" && rotationCiphertext !== null) {
    fields.push("rotation=" + rotationCiphertext);
  }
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
async function encryptLayer({ secret, direction, senderSeq, purpose, plaintext, rotationCiphertext = null }) {
  const key = await deriveKey(validateSecret(secret), direction, purpose);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv,
    additionalData: associatedData({ direction, senderSeq, purpose, rotationCiphertext }),
    tagLength: 128
  }, key, plaintext));
  return frame(iv, ciphertext);
}
async function decryptLayer({ secret, direction, senderSeq, purpose, framed, rotationCiphertext = null }) {
  const { iv, ciphertext } = unframe(framed, purpose);
  const key = await deriveKey(validateSecret(secret), direction, purpose);
  return crypto.subtle.decrypt({
    name: "AES-GCM", iv,
    additionalData: associatedData({ direction, senderSeq, purpose, rotationCiphertext }),
    tagLength: 128
  }, key, ciphertext);
}

/**
 * Encrypt one Pairwise v2 message. With rotation, the header is authenticated
 * under the prior shared key and the ordinary body under the new body key.
 * senderSeq is the transport sender_seq, not the encrypted inner message.seq.
 */
export async function encryptPairwiseEnvelopeV2({
  sharedSecret, localIsCanonicalA, message, senderSeq,
  rotationHeader = null, rotationSecret = null
}) {
  requireCrypto();
  const direction = directionForSender(localIsCanonicalA);
  const valid = validateMessage(message);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  let rotation = null;
  if (rotationHeader !== null) {
    validateRotationHeader(rotationHeader);
    if (typeof rotationSecret !== "string") {
      throw new TypeError("The previous shared secret is required for a rotation header.");
    }
    rotation = await encryptLayer({
      secret: rotationSecret, direction, senderSeq, purpose: "rotation-header",
      plaintext: encoder.encode(JSON.stringify(rotationHeader))
    });
  }
  const data = await encryptLayer({
    secret: sharedSecret, direction, senderSeq, purpose: "message-body",
    plaintext: encoder.encode(JSON.stringify(valid)),
    rotationCiphertext: rotation
  });
  return Object.freeze({ v: 2, ...(rotation ? { rotation } : {}), data });
}

/** Authenticate and decrypt the optional rotation header with a prior key. */
export async function decryptPairwiseRotationHeaderV2({
  sharedSecret, localIsCanonicalA, senderSeq, envelope
}) {
  requireCrypto();
  const direction = directionForReceiver(localIsCanonicalA);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.v !== 2 || typeof envelope.rotation !== "string") {
    throw new TypeError("A pairwise v2 rotation envelope is required.");
  }
  const plaintext = await decryptLayer({
    secret: sharedSecret, direction, senderSeq, purpose: "rotation-header",
    framed: envelope.rotation
  });
  return validateRotationHeader(JSON.parse(decoder.decode(plaintext)));
}

/** Decrypt the ordinary message body with the selected symmetric key. */
export async function decryptPairwiseEnvelopeV2({
  sharedSecret, localIsCanonicalA, senderSeq, envelope
}) {
  requireCrypto();
  const direction = directionForReceiver(localIsCanonicalA);
  validateSequence(senderSeq, "sender sequence", MAX_SENDER_SEQ);
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.v !== 2 ||
      Object.keys(envelope).sort().join(",") !== (typeof envelope.rotation === "string" ? "data,rotation,v" : "data,v") ||
      typeof envelope.data !== "string" ||
      (Object.prototype.hasOwnProperty.call(envelope, "rotation") && typeof envelope.rotation !== "string")) {
    throw new TypeError("Unsupported or malformed pairwise v2 envelope.");
  }
  const plaintext = await decryptLayer({
    secret: sharedSecret, direction, senderSeq, purpose: "message-body",
    framed: envelope.data, rotationCiphertext: envelope.rotation ?? null
  });
  return validateMessage(JSON.parse(decoder.decode(plaintext)));
}

export function validatePairwiseEnvelopeV2(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
      envelope.v !== 2 || typeof envelope.data !== "string" ||
      Object.keys(envelope).sort().join(",") !==
        (typeof envelope.rotation === "string" ? "data,rotation,v" : "data,v")) {
    throw new TypeError("Unsupported or malformed pairwise v2 envelope.");
  }
  unframe(envelope.data, "message body");
  if (envelope.rotation !== undefined) unframe(envelope.rotation, "rotation header");
  return envelope;
}
