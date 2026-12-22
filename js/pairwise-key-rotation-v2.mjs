const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const WRAPPED_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;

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
    throw new TypeError("Invalid Pairwise rotation Base64URL value.");
  }
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function validSecret(value) {
  if (typeof value !== "string" || !SECRET_RE.test(value)) return false;
  try { return decode64url(value).length === 32; } catch { return false; }
}
function validatePublicKey(value) {
  if (typeof value !== "string" || !PUBLIC_KEY_RE.test(value)) {
    throw new TypeError("Invalid Pairwise RSA public key.");
  }
  const bytes = decode64url(value);
  if (bytes.length < 256 || bytes.length > 512) throw new TypeError("Invalid Pairwise RSA public key size.");
  return value;
}
function validateWrappedKey(value) {
  if (typeof value !== "string" || !WRAPPED_KEY_RE.test(value)) {
    throw new TypeError("Invalid wrapped Pairwise symmetric key.");
  }
  const bytes = decode64url(value);
  if (bytes.length !== 256) throw new TypeError("Invalid RSA-OAEP wrapped key size.");
  return value;
}

/** Create a fresh RSA-OAEP 2048-bit pair. The private CryptoKey is non-extractable. */
export async function createPairwiseRsaKeyPair() {
  requireCrypto();
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["encrypt", "decrypt"]);
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const privateBytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  try {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8", privateBytes, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]
    );
    return Object.freeze({ publicKey: encode64url(publicBytes), privateKey });
  } finally {
    privateBytes.fill(0);
  }
}

/** Create a random symmetric key and wrap it to the peer's current RSA public key. */
export async function createPairwiseRotationMaterial(peerPublicKey) {
  requireCrypto();
  validatePublicKey(peerPublicKey);
  const publicKey = await crypto.subtle.importKey(
    "spki", decode64url(peerPublicKey),
    { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]
  );
  const nextBytes = crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrapped = new Uint8Array(await crypto.subtle.encrypt(
      { name: "RSA-OAEP" }, publicKey, nextBytes
    ));
    const ownRsa = await createPairwiseRsaKeyPair();
    return Object.freeze({
      sharedSecret: encode64url(nextBytes),
      newPublicKey: ownRsa.publicKey,
      newPrivateKey: ownRsa.privateKey,
      wrappedSymmetricKey: encode64url(wrapped)
    });
  } finally {
    nextBytes.fill(0);
  }
}

/** Unwrap a rotation key with one retained local RSA private key. */
export async function unwrapPairwiseRotationKey(privateKey, wrappedSymmetricKey) {
  requireCrypto();
  validateWrappedKey(wrappedSymmetricKey);
  if (!privateKey || privateKey.type !== "private" ||
      privateKey.algorithm?.name !== "RSA-OAEP" ||
      !privateKey.usages?.includes("decrypt")) {
    throw new TypeError("A retained Pairwise RSA private key is required.");
  }
  const raw = new Uint8Array(await crypto.subtle.decrypt(
    { name: "RSA-OAEP" }, privateKey, decode64url(wrappedSymmetricKey)
  ));
  try {
    if (raw.length !== 32) throw new Error("Pairwise rotated key must be exactly 256 bits.");
    return encode64url(raw);
  } finally {
    raw.fill(0);
  }
}

export function validatePairwiseRotationHeader(header) {
  if (!header || typeof header !== "object" || Array.isArray(header) ||
      Object.keys(header).sort().join(",") !== "new_public_key,wrapped_symmetric_key") {
    throw new TypeError("Malformed Pairwise rotation header.");
  }
  validatePublicKey(header.new_public_key);
  validateWrappedKey(header.wrapped_symmetric_key);
  return header;
}

export function isValidPairwiseRotationSecret(value) {
  return validSecret(value);
}
