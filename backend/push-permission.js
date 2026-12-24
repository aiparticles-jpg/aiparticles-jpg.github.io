"use strict";

const crypto = require("crypto");
const AAD = Buffer.from("voicelink:owner-push-credential:v2", "utf8");
const PERMISSION_DOMAIN = "voicelink:push-permission:v2:";
const CREDENTIAL_DOMAIN = "voicelink:owner-push-credential:v2:";

function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("invalid_encoding");
  return bytes;
}
function verifyCredential(token, expectedOwnerId, credentialPublicKey, aesKeyHex) {
  if (!isUuid(expectedOwnerId) || typeof credentialPublicKey !== "string" ||
      typeof aesKeyHex !== "string" || !/^[0-9a-f]{64}$/i.test(aesKeyHex) ||
      typeof token !== "string" || token.length > 4096) throw new Error("invalid_push_credential");
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v2") throw new Error("invalid_push_credential");
  const iv = decodeBase64Url(parts[1]);
  const encrypted = decodeBase64Url(parts[2]);
  const signature = decodeBase64Url(parts[3]);
  if (iv.length !== 12 || encrypted.length < 17 || signature.length !== 64) throw new Error("invalid_push_credential");
  const signed = CREDENTIAL_DOMAIN + expectedOwnerId.toLowerCase() + ":" + parts[1] + "." + parts[2];
  if (!crypto.verify(null, Buffer.from(signed, "utf8"), credentialPublicKey, signature)) {
    throw new Error("invalid_push_credential_signature");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(aesKeyHex, "hex"), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(encrypted.subarray(0, encrypted.length - 16)),
    decipher.final()
  ]).toString("utf8");
  const owner = JSON.parse(plaintext);
  if (!owner || typeof owner !== "object" || Array.isArray(owner) ||
      Object.keys(owner).sort().join("|") !== "o|s" ||
      owner.o !== expectedOwnerId.toLowerCase() || !isUuid(owner.s)) {
    throw new Error("invalid_push_credential_payload");
  }
  return owner;
}
function readCredentialOwnerId(token, aesKeyHex) {
  if (typeof token !== "string" || token.length > 4096 || typeof aesKeyHex !== "string" || !/^[0-9a-f]{64}$/i.test(aesKeyHex)) throw new Error("invalid_push_credential");
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v2") throw new Error("invalid_push_credential");
  const iv = decodeBase64Url(parts[1]);
  const encrypted = decodeBase64Url(parts[2]);
  const signature = decodeBase64Url(parts[3]);
  if (iv.length !== 12 || encrypted.length < 17 || signature.length !== 64) throw new Error("invalid_push_credential");
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(aesKeyHex, "hex"), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
  const plaintext = Buffer.concat([decipher.update(encrypted.subarray(0, encrypted.length - 16)), decipher.final()]).toString("utf8");
  const owner = JSON.parse(plaintext);
  if (!owner || typeof owner !== "object" || Array.isArray(owner) || Object.keys(owner).sort().join("|") !== "o|s" || !isUuid(owner.o) || !isUuid(owner.s)) throw new Error("invalid_push_credential_payload");
  return owner.o.toLowerCase();
}
function validatePushPermissionRequest(body, now, permissionPublicKey, credentialPublicKey, aesKeyHex) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const allowedKeys = new Set(["v", "user_id", "timestamp", "event", "call_id", "permission", "expires_at", "sender_name", "invitation_id"]);
  if (Object.keys(body).some(key => !allowedKeys.has(key))) return null;
  if (body.v !== 2 || !isUuid(body.user_id) ||
      !Number.isSafeInteger(body.timestamp) || Math.abs(now - body.timestamp) > 60_000 ||
      !["incoming_call","new_message","contact_request","call_cancelled","call_ignored","call_ended"].includes(body.event) ||
      !isUuid(body.call_id) || typeof body.permission !== "string" || body.permission.length > 8192 ||
      !Number.isSafeInteger(body.expires_at)) return null;
  if (body.event === "contact_request") {
    if (typeof body.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.invitation_id)) return null;
  } else if (body.invitation_id !== undefined) return null;
  if (body.sender_name !== undefined &&
      (typeof body.sender_name !== "string" || body.sender_name.length > 40 ||
       body.sender_name.trim() !== body.sender_name || /[\u0000-\u001f\u007f]/.test(body.sender_name))) return null;
  try {
    const parts = body.permission.split(".");
    if (parts.length !== 3 || parts[0] !== "v2") return null;
    const payloadText = decodeBase64Url(parts[1]).toString("utf8");
    const payload = JSON.parse(payloadText);
    const signature = decodeBase64Url(parts[2]);
    if (JSON.stringify(payload) !== payloadText || signature.length !== 64 ||
        !crypto.verify(null, Buffer.from(PERMISSION_DOMAIN + payloadText, "utf8"), permissionPublicKey, signature)) return null;
    const expected = ["allowed_sender_user_id","aud","owner_credential","owner_surrogate_for_redeemer","purpose","sender_surrogate_for_recipient","v"];
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        Object.keys(payload).sort().join("|") !== expected.join("|") ||
        payload.v !== 2 || payload.purpose !== "voicelink-push-permission" ||
        payload.aud !== "voicelink-render-push" ||
        !isUuid(payload.allowed_sender_user_id) ||
        payload.allowed_sender_user_id.toLowerCase() !== body.user_id.toLowerCase() ||
        typeof payload.owner_surrogate_for_redeemer !== "string" ||
        !/^[0-9a-f]{16}$/.test(payload.owner_surrogate_for_redeemer) ||
        typeof payload.sender_surrogate_for_recipient !== "string" ||
        !/^[0-9a-f]{16}$/.test(payload.sender_surrogate_for_recipient)) return null;
    const ownerId = readCredentialOwnerId(payload.owner_credential, aesKeyHex);
    if (ownerId === payload.allowed_sender_user_id.toLowerCase()) return null;
    const owner = verifyCredential(payload.owner_credential, ownerId, credentialPublicKey, aesKeyHex);
    return {
      user_id: body.user_id,
      event: body.event,
      call_id: body.call_id,
      recipient_subscription_id: owner.s,
      sender_surrogate: payload.sender_surrogate_for_recipient,
      expires_at: body.expires_at,
      ...(body.event === "contact_request" ? { invitation_id: body.invitation_id } : {}),
      ...(typeof body.sender_name === "string" && body.sender_name ? { sender_name: body.sender_name } : {})
    };
  } catch {
    return null;
  }
}
module.exports = { validatePushPermissionRequest, verifyCredential };
