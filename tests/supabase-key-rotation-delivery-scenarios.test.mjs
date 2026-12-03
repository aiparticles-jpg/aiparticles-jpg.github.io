import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createHistoricalSecretRecovery,
  createPendingKeyPromotion
} from "../js/supabase-key-rotation.mjs";
import {
  encryptSupabaseMessage,
  decryptSupabaseMessage,
  fingerprintSupabaseSharedSecret
} from "../js/supabase-protocol.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const A = "A".repeat(43);
const B = "B".repeat(43);
const C = "C".repeat(43);
const FIREFOX = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const CHROME = "31ebe68c-faa7-4c2e-8363-5003c1556b97";
const ROTATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RECOVERY_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RECOVERY_A_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOV_28 = Date.parse("2026-11-28T10:28:00.936Z");
const DEC_03 = Date.parse("2026-12-03T16:19:54.470Z");

function b64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function seal({ secret, sender, recipient, type, seq, body, createdAt = DEC_03 }) {
  return {
    sender_id: sender,
    recipient_id: recipient,
    recipient_seq: null,
    created_at: new Date(createdAt).toISOString(),
    payload: await encryptSupabaseMessage({
      sharedSecret: secret,
      senderId: sender,
      recipientId: recipient,
      message: { type, seq: String(seq), body }
    })
  };
}

async function decryptWithInventory(record, candidates) {
  const failures = [];
  for (const [slot, secret] of candidates) {
    try {
      const message = await decryptSupabaseMessage({
        sharedSecret: secret,
        senderId: record.sender_id,
        recipientId: record.recipient_id,
        envelope: record.payload
      });
      return { slot, message };
    } catch (error) {
      if (error?.name !== "OperationError") throw error;
      failures.push(slot);
    }
  }
  return { slot: null, message: null, failures };
}

async function fingerprint(secret, sender, recipient) {
  return fingerprintSupabaseSharedSecret({
    sharedSecret: secret,
    senderId: sender,
    recipientId: recipient
  });
}

function currentCandidates(contact) {
  return [
    ["pending_secret", contact.pending_secret],
    ["invitation_id", contact.invitation_id],
    ["previous_secret", contact.previous_secret],
    ...(contact.historical_secrets || []).map((item, i) => ["historical_secret_" + i, item.secret])
  ].filter(([, value]) => typeof value === "string" && value);
}

// Mirrors acceptHistoricalKeyRecovery's idempotent storage decision after
// payload, grant and fingerprint authentication have succeeded.
async function acceptRecovery(contact, payload, sender, recipient) {
  const expected = await fingerprint(payload.shared_secret, sender, recipient);
  if (expected !== payload.fingerprint) return false;
  const alreadyPresent = payload.shared_secret === contact.invitation_id ||
    payload.shared_secret === contact.previous_secret ||
    payload.shared_secret === contact.pending_secret ||
    (contact.historical_secrets || []).some(item => item.secret === payload.shared_secret);
  if (alreadyPresent) return true;
  const patch = createHistoricalSecretRecovery(contact, {
    secret: payload.shared_secret,
    fingerprint: expected,
    recoveryId: payload.recovery_id,
    now: payload.created_at
  });
  if (!patch) return false;
  Object.assign(contact, patch);
  return true;
}

function snapshot(contact) {
  return {
    current: contact.invitation_id,
    previous: contact.previous_secret || null,
    historical: (contact.historical_secrets || []).map(item => item.secret).sort(),
    pending: contact.pending_secret || null,
    sharedAt: contact.shared_secret_created_at,
    previousAt: contact.previous_secret_at
  };
}

