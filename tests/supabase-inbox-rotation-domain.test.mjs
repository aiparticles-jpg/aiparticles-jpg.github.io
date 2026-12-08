import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { processSupabaseInboxKeyRotation, promoteSupabaseInboxPendingKey } from "../js/supabase-inbox-rotation-domain.mjs";

const me = "11111111-1111-4111-8111-111111111111";
const peer = "22222222-2222-4222-8222-222222222222";
const secret = "A".repeat(43);
const nextSecret = "B".repeat(43);
const grantId = "C".repeat(43);
const now = 1_800_000_000_000;
const UUID_RE_TEST = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validGrant = async () => ({ ok: true, code: "ACTIVE" });

function setup(contact) {
  const calls = [];
  let current = { user_id: peer, name: "peer", invitation_id: secret, grant_id: grantId, ...contact };
  return {
    calls,
    getContact: async id => id === peer ? current : null,
    updateContact: async (id, patch) => {
      calls.push({ id, patch });
      if (id !== peer) return null;
      current = { ...current, ...patch };
      return current;
    },
    get current() { return current; }
  };
}

test("incoming rotation request creates and persists pending key and returns encrypted response", async () => {
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["encrypt", "decrypt"]
  );
  const publicKey = new Uint8Array(await webcrypto.subtle.exportKey("spki", pair.publicKey));
  const b64 = Buffer.from(publicKey).toString("base64url");
  const store = setup({});
  const result = await processSupabaseInboxKeyRotation({
    type: "text",
    payload: { from: peer, to: me, grant_id: grantId, message_id: "33333333-3333-4333-8333-333333333333", created_at: now, text: "hello",
      rotation_request: { rotation_id: "44444444-4444-4444-8444-444444444444", public_key: b64 } },
    localUserId: me, ...store, resolveGrant: validGrant, cryptoImpl: webcrypto, now
  });
  assert.equal(result.ok, true);
  assert.equal(result.rotationResponse.rotation_id, "44444444-4444-4444-8444-444444444444");
  assert.match(store.current.pending_secret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(store.current.rotation_response_id, result.rotationResponse.rotation_id);
  const decrypted = new Uint8Array(await webcrypto.subtle.decrypt(
    { name: "RSA-OAEP" }, pair.privateKey, Buffer.from(result.rotationResponse.encrypted_key, "base64url")
  ));
  assert.equal(decrypted.length, 32);
});

test("repeated rotation request reuses the exact stored ciphertext", async () => {
  const rotationId = "44444444-4444-4444-8444-444444444444";
  const store = setup({ pending_secret: nextSecret, pending_rotation_id: rotationId, rotation_response_id: rotationId, rotation_response_ciphertext: "ciphertext" });
  const result = await processSupabaseInboxKeyRotation({
    type: "text",
    payload: { from: peer, to: me, grant_id: grantId, message_id: "33333333-3333-4333-8333-333333333333", created_at: now, text: "hello",
      rotation_request: { rotation_id: rotationId, public_key: "ignored-on-replay" } },
    localUserId: me, ...store, resolveGrant: validGrant, cryptoImpl: webcrypto, now
  });
  assert.equal(result.rotationResponse.encrypted_key, "ciphertext");
  assert.equal(store.calls.length, 0);
});

test("incoming rotation response decrypts key and atomically switches current key", async () => {
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true, ["encrypt", "decrypt"]
  );
  const rotationId = "44444444-4444-4444-8444-444444444444";
  const raw = webcrypto.getRandomValues(new Uint8Array(32));
  const encrypted = await webcrypto.subtle.encrypt({ name: "RSA-OAEP" }, pair.publicKey, raw);
  const store = setup({ rotation_id: rotationId, rotation_private_key: pair.privateKey });
  const result = await processSupabaseInboxKeyRotation({
    type: "rotation_response",
    payload: { from: peer, to: me, grant_id: grantId, rotation_id: rotationId, encrypted_key: Buffer.from(encrypted).toString("base64url") },
    localUserId: me, ...store, resolveGrant: validGrant, cryptoImpl: webcrypto, now
  });
  assert.equal(result.rotationApplied, true);
  assert.equal(store.current.previous_secret, secret);
  assert.equal(store.current.previous_secret_at, now);
  assert.equal(store.current.invitation_id, Buffer.from(raw).toString("base64url"));
  assert.equal(store.current.rotation_private_key, null);
});

test("pending key promotion requires an active grant and preserves old key", async () => {
  const rotationId = "44444444-4444-4444-8444-444444444444";
  const store = setup({ pending_secret: nextSecret, pending_rotation_id: rotationId, rotation_response_id: rotationId });
  const payload = { from: peer, to: me, grant_id: grantId, message_id: "33333333-3333-4333-8333-333333333333", created_at: now, text: "hello" };
  const rejected = await promoteSupabaseInboxPendingKey({
    type: "text", payload, localUserId: me, ...store,
    resolveGrant: async () => ({ ok: false, code: "GRANT_INACTIVE" }), now
  });
  assert.equal(rejected.ok, false);
  assert.equal(store.current.invitation_id, secret);
  const accepted = await promoteSupabaseInboxPendingKey({
    type: "text", payload, localUserId: me, ...store, resolveGrant: validGrant, now
  });
  assert.equal(accepted.promoted, true);
  assert.equal(store.current.invitation_id, nextSecret);
  assert.equal(store.current.previous_secret, secret);
  assert.equal(store.current.pending_secret, null);
});

