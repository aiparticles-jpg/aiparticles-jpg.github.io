const encoder = new TextEncoder();
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const CIPHER_RE = /^[A-Za-z0-9_-]{300,800}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{22}$/;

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
    throw new TypeError("Invalid rotation Base64URL value.");
  }
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
function validSecret(value) {
  if (typeof value !== "string" || !SECRET_RE.test(value)) return false;
  try { return decode64url(value).length === 32; } catch { return false; }
}
export function validatePairwiseRotationRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) ||
      Object.keys(request).sort().join(",") !== "public_key,request_id" ||
      typeof request.request_id !== "string" || !REQUEST_ID_RE.test(request.request_id) ||
      typeof request.public_key !== "string" || !PUBLIC_KEY_RE.test(request.public_key)) {
    throw new TypeError("Malformed Pairwise key rotation request.");
  }
  decode64url(request.public_key);
  return request;
}
export function validatePairwiseRotationResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "encrypted_key,request_id" ||
      typeof body.request_id !== "string" || !REQUEST_ID_RE.test(body.request_id) ||
      typeof body.encrypted_key !== "string" || !CIPHER_RE.test(body.encrypted_key)) {
    throw new TypeError("Malformed Pairwise key rotation response.");
  }
  decode64url(body.encrypted_key);
  return body;
}

/** Create an independent RSA-OAEP keypair; the private CryptoKey is stored locally. */
export async function createPairwiseRotationRequest() {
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
    const requestId = encode64url(crypto.getRandomValues(new Uint8Array(16)));
    return Object.freeze({
      request: Object.freeze({ request_id: requestId, public_key: encode64url(publicBytes) }),
      privateKey
    });
  } finally {
    privateBytes.fill(0);
  }
}

/** Recipient creates one independent random 256-bit key and caches its RSA ciphertext. */
export async function createPairwiseRotationResponse(request) {
  requireCrypto();
  validatePairwiseRotationRequest(request);
  const publicKey = await crypto.subtle.importKey(
    "spki", decode64url(request.public_key), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]
  );
  const nextBytes = crypto.getRandomValues(new Uint8Array(32));
  try {
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, nextBytes));
    return Object.freeze({
      sharedSecret: encode64url(nextBytes),
      response: Object.freeze({
        request_id: request.request_id,
        encrypted_key: encode64url(encrypted)
      })
    });
  } finally {
    nextBytes.fill(0);
  }
}

/** Initiator unwraps the independently generated key with its local private key. */
export async function openPairwiseRotationResponse(privateKey, body, expectedRequestId) {
  requireCrypto();
  validatePairwiseRotationResponse(body);
  if (!privateKey || privateKey.type !== "private" || privateKey.algorithm?.name !== "RSA-OAEP" ||
      body.request_id !== expectedRequestId) {
    throw new TypeError("Pairwise rotation response does not match the active request.");
  }
  const raw = new Uint8Array(await crypto.subtle.decrypt(
    { name: "RSA-OAEP" }, privateKey, decode64url(body.encrypted_key)
  ));
  try {
    if (raw.length !== 32) throw new Error("Pairwise rotated key must be exactly 256 bits.");
    return encode64url(raw);
  } finally {
    raw.fill(0);
  }
}

export function isValidPairwiseRotationSecret(value) {
  return validSecret(value);
}