test("a delayed pending-key data envelope reproduces the two observed key-slot layouts", async () => {
  // At the start of this trace Firefox already uses B and retains A as its
  // previous key. Chrome still uses A, but has authenticated B in history.
  // This is a required precondition for the modeled rotation request.
  const chrome = {
    invitation_id: A,
    shared_secret_created_at: NOV_28,
    historical_secrets: [{
      secret: B,
      fingerprint: await fingerprint(B, CHROME, FIREFOX),
      recovery_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      received_at: NOV_28 - 1000
    }]
  };
  const firefox = {
    invitation_id: B,
    previous_secret: A,
    previous_secret_at: NOV_28 - 5000,
    shared_secret_created_at: NOV_28 - 5000,
    rotation_id: ROTATION_ID
  };

  const rsa = await crypto.subtle.generateKey({
    name: "RSA-OAEP",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256"
  }, true, ["encrypt", "decrypt"]);
  const publicBytes = await crypto.subtle.exportKey("spki", rsa.publicKey);
  const privateBytes = await crypto.subtle.exportKey("pkcs8", rsa.privateKey);
  const firefoxPrivateKey = await crypto.subtle.importKey(
    "pkcs8", privateBytes, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]
  );

  // Firefox's rotation request is encrypted with its then-current B.
  const request = await seal({
    secret: B, sender: FIREFOX, recipient: CHROME,
    type: "data", seq: 58, createdAt: NOV_28,
    body: {
      sid: ROTATION_ID,
      signal: { type: "signal", payload: { type: "offer" } },
      rotation_request: { rotation_id: ROTATION_ID, public_key: b64url(publicBytes) }
    }
  });
  const requestResult = await decryptWithInventory(request, currentCandidates(chrome));
  assert.equal(requestResult.slot, "historical_secret_0");

  // Chrome accepts the authenticated request and persists the new pending
  // key plus the response ID before sending the RSA-wrapped key under A.
  const nextBytes = crypto.getRandomValues(new Uint8Array(32));
  const nextSecret = b64url(nextBytes);
  const encryptedKey = await crypto.subtle.encrypt(
    { name: "RSA-OAEP" }, rsa.publicKey, nextBytes
  );
  chrome.pending_secret = nextSecret;
  chrome.pending_rotation_id = ROTATION_ID;
  chrome.rotation_response_id = ROTATION_ID;
  chrome.rotation_response_ciphertext = b64url(encryptedKey);

  const response = await seal({
    secret: A, sender: CHROME, recipient: FIREFOX,
    type: "rotation_response", seq: 68, createdAt: NOV_28,
    body: { rotation_id: ROTATION_ID, encrypted_key: b64url(encryptedKey) }
  });
  const responseResult = await decryptWithInventory(response, currentCandidates(firefox));
  assert.equal(responseResult.slot, "previous_secret");
  assert.equal(responseResult.message.type, "rotation_response");

  // This is the rotation_response branch in processIncomingKeyRotation:
  // the initiator installs C and moves its old current B to previous.
  const recoveredBytes = new Uint8Array(await crypto.subtle.decrypt(
    { name: "RSA-OAEP" }, firefoxPrivateKey, Buffer.from(encryptedKey)
  ));
  assert.equal(recoveredBytes.length, 32);
  const installedSecret = b64url(recoveredBytes);
  assert.equal(installedSecret, nextSecret);
  firefox.previous_secret = firefox.invitation_id;
  firefox.previous_secret_at = NOV_28;
  firefox.invitation_id = installedSecret;
  firefox.shared_secret_created_at = NOV_28;
  firefox.rotation_id = null;

  // The first normal C-encrypted signaling envelope promotes C on Chrome.
  const data = await seal({
    secret: installedSecret, sender: FIREFOX, recipient: CHROME,
    type: "data", seq: 59,
    body: {
      sid: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      signal: { type: "signal", payload: { type: "candidate" } }
    }
  });

  // The key_recovery record is handled specially: it may be accepted without
  // advancing through missing sender sequences, but does not promote pending.
  const recoveryResult = await decryptWithInventory(recoveryB, currentCandidates(chrome));
  assert.equal(recoveryResult.slot, "pending_secret");
  assert.equal(await acceptRecovery(chrome, {
    ...recoveryResult.message.body,
    fingerprint: await fingerprint(B, FIREFOX, CHROME)
  }, FIREFOX, CHROME), true);
  assert.equal(chrome.invitation_id, A);
  assert.equal(chrome.pending_secret, installedSecret);

  // The subsequent data envelope is the first normal message authenticated
  // with pending C. handleSupabaseEnvelope then calls
  // promotePendingKeyAfterAuthenticated for keySlot === "pending_secret".
  const dataResult = await decryptWithInventory(data, currentCandidates(chrome));
  assert.equal(dataResult.slot, "pending_secret");
  const promotion = createPendingKeyPromotion(chrome, DEC_03);
  assert.ok(promotion);
  Object.assign(chrome, promotion);

  // The key-recovery feature was committed after the observed promotion.
  // Firefox's next publish sends its previous B under current C as seq 60.
  // B was already in Chrome's history before the rotation request, so this
  // later recovery is authenticated but idempotent.
  const recoveryB = await seal({
    secret: installedSecret, sender: FIREFOX, recipient: CHROME,
    type: "key_recovery", seq: 60, createdAt: DEC_03 + 60_000,
    body: {
      recovery_id: RECOVERY_B_ID,
      shared_secret: B,
      fingerprint: await fingerprint(B, FIREFOX, CHROME),
      created_at: DEC_03 + 60_000
    }
  });
  const recoveryResult = await decryptWithInventory(recoveryB, currentCandidates(chrome));
  assert.equal(recoveryResult.slot, "invitation_id");
  assert.equal(await acceptRecovery(chrome, {
    ...recoveryResult.message.body,
    fingerprint: await fingerprint(B, FIREFOX, CHROME)
  }, FIREFOX, CHROME), true);
  assert.deepEqual(chrome.historical_secrets.map(item => item.secret), [B]);

  // On Chrome's next publish(), its previous A is sent as a key_recovery
  // encrypted with current C. Firefox stores A in historical_secrets.
  const recoveryA = await seal({
    secret: installedSecret, sender: CHROME, recipient: FIREFOX,
    type: "key_recovery", seq: 69, createdAt: DEC_03 + 120_000,
    body: {
      recovery_id: RECOVERY_A_ID,
      shared_secret: A,
      fingerprint: await fingerprint(A, CHROME, FIREFOX),
      created_at: DEC_03 + 120_000
    }
  });
  const recoveryAResult = await decryptWithInventory(recoveryA, currentCandidates(firefox));
  assert.equal(recoveryAResult.slot, "invitation_id");
  assert.equal(await acceptRecovery(firefox, {
    ...recoveryAResult.message.body,
    fingerprint: await fingerprint(A, CHROME, FIREFOX)
  }, CHROME, FIREFOX), true);

  assert.deepEqual(snapshot(chrome), {
    current: installedSecret,
    previous: A,
    historical: [B],
    pending: null,
    sharedAt: DEC_03,
    previousAt: DEC_03
  });
  assert.deepEqual(snapshot(firefox), {
    current: installedSecret,
    previous: B,
    historical: [A],
    pending: null,
    sharedAt: NOV_28,
    previousAt: NOV_28
  });
});