test("rejects invalid payload before touching local storage", async () => {
  const store = setup({});
  const result = await processSupabaseInboxKeyRotation({
    type: "rotation_response", payload: { from: peer, to: me, grant_id: grantId, rotation_id: "bad", encrypted_key: "x" },
    localUserId: me, ...store, resolveGrant: validGrant, cryptoImpl: webcrypto, now
  });
  assert.equal(result.ok, false);
  assert.equal(store.calls.length, 0);
});


test("outgoing rotation keypair is generated and persisted in the worker domain", async () => {
  const { initiateSupabaseInboxKeyRotation } = await import("../js/supabase-inbox-rotation-domain.mjs");
  const store = setup({});
  const result = await initiateSupabaseInboxKeyRotation({
    peerId: peer, localUserId: me, ...store, cryptoImpl: webcrypto, now
  });
  assert.equal(result.ok, true);
  assert.equal(result.reused, false);
  assert.match(result.rotation.rotation_id, UUID_RE_TEST);
  assert.ok(result.rotation.public_key.length > 100);
  assert.equal(store.current.rotation_id, result.rotation.rotation_id);
  assert.equal(store.current.rotation_public_key, result.rotation.public_key);
  assert.equal(store.current.rotation_private_key.extractable, false);
  const roundTrip = await webcrypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    await webcrypto.subtle.importKey("spki", Buffer.from(result.rotation.public_key, "base64url"),
      { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]),
    new Uint8Array([1, 2, 3])
  );
  const decrypted = await webcrypto.subtle.decrypt(
    { name: "RSA-OAEP" }, store.current.rotation_private_key, roundTrip
  );
  assert.deepEqual([...new Uint8Array(decrypted)], [1, 2, 3]);
});

test("concurrent outgoing rotation requests share one persisted keypair", async () => {
  const { initiateSupabaseInboxKeyRotation } = await import("../js/supabase-inbox-rotation-domain.mjs");
  const store = setup({});
  const [a, b] = await Promise.all([
    initiateSupabaseInboxKeyRotation({ peerId: peer, localUserId: me, ...store, cryptoImpl: webcrypto, now }),
    initiateSupabaseInboxKeyRotation({ peerId: peer, localUserId: me, ...store, cryptoImpl: webcrypto, now })
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.rotation.rotation_id, b.rotation.rotation_id);
  assert.equal(store.calls.length, 1);
});

test("outgoing rotation reuses an existing request and does not replace pending or previous keys", async () => {
  const { initiateSupabaseInboxKeyRotation } = await import("../js/supabase-inbox-rotation-domain.mjs");
  const existing = setup({ rotation_id: "44444444-4444-4444-8444-444444444444",
    rotation_public_key: "public-key", rotation_private_key: {} });
  const reused = await initiateSupabaseInboxKeyRotation({
    peerId: peer, localUserId: me, ...existing, cryptoImpl: webcrypto, now
  });
  assert.equal(reused.rotation.rotation_id, existing.current.rotation_id);
  assert.equal(reused.reused, true);
  assert.equal(existing.calls.length, 0);

  for (const contact of [{ pending_secret: nextSecret }, { previous_secret: nextSecret }]) {
    const store = setup(contact);
    const blocked = await initiateSupabaseInboxKeyRotation({
      peerId: peer, localUserId: me, ...store, cryptoImpl: webcrypto, now
    });
    assert.equal(blocked.ok, true);
    assert.equal(blocked.rotation, null);
    assert.equal(store.calls.length, 0);
  }
});


test("outgoing rotation rejects invalid identities without reading or mutating contacts", async () => {
  const { initiateSupabaseInboxKeyRotation } = await import("../js/supabase-inbox-rotation-domain.mjs");
  const store = setup({});
  const result = await initiateSupabaseInboxKeyRotation({
    peerId: "not-a-uuid", localUserId: me, ...store, cryptoImpl: webcrypto, now
  });
  assert.deepEqual(result, { ok: false, code: "INVALID_ROTATION_INITIATION" });
  assert.equal(store.calls.length, 0);
});

test("SharedWorker response publisher sends rotation response and keeps ciphertext out of page result", async () => {
  const rotationId = "44444444-4444-4444-8444-444444444444";
  const store = setup({ pending_secret: nextSecret, pending_rotation_id: rotationId,
    rotation_response_id: rotationId, rotation_response_ciphertext: "saved-ciphertext" });
  const published = [];
  const result = await processSupabaseInboxKeyRotation({
    type: "text",
    payload: { from: peer, to: me, grant_id: grantId,
      message_id: "33333333-3333-4333-8333-333333333333", created_at: now, text: "hello",
      rotation_request: { rotation_id: rotationId, public_key: "ignored-on-replay" } },
    localUserId: me, ...store, resolveGrant: validGrant, cryptoImpl: webcrypto, now,
    publishRotationResponse: async ({ peerId, response }) => {
      published.push({ peerId, response });
      return { sequence: "19" };
    }
  });
  assert.equal(result.ok, true);
  assert.equal(result.rotationResponseSent, true);
  assert.equal(Object.hasOwn(result, "rotationResponse"), false);
  assert.equal(published.length, 1);
  assert.equal(published[0].peerId, peer);
  assert.equal(published[0].response.rotation_id, rotationId);
  assert.equal(published[0].response.encrypted_key, "saved-ciphertext");
});
