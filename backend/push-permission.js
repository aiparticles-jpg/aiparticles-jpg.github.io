"use strict";

const crypto = require("crypto");

const AAD = Buffer.from("voicelink:push-permission:v1", "utf8");
const ALLOWED_EVENTS = new Set([
  "incoming_call",
  "new_message",
  "contact_request",
  "call_cancelled",
  "call_ignored",
  "call_ended"
]);

function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function decodeBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("invalid_permission_encoding");
  }
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) {
    throw new Error("invalid_permission_encoding");
  }
  return decoded;
}

function decryptPushPermission(token, keyHex) {
  if (typeof keyHex !== "string" || !/^[0-9a-f]{16}$/i.test(keyHex)) {
    throw new Error("push_permission_key_unavailable");
  }
  if (typeof token !== "string" || token.length > 4096) {
    throw new Error("invalid_push_permission");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("unsupported_push_permission_version");
  }

  const iv = decodeBase64Url(parts[1]);
  const encrypted = decodeBase64Url(parts[2]);
  if (iv.length !== 12 || encrypted.length < 17) {
    throw new Error("invalid_push_permission_length");
  }

  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const tag = encrypted.subarray(encrypted.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);

  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const payload = JSON.parse(plaintext.toString("utf8"));
  const expectedKeys = [
    "allowed_sender_user_id",
    "aud",
    "purpose",
    "recipient_subscription_id",
    "sender_surrogate_for_recipient",
    "v"
  ];
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).sort().join("|") !== expectedKeys.join("|") ||
      payload.v !== 1 ||
      payload.purpose !== "voicelink-push-permission" ||
      payload.aud !== "voicelink-render-push" ||
      !isUuid(payload.allowed_sender_user_id) ||
      !isUuid(payload.recipient_subscription_id) ||
      typeof payload.sender_surrogate_for_recipient !== "string" ||
      !/^[0-9a-f]{16}$/.test(payload.sender_surrogate_for_recipient)) {
    throw new Error("invalid_push_permission_payload");
  }

  return payload;
}

function validatePushPermissionRequest(body, now, keyHex) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const allowedKeys = new Set([
    "v", "user_id", "timestamp", "event", "call_id",
    "permission", "expires_at", "sender_name", "invitation_id"
  ]);
  if (Object.keys(body).some(key => !allowedKeys.has(key))) return null;
  if (body.v !== 2 || !isUuid(body.user_id) ||
      !Number.isSafeInteger(body.timestamp) || Math.abs(now - body.timestamp) > 60_000 ||
      !ALLOWED_EVENTS.has(body.event) || !isUuid(body.call_id) ||
      typeof body.permission !== "string" || body.permission.length > 4096 ||
      !Number.isSafeInteger(body.expires_at)) return null;

  if (body.event === "contact_request") {
    if (typeof body.invitation_id !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(body.invitation_id)) return null;
  } else if (body.invitation_id !== undefined) {
    return null;
  }

  if (body.sender_name !== undefined &&
      (typeof body.sender_name !== "string" || body.sender_name.length > 40 ||
       body.sender_name.trim() !== body.sender_name ||
       /[\u0000-\u001f\u007f]/.test(body.sender_name))) return null;

  let permission;
  try {
    permission = decryptPushPermission(body.permission, keyHex);
  } catch {
    return null;
  }
  if (permission.allowed_sender_user_id.toLowerCase() !== body.user_id.toLowerCase()) {
    return null;
  }

  return {
    user_id: body.user_id,
    event: body.event,
    call_id: body.call_id,
    recipient_subscription_id: permission.recipient_subscription_id,
    sender_surrogate: permission.sender_surrogate_for_recipient,
    expires_at: body.expires_at,
    ...(body.event === "contact_request" ? { invitation_id: body.invitation_id } : {}),
    ...(typeof body.sender_name === "string" && body.sender_name ? { sender_name: body.sender_name } : {})
  };
}

module.exports = {
  decryptPushPermission,
  validatePushPermissionRequest
};