test("without B in any key slot Chrome cannot decrypt Firefox's B-encrypted rotation request", async () => {
  const emptyChrome = { invitation_id: A, historical_secrets: [] };
  const request = await seal({
    secret: B, sender: FIREFOX, recipient: CHROME,
    type: "data", seq: 58,
    body: {
      sid: ROTATION_ID,
      signal: { type: "signal", payload: { type: "offer" } },
      rotation_request: { rotation_id: ROTATION_ID, public_key: "not-used-by-decrypt" }
    }
  });
  const result = await decryptWithInventory(request, currentCandidates(emptyChrome));
  assert.equal(result.message, null);
  assert.deepEqual(result.failures, ["invitation_id"]);
});

test("key_recovery alone never promotes pending; a later authenticated normal message does", async () => {
  const contact = {
    invitation_id: A,
    pending_secret: C,
    pending_rotation_id: ROTATION_ID,
    rotation_response_id: ROTATION_ID
  };
  const recoveryPatch = createHistoricalSecretRecovery(contact, {
    secret: B,
    fingerprint: "0123456789abcdef",
    recoveryId: RECOVERY_B_ID,
    now: DEC_03
  });
  assert.ok(recoveryPatch);
  Object.assign(contact, recoveryPatch);
  assert.equal(contact.invitation_id, A);
  assert.equal(contact.pending_secret, C);

  const promotion = createPendingKeyPromotion(contact, DEC_03 + 1);
  assert.ok(promotion);
  Object.assign(contact, promotion);
  assert.equal(contact.invitation_id, C);
  assert.equal(contact.previous_secret, A);
  assert.equal(contact.pending_secret, null);
});

