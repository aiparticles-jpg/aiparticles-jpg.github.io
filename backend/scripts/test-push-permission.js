"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  decryptPushPermission,
  validatePushPermissionRequest
} = require("../push-permission");

const key = crypto.randomBytes(32);
const keyHex = key.toString("hex");
const sender = "11111111-1111-4111-8111-111111111111";
const recipientSubscription = "22222222-2222-4222-8222-222222222222";
const senderSurrogate = "a".repeat(16);

function encrypt(payload, iv = crypto.randomBytes(12)) {
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from("voicelink:push-permission:v1", "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), "utf8")),
    cipher.final()
  ]);
  return "v1." + iv.toString("base64url") + "." +
    Buffer.concat([ciphertext, cipher.getAuthTag()]).toString("base64url");
}

const validPayload = {
  v: 1,
  purpose: "voicelink-push-permission",
  aud: "voicelink-render-push",
  allowed_sender_user_id: sender,
  recipient_subscription_id: recipientSubscription,
  sender_surrogate_for_recipient: senderSurrogate
};
const permission = encrypt(validPayload);

assert.deepEqual(decryptPushPermission(permission, keyHex), validPayload);

const now = Date.now();
const request = {
  v: 2,
  user_id: sender,
  timestamp: now,
  event: "new_message",
  call_id: "33333333-3333-4333-8333-333333333333",
  permission,
  expires_at: now + 60_000
};
const event = validatePushPermissionRequest(request, now, keyHex);
assert.equal(event.recipient_subscription_id, recipientSubscription);
assert.equal(event.sender_surrogate, senderSurrogate);
assert.equal(event.user_id, sender);
assert.equal(Object.hasOwn(event, "permission"), false);

assert.equal(validatePushPermissionRequest({
  ...request,
  recipient_subscription_id: recipientSubscription
}, now, keyHex), null, "browser-selected recipient Subscription ID is rejected");

assert.equal(validatePushPermissionRequest({
  ...request,
  user_id: "44444444-4444-4444-8444-444444444444"
}, now, keyHex), null, "permission cannot be replayed by a different sender");

const tampered = permission.slice(0, -1) + (permission.endsWith("A") ? "B" : "A");
assert.throws(() => decryptPushPermission(tampered, keyHex));

assert.throws(() => decryptPushPermission(permission, "bad-key"));
assert.equal(validatePushPermissionRequest({ ...request, permission: "v1.bad.bad" }, now, keyHex), null);

const extraPayload = encrypt({ ...validPayload, recipient_user_id: recipientSubscription });
assert.throws(() => decryptPushPermission(extraPayload, keyHex));

console.log("push permission crypto and request validation tests passed");
