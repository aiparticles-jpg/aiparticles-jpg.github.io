"use strict";

const crypto = require("node:crypto");

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ATTESTATION_VERSION = 1;
const ATTESTATION_PURPOSE = "voicelink-device-registration";
const ATTESTATION_AUDIENCE = "supabase-device-registration";
const MAX_AGE_MS = 5 * 60 * 1000;
const CLOCK_SKEW_MS = 30 * 1000;

function isUuidV4(value) {
  return typeof value === "string" && UUID_V4_RE.test(value);
}

function decodeBase64Url(value) {
  return Buffer.from(value, "base64url");
}

function signDeviceAttestation({ userId, subscriptionId, secret, now = Date.now(), nonce = crypto.randomUUID() }) {
  if (!isUuidV4(userId) || !isUuidV4(subscriptionId)) throw new TypeError("Valid UUID v4 identities are required.");
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) throw new TypeError("Device attestation secret must contain at least 32 bytes.");
  if (!Number.isSafeInteger(now) || !isUuidV4(nonce)) throw new TypeError("Invalid attestation timestamp or nonce.");
  const payload = {
    v: ATTESTATION_VERSION,
    purpose: ATTESTATION_PURPOSE,
    aud: ATTESTATION_AUDIENCE,
    user_id: userId.toLowerCase(),
    subscription_id: subscriptionId.toLowerCase(),
    issued_at: now,
    nonce: nonce.toLowerCase()
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url");
  return encoded + "." + signature;
}

function verifyDeviceAttestation(token, secret, { now = Date.now() } = {}) {
  if (typeof token !== "string" || token.length > 2048 || typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  let payload;
  let supplied;
  try {
    payload = JSON.parse(decodeBase64Url(parts[0]).toString("utf8"));
    supplied = decodeBase64Url(parts[1]);
  } catch {
    return null;
  }
  const expected = crypto.createHmac("sha256", secret).update(parts[0], "utf8").digest();
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  if (!payload || payload.v !== ATTESTATION_VERSION ||
      payload.purpose !== ATTESTATION_PURPOSE || payload.aud !== ATTESTATION_AUDIENCE ||
      !isUuidV4(payload.user_id) || !isUuidV4(payload.subscription_id) ||
      !isUuidV4(payload.nonce) || !Number.isSafeInteger(payload.issued_at)) return null;
  if (now - payload.issued_at > MAX_AGE_MS || payload.issued_at - now > CLOCK_SKEW_MS) return null;
  return Object.freeze({
    user_id: payload.user_id.toLowerCase(),
    subscription_id: payload.subscription_id.toLowerCase(),
    issued_at: payload.issued_at,
    nonce: payload.nonce.toLowerCase(),
    purpose: payload.purpose,
    aud: payload.aud,
    v: payload.v
  });
}

module.exports = {
  isUuidV4,
  signDeviceAttestation,
  verifyDeviceAttestation,
  ATTESTATION_VERSION,
  ATTESTATION_PURPOSE,
  ATTESTATION_AUDIENCE,
  MAX_AGE_MS
};
