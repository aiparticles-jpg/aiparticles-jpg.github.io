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


async function issueDeviceAttestation({ accessToken, subscriptionId, config, fetchImpl = fetch, now = Date.now(), nonce }) {
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 8192 || /\s/.test(accessToken)) {
    const error = new Error("Missing or malformed Supabase access token.");
    error.status = 401;
    error.code = "invalid_access_token";
    throw error;
  }
  if (!isUuidV4(subscriptionId)) {
    const error = new Error("Invalid OneSignal Subscription ID.");
    error.status = 400;
    error.code = "invalid_subscription_id";
    throw error;
  }
  const { supabaseUrl, supabasePublishableKey, oneSignalRestApiKey, oneSignalAppId, attestationSecret } = config || {};
  if (!supabaseUrl || !supabasePublishableKey || !oneSignalRestApiKey ||
      !isUuidV4(oneSignalAppId) || typeof attestationSecret !== "string" ||
      Buffer.byteLength(attestationSecret, "utf8") < 32) {
    const error = new Error("Device registration is not configured.");
    error.status = 503;
    error.code = "registration_not_configured";
    throw error;
  }
  let parsed;
  try { parsed = new URL(supabaseUrl); } catch {
    const error = new Error("Invalid Supabase URL configuration.");
    error.status = 503;
    error.code = "registration_not_configured";
    throw error;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".supabase.co")) {
    const error = new Error("Invalid Supabase URL configuration.");
    error.status = 503;
    error.code = "registration_not_configured";
    throw error;
  }

  let authResponse;
  try {
    authResponse = await fetchImpl(parsed.origin + "/auth/v1/user", {
      method: "GET",
      headers: {
        "apikey": supabasePublishableKey,
        "Authorization": "Bearer " + accessToken,
        "Accept": "application/json"
      }
    });
  } catch {
    const error = new Error("Supabase Auth is unavailable.");
    error.status = 503;
    error.code = "supabase_unavailable";
    throw error;
  }
  if (authResponse.status === 401 || authResponse.status === 403) {
    const error = new Error("Supabase access token was rejected.");
    error.status = 401;
    error.code = "invalid_access_token";
    throw error;
  }
  if (!authResponse.ok) {
    const error = new Error("Supabase Auth could not validate the access token.");
    error.status = 503;
    error.code = "supabase_unavailable";
    throw error;
  }
  let authUser;
  try { authUser = await authResponse.json(); } catch { authUser = null; }
  if (!authUser || !isUuidV4(authUser.id)) {
    const error = new Error("Supabase Auth returned an invalid user identity.");
    error.status = 401;
    error.code = "invalid_access_token";
    throw error;
  }
  // The browser-side anonymous-session check is only UX validation. Enforce
  // the same requirement here, at the trusted registration boundary.
  if (authUser.is_anonymous !== true) {
    const error = new Error("Device registration requires an anonymous Supabase user.");
    error.status = 403;
    error.code = "anonymous_user_required";
    throw error;
  }

  let identityResponse;
  try {
    identityResponse = await fetchImpl(
      "https://api.onesignal.com/apps/" + encodeURIComponent(oneSignalAppId) +
      "/subscriptions/" + encodeURIComponent(subscriptionId) + "/user/identity",
      {
        method: "GET",
        headers: {
          "Authorization": "Key " + oneSignalRestApiKey,
          "Accept": "application/json"
        }
      }
    );
  } catch {
    const error = new Error("OneSignal identity service is unavailable.");
    error.status = 503;
    error.code = "onesignal_unavailable";
    throw error;
  }
  if (!identityResponse.ok) {
    const error = new Error("OneSignal could not verify this subscription.");
    error.status = identityResponse.status === 404 ? 403 : 503;
    error.code = identityResponse.status === 404 ? "subscription_not_found" : "onesignal_unavailable";
    throw error;
  }
  let identity;
  try { identity = await identityResponse.json(); } catch { identity = null; }
  const externalId = identity?.identity?.external_id;
  if (typeof externalId !== "string" || externalId.toLowerCase() !== authUser.id.toLowerCase()) {
    const error = new Error("OneSignal subscription is not linked to the authenticated Supabase user.");
    error.status = 403;
    error.code = "subscription_owner_mismatch";
    throw error;
  }

  const attestation = signDeviceAttestation({
    userId: authUser.id,
    subscriptionId,
    secret: attestationSecret,
    now,
    ...(nonce ? { nonce } : {})
  });
  return Object.freeze({
    attestation,
    issued_at: now,
    expires_at: now + MAX_AGE_MS
  });
}

module.exports = {
  isUuidV4,
  signDeviceAttestation,
  verifyDeviceAttestation,
  ATTESTATION_VERSION,
  ATTESTATION_PURPOSE,
  ATTESTATION_AUDIENCE,
  MAX_AGE_MS,
  issueDeviceAttestation
};
