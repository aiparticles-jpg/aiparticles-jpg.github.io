"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isUuidV4,
  signDeviceAttestation,
  verifyDeviceAttestation,
  MAX_AGE_MS,
  issueDeviceAttestation
} = require("../device-registration");

const secret = "test-only-secret-with-at-least-32-bytes";
const userId = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const subscriptionId = "31ebe68c-faa7-4c2e-8363-5003c1556b97";
const nonce = "a15e8b6f-8e32-4f12-9c1d-3b2d4e5f6a70";

test("UUID validator accepts UUIDv4 and rejects other shapes", () => {
  assert.equal(isUuidV4(userId), true);
  assert.equal(isUuidV4(subscriptionId), true);
  assert.equal(isUuidV4("31ebe68c-faa7-7c2e-8363-5003c1556b97"), false);
  assert.equal(isUuidV4("not-a-uuid"), false);
});

test("signed device attestation carries only server-authenticated binding", () => {
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: 1_800_000_000_000, nonce });
  const verified = verifyDeviceAttestation(token, secret, { now: 1_800_000_001_000 });
  assert.deepEqual(verified, {
    v: 1,
    purpose: "voicelink-device-registration",
    aud: "supabase-device-registration",
    user_id: userId,
    subscription_id: subscriptionId,
    issued_at: 1_800_000_000_000,
    nonce
  });
});

test("attestation rejects tampering, a different secret, and malformed tokens", () => {
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: 1_800_000_000_000, nonce });
  const [payload, signature] = token.split(".");
  assert.equal(verifyDeviceAttestation(payload + "." + "A".repeat(signature.length), secret, { now: 1_800_000_000_001 }), null);
  assert.equal(verifyDeviceAttestation(token, secret + "-wrong", { now: 1_800_000_000_001 }), null);
  for (const invalid of ["", ".", "a.b.c", "not-base64.not-signature"]) {
    assert.equal(verifyDeviceAttestation(invalid, secret, { now: 1_800_000_000_001 }), null);
  }
});

test("attestation enforces five-minute lifetime and bounded future clock skew", () => {
  const issued = 1_800_000_000_000;
  const token = signDeviceAttestation({ userId, subscriptionId, secret, now: issued, nonce });
  assert.notEqual(verifyDeviceAttestation(token, secret, { now: issued + MAX_AGE_MS }), null);
  assert.equal(verifyDeviceAttestation(token, secret, { now: issued + MAX_AGE_MS + 1 }), null);
  assert.equal(verifyDeviceAttestation(token, secret, { now: issued - 30_001 }), null);
});

test("signing rejects short secrets and non-v4 identities", () => {
  assert.throws(() => signDeviceAttestation({ userId, subscriptionId, secret: "short", now: 1, nonce }), /at least 32 bytes/);
  assert.throws(() => signDeviceAttestation({ userId: "not-a-uuid", subscriptionId, secret, now: 1, nonce }), /UUID v4/);
});


const config = {
  supabaseUrl: "https://example-project.supabase.co",
  supabasePublishableKey: "sb_publishable_test",
  oneSignalRestApiKey: "test-onesignal-rest-key",
  oneSignalAppId: "6eba7e51-55f4-4230-b78b-70c6dd293054",
  attestationSecret: secret
};

function response(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

test("registration derives the user from the validated JWT and confirms the OneSignal alias", async () => {
  const requests = [];
  const result = await issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config,
    now: 1_800_000_000_000,
    nonce,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("/auth/v1/user")) return response(200, { id: userId, is_anonymous: true });
      return response(200, { identity: { external_id: userId } });
    }
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://example-project.supabase.co/auth/v1/user");
  assert.equal(requests[0].options.headers.Authorization, "Bearer a-valid-test-access-token-long-enough");
  assert.equal(requests[1].url, "https://api.onesignal.com/apps/" + config.oneSignalAppId + "/subscriptions/" + subscriptionId + "/user/identity");
  assert.equal(requests[1].options.headers.Authorization, "Key " + config.oneSignalRestApiKey);
  const verified = verifyDeviceAttestation(result.attestation, secret, { now: 1_800_000_000_001 });
  assert.equal(verified.user_id, userId);
  assert.equal(verified.subscription_id, subscriptionId);
  assert.equal(result.expires_at - result.issued_at, MAX_AGE_MS);
});

test("registration rejects authenticated non-anonymous Supabase users before querying OneSignal", async () => {
  let oneSignalCalled = false;
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config,
    fetchImpl: async url => {
      if (url.endsWith("/auth/v1/user")) return response(200, { id: userId, is_anonymous: false });
      oneSignalCalled = true;
      return response(200, { identity: { external_id: userId } });
    }
  }), error => error.status === 403 && error.code === "anonymous_user_required");
  assert.equal(oneSignalCalled, false);
});

test("registration accepts an anonymous Supabase user", async () => {
  const result = await issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config,
    fetchImpl: async url => url.endsWith("/auth/v1/user")
      ? response(200, { id: userId, is_anonymous: true })
      : response(200, { identity: { external_id: userId } })
  });
  assert.ok(result.attestation);
});

test("registration rejects a OneSignal subscription linked to another Supabase user", async () => {
  let oneSignalCalled = false;
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config,
    fetchImpl: async url => {
      if (url.endsWith("/auth/v1/user")) return response(200, { id: userId, is_anonymous: true });
      oneSignalCalled = true;
      return response(200, { identity: { external_id: "31ebe68c-faa7-4c2e-8363-5003c1556b97" } });
    }
  }), error => error.status === 403 && error.code === "subscription_owner_mismatch");
  assert.equal(oneSignalCalled, true);
});

test("registration rejects invalid Supabase tokens before querying OneSignal", async () => {
  let calls = 0;
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config,
    fetchImpl: async () => {
      calls += 1;
      return response(401, { message: "invalid token" });
    }
  }), error => error.status === 401 && error.code === "invalid_access_token");
  assert.equal(calls, 1);
});

test("registration fails closed when OneSignal identity is absent or subscription is unknown", async () => {
  for (const identityResponse of [
    response(200, { identity: { onesignal_id: "31ebe68c-faa7-4c2e-8363-5003c1556b97" } }),
    response(404, { errors: [{ code: "not_found" }] })
  ]) {
    await assert.rejects(issueDeviceAttestation({
      accessToken: "a-valid-test-access-token-long-enough",
      subscriptionId,
      config,
      fetchImpl: async url => url.endsWith("/auth/v1/user") ? response(200, { id: userId, is_anonymous: true }) : identityResponse
    }), error => error.status === 403);
  }
});

test("registration rejects missing secrets, malformed subscription IDs, and unsafe Supabase URLs", async () => {
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config: { ...config, attestationSecret: "" }
  }), error => error.status === 503);
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId: "not-a-uuid",
    config
  }), error => error.status === 400);
  await assert.rejects(issueDeviceAttestation({
    accessToken: "a-valid-test-access-token-long-enough",
    subscriptionId,
    config: { ...config, supabaseUrl: "http://example-project.supabase.co" }
  }), error => error.status === 503);
});
