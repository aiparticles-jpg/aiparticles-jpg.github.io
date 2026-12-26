const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
const COMPACT_PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{342}$/;
const WRAPPED_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;

function requireCrypto() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) throw new Error("Web Crypto API is unavailable.");
}
function encode64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function decode64url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError("Invalid Pairwise rotation Base64URL value.");
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
export function isValidPairwiseRotationSecret(value) {
  if (typeof value !== "string" || !SECRET_RE.test(value)) return false;
  try { return decode64url(value).length === 32; } catch { return false; }
}
export function validatePairwiseRsaPublicKey(value) {
  if (typeof value !== "string" || !PUBLIC_KEY_RE.test(value)) throw new TypeError("Invalid Pairwise RSA public key.");
  const bytes = decode64url(value);
  if (bytes.length < 256 || bytes.length > 512) throw new TypeError("Invalid Pairwise RSA public key size.");
  return value;
}
export function validatePairwiseWrappedKey(value) {
  if (typeof value !== "string" || !WRAPPED_KEY_RE.test(value) || decode64url(value).length !== 256) {
    throw new TypeError("Invalid RSA-OAEP wrapped symmetric key.");
  }
  return value;
}
export async function createPairwiseRsaKeyPair() {
  requireCrypto();
  const pair = await crypto.subtle.generateKey({
    name: "RSA-OAEP", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["encrypt", "decrypt"]);
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const compactPublicKey = publicJwk.n;
  if (!COMPACT_PUBLIC_KEY_RE.test(compactPublicKey) || decode64url(compactPublicKey).length !== 256) {
    throw new TypeError("A 2048-bit compact RSA public key is required.");
  }
  const privateBytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  try {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8", privateBytes, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]
    );
    return Object.freeze({ publicKey: encode64url(publicBytes), compactPublicKey, privateKey });
  } finally { privateBytes.fill(0); }
}
export async function createPairwiseRotationMaterial(peerPublicKey) {
  requireCrypto();
  validatePairwiseRsaPublicKey(peerPublicKey);
  const peerKey = COMPACT_PUBLIC_KEY_RE.test(peerPublicKey)
    ? await crypto.subtle.importKey("jwk", {
        kty: "RSA", n: peerPublicKey, e: "AQAB",
        alg: "RSA-OAEP-256", ext: true, key_ops: ["encrypt"]
      }, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"])
    : await crypto.subtle.importKey(
        "spki", decode64url(peerPublicKey),
        { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]
      );
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, peerKey, raw));
    const own = await createPairwiseRsaKeyPair();
    return Object.freeze({
      symmetricKey: encode64url(raw),
      wrappedSymmetricKey: encode64url(wrapped),
      newPublicKey: own.publicKey,
      newPrivateKey: own.privateKey
    });
  } finally { raw.fill(0); }
}
export async function unwrapPairwiseRotationKey(privateKey, wrappedSymmetricKey) {
  requireCrypto();
  validatePairwiseWrappedKey(wrappedSymmetricKey);
  if (!privateKey || privateKey.type !== "private" || privateKey.algorithm?.name !== "RSA-OAEP" ||
      !privateKey.usages?.includes("decrypt")) throw new TypeError("A retained Pairwise RSA private key is required.");
  const raw = new Uint8Array(await crypto.subtle.decrypt(
    { name: "RSA-OAEP" }, privateKey, decode64url(wrappedSymmetricKey)
  ));
  try {
    if (raw.length !== 32) throw new Error("Pairwise rotated key must be exactly 256 bits.");
    return encode64url(raw);
  } finally { raw.fill(0); }
}
const INVITATION_PAYLOAD_AAD = "voicelink:pairwise-invitation-payload:v2|";
const INVITATION_PAYLOAD_SALT = "voicelink-pairwise-invitation-v2";
const INVITATION_PAYLOAD_INFO = "voicelink-pairwise-invitation-v2|payload";
const PUSH_SUBSCRIPTION_CIPHERTEXT_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{20,256}$/;

export function validatePairwiseInvitationPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid Pairwise invitation payload.");
  }
  const allowed = new Set(["creator_public_key", "push_subscription_ciphertext"]);
  if (Object.keys(value).some(key => !allowed.has(key)) ||
      !Object.hasOwn(value, "creator_public_key")) {
    throw new TypeError("Invalid Pairwise invitation payload fields.");
  }
  const creatorPublicKey = validatePairwiseRsaPublicKey(value.creator_public_key);
  const pushCiphertext = value.push_subscription_ciphertext;
  if (pushCiphertext !== undefined &&
      (typeof pushCiphertext !== "string" || !PUSH_SUBSCRIPTION_CIPHERTEXT_RE.test(pushCiphertext))) {
    throw new TypeError("Invalid encrypted Pairwise invitation push data.");
  }
  return Object.freeze({
    creator_public_key: creatorPublicKey,
    ...(pushCiphertext ? { push_subscription_ciphertext: pushCiphertext } : {})
  });
}

async function derivePairwiseInvitationPayloadKey(invitationSecret, usage) {
  requireCrypto();
  if (!isValidPairwiseRotationSecret(invitationSecret)) {
    throw new TypeError("A 256-bit invitation secret is required.");
  }
  const raw = decode64url(invitationSecret);
  const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(INVITATION_PAYLOAD_SALT));
  return crypto.subtle.deriveKey({
    name: "HKDF",
    hash: "SHA-256",
    salt,
    info: new TextEncoder().encode(INVITATION_PAYLOAD_INFO)
  }, material, { name: "AES-GCM", length: 256 }, false, [usage]);
}

export async function encryptPairwiseInvitationPayload(invitationSecret, value) {
  const payload = validatePairwiseInvitationPayload(value);
  const key = await derivePairwiseInvitationPayloadKey(invitationSecret, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(INVITATION_PAYLOAD_AAD + invitationSecret);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: aad, tagLength: 128
  }, key, new TextEncoder().encode(JSON.stringify(payload))));
  return "v1." + encode64url(iv) + "." + encode64url(ciphertext);
}

export async function decryptPairwiseInvitationPayload(invitationSecret, token) {
  if (typeof token !== "string") throw new TypeError("Invalid encrypted Pairwise invitation payload.");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new TypeError("Invalid encrypted Pairwise invitation payload.");
  }
  const iv = decode64url(parts[1]);
  const ciphertext = decode64url(parts[2]);
  if (iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > 8192) {
    throw new TypeError("Invalid encrypted Pairwise invitation payload size.");
  }
  const key = await derivePairwiseInvitationPayloadKey(invitationSecret, "decrypt");
  const aad = new TextEncoder().encode(INVITATION_PAYLOAD_AAD + invitationSecret);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv, additionalData: aad, tagLength: 128
  }, key, ciphertext);
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch {
    throw new TypeError("Invalid Pairwise invitation payload JSON.");
  }
  return validatePairwiseInvitationPayload(parsed);
}