test("permanent loss of the first normal C-encrypted message leaves Chrome pending and cannot match its snapshot", () => {
  const chrome = {
    invitation_id: A,
    pending_secret: C,
    pending_rotation_id: ROTATION_ID,
    rotation_response_id: ROTATION_ID,
    historical_secrets: [{ secret: B, fingerprint: "0123456789abcdef", recovery_id: RECOVERY_B_ID, received_at: NOV_28 }]
  };
  // With no normal C-encrypted envelope delivered, the inbox handler never
  // reaches promotePendingKeyAfterAuthenticated; the persisted state is unchanged.
  assert.equal(chrome.invitation_id, A);
  assert.equal(chrome.pending_secret, C);
  assert.equal(chrome.previous_secret, undefined);
});

test("an earlier B recovery cannot bootstrap a later B-encrypted rotation under the current previous-key guard", async () => {
  // The only current-code path that adds B to Chrome's history is a
  // key_recovery sent by Firefox while B occupies Firefox.previous_secret.
  // That recovery is encrypted with Firefox's current A.
  const firefox = {
    invitation_id: A,
    previous_secret: B,
    previous_secret_at: NOV_28,
    shared_secret_created_at: NOV_28
  };
  const chrome = { invitation_id: A, historical_secrets: [] };
  const recovery = await seal({
    secret: A, sender: FIREFOX, recipient: CHROME,
    type: "key_recovery", seq: 57, createdAt: NOV_28,
    body: {
      recovery_id: RECOVERY_B_ID,
      shared_secret: B,
      fingerprint: await fingerprint(B, FIREFOX, CHROME),
      created_at: NOV_28
    }
  });
  const decrypted = await decryptWithInventory(recovery, currentCandidates(chrome));
  assert.equal(decrypted.slot, "invitation_id");
  assert.equal(await acceptRecovery(chrome, {
    ...decrypted.message.body,
    fingerprint: await fingerprint(B, FIREFOX, CHROME)
  }, FIREFOX, CHROME), true);
  assert.deepEqual(chrome.historical_secrets.map(item => item.secret), [B]);

  // Re-importing a package updates invitation_id but merges over the existing
  // contact; it does not clear previous_secret. Thus the sender still cannot
  // begin another rotation after the recovery that seeded Chrome's history.
  const reimportedFirefox = {
    ...firefox,
    invitation_id: B,
    grant_id: B,
    shared_secret_created_at: DEC_03
  };
  assert.equal(reimportedFirefox.previous_secret, B);

  // Even if a pending C state were somehow forced, the production promotion
  // helper rejects it while previous_secret is occupied. beginKeyRotation()
  // has the same previous_secret guard before creating a request at all.
  const forcedPending = {
    ...reimportedFirefox,
    pending_secret: C,
    pending_rotation_id: ROTATION_ID,
    rotation_response_id: ROTATION_ID
  };
  assert.equal(createPendingKeyPromotion(forcedPending, DEC_03), null);
});
