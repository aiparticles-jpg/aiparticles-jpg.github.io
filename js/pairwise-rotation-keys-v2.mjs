const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{300,800}$/;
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
  const privateBytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  try {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8", privateBytes, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]
    );
    return Object.freeze({ publicKey: encode64url(publicBytes), privateKey });
  } finally { privateBytes.fill(0); }
}
export async function createPairwiseRotationMaterial(peerPublicKey) {
  requireCrypto();
  validatePairwiseRsaPublicKey(peerPublicKey);
  const peerKey = await crypto.subtle.importKey(
    "spki", decode64url(peerPublicKey),
    { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]
  );
  const raw = crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, peerKey, raw));
    const own = await createPairwiseRsaKeyPair();
    return Object.freeze({
      sharedSecret: encode64url(raw),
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
export async function encryptPairwiseInvitationPublicKey(invitationSecret, publicKey) {
  requireCrypto();
  if (!isValidPairwiseRotationSecret(invitationSecret)) throw new TypeError("A 256-bit invitation secret is required.");
  validatePairwiseRsaPublicKey(publicKey);
  const raw = decode64url(invitationSecret);
  const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("voicelink-pairwise-invitation-v2"));
  const key = await crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256", salt,
    info: new TextEncoder().encode("voicelink-pairwise-invitation-v2|public-key")
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: new TextEncoder().encode("voicelink:invitation-public-key:v2"), tagLength: 128
  }, key, new TextEncoder().encode(publicKey)));
  const framed = new Uint8Array(iv.length + ciphertext.length);
  framed.set(iv); framed.set(ciphertext, iv.length);
  return encode64url(framed);
}
export async function decryptPairwiseInvitationPublicKey(invitationSecret, ciphertext) {
  requireCrypto();
  if (!isValidPairwiseRotationSecret(invitationSecret) || typeof ciphertext !== "string") {
    throw new TypeError("Invalid encrypted invitation public key.");
  }
  const bytes = decode64url(ciphertext);
  if (bytes.length < 29 || bytes.length > 2048) throw new TypeError("Invalid encrypted invitation public key size.");
  const raw = decode64url(invitationSecret);
  const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("voicelink-pairwise-invitation-v2"));
  const key = await crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256", salt,
    info: new TextEncoder().encode("voicelink-pairwise-invitation-v2|public-key")
  }, material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: bytes.slice(0, 12),
    additionalData: new TextEncoder().encode("voicelink:invitation-public-key:v2"), tagLength: 128
  }, key, bytes.slice(12));
  const publicKey = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  return validatePairwiseRsaPublicKey(publicKey);
}
