import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  createPairwiseRsaKeyPair,
  createPairwiseRotationMaterial,
  encryptPairwiseInvitationPayload,
  decryptPairwiseInvitationPayload
} from "../js/pairwise-rotation-keys-v2.mjs";
import { encryptPairwiseRotationEnvelopeV2 } from "../js/pairwise-rotation-envelope-v2.mjs";
import { decryptPairwiseInboxRowV2 } from "../js/pairwise-inbox-client-v2.mjs";
import {
  applyPairwiseIncomingKeyTransition,
  applyPairwiseOutgoingKeyTransition
} from "../js/pairwise-key-state-v2.mjs";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (!globalThis.btoa) globalThis.btoa = value => Buffer.from(value, "binary").toString("base64");
if (!globalThis.atob) globalThis.atob = value => Buffer.from(value, "base64").toString("binary");

function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

const CONTACT = "0123456789abcdef";

function makeContact({ role, outgoing, inbound, ownKeys, peerPublicKey }) {
  const latest = ownKeys.at(-1);
  return {
    contact_surrogate: CONTACT,
    local_is_canonical_a: role,
    current_outgoing_secret: outgoing,
    current_outgoing_secret: outgoing,
    peer_proposed_keys: [inbound],
    own_rsa_private_keys: ownKeys,
    own_rsa_public_key: latest.public_key,
    own_rsa_private_key: latest.private_key,
    peer_rsa_public_key: peerPublicKey
  };
}

async function prepareRotation(sender, senderSeq, innerSeq, text) {
  const previousSecret = sender.current_outgoing_secret || sender.current_outgoing_secret;
  const material = await createPairwiseRotationMaterial(sender.peer_rsa_public_key);
  const envelope = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: material.symmetricKey,
    previousSymmetricKey: previousSecret,
    rotationHeader: {
      wrapped_symmetric_key: material.wrappedSymmetricKey,
      new_public_key: material.newPublicKey
    },
    localIsCanonicalA: sender.local_is_canonical_a,
    senderSeq: String(senderSeq),
    message: {
      type: "text",
      seq: String(innerSeq),
      body: { message_id: "two-party-" + sender.local_is_canonical_a + "-" + innerSeq, text }
    }
  });
  return {
    sender: applyPairwiseOutgoingKeyTransition(sender, {
      newSecret: material.symmetricKey,
      newPublicKey: material.newPublicKey,
      newPrivateKey: material.newPrivateKey
    }),
    envelope
  };
}

async function deliver(receiver, envelope, senderSeq) {
  const message = await decryptPairwiseInboxRowV2(receiver, {
    sender_surrogate: CONTACT,
    inbox_seq: String(senderSeq),
    sender_seq: String(senderSeq),
    message_id: "two-party-inbox-" + senderSeq,
    payload: envelope
  });
  const transition = message.__pairwise_key_transition;
  assert.ok(transition, "authenticated rotation must return its key transition");
  return {
    receiver: applyPairwiseIncomingKeyTransition(receiver, transition),
    message,
    rsaPrivateKeyIndex: transition.rsaPrivateKeyIndex
  };
}

async function prepareOrdinary(sender, senderSeq, innerSeq, text) {
  return encryptPairwiseRotationEnvelopeV2({
    symmetricKey: sender.current_outgoing_secret || sender.current_outgoing_secret,
    localIsCanonicalA: sender.local_is_canonical_a,
    senderSeq: String(senderSeq),
    message: {
      type: "text",
      seq: String(innerSeq),
      body: { message_id: "ordinary-" + sender.local_is_canonical_a + "-" + innerSeq, text }
    }
  });
}

test("two-party Pairwise v2 rotation survives simultaneous rotations and safely retires superseded RSA keys", async () => {
  const invitationSecret = randomSecret();
  const creatorIdentity = await createPairwiseRsaKeyPair();
  const encryptedInvitationPayload = await encryptPairwiseInvitationPayload(invitationSecret, {
    creator_public_key: creatorIdentity.publicKey
  });
  const openedInvitationPayload = await decryptPairwiseInvitationPayload(
    invitationSecret, encryptedInvitationPayload
  );
  assert.equal(openedInvitationPayload.creator_public_key, creatorIdentity.publicKey);

  // Redeemer's first real outgoing message bootstraps its fresh symmetric key
  // and publishes its first RSA public key to the invitation creator.
  const redeemerBootstrap = await createPairwiseRotationMaterial(creatorIdentity.publicKey);
  const redeemerFirstEnvelope = await encryptPairwiseRotationEnvelopeV2({
    symmetricKey: redeemerBootstrap.symmetricKey,
    previousSymmetricKey: invitationSecret,
    rotationHeader: {
      wrapped_symmetric_key: redeemerBootstrap.wrappedSymmetricKey,
      new_public_key: redeemerBootstrap.newPublicKey
    },
    localIsCanonicalA: false,
    senderSeq: "0",
    message: {
      type: "text", seq: "1",
      body: { message_id: "redeemer-bootstrap", text: "redeemer bootstrap message" }
    }
  });

  let creator = makeContact({
    role: true,
    outgoing: invitationSecret,
    inbound: invitationSecret,
    ownKeys: [{ public_key: creatorIdentity.publicKey, private_key: creatorIdentity.privateKey }],
    peerPublicKey: null
  });
  const bootstrapMessage = await decryptPairwiseInboxRowV2(creator, {
    sender_surrogate: CONTACT, inbox_seq: "0", sender_seq: "0",
    message_id: "redeemer-bootstrap-row", payload: redeemerFirstEnvelope
  });
  assert.deepEqual(bootstrapMessage.body, {
    message_id: "redeemer-bootstrap", text: "redeemer bootstrap message"
  });
  creator = applyPairwiseIncomingKeyTransition(creator, bootstrapMessage.__pairwise_key_transition);
  assert.equal(creator.peer_rsa_public_key, redeemerBootstrap.newPublicKey);
  assert.deepEqual(creator.peer_proposed_keys, [redeemerBootstrap.symmetricKey]);

  let redeemer = makeContact({
    role: false,
    outgoing: redeemerBootstrap.symmetricKey,
    inbound: invitationSecret,
    ownKeys: [{ public_key: redeemerBootstrap.newPublicKey, private_key: redeemerBootstrap.newPrivateKey }],
    peerPublicKey: creatorIdentity.publicKey
  });

  // Both parties rotate before either has received the other's new public key.
  const [creatorFirst, redeemerFirst] = await Promise.all([
    prepareRotation(creator, 0, 1, "creator simultaneous rotation"),
    prepareRotation(redeemer, 0, 2, "redeemer simultaneous rotation")
  ]);
  creator = creatorFirst.sender;
  redeemer = redeemerFirst.sender;

  const [creatorReceived, redeemerReceived] = await Promise.all([
    deliver(creator, redeemerFirst.envelope, 0),
    deliver(redeemer, creatorFirst.envelope, 0)
  ]);
  creator = creatorReceived.receiver;
  redeemer = redeemerReceived.receiver;
  assert.equal(creatorReceived.rsaPrivateKeyIndex, 0);
  assert.equal(redeemerReceived.rsaPrivateKeyIndex, 0);
  assert.equal(creator.own_rsa_private_keys.length, 2,
    "keep old RSA key because the peer had not yet learned the new public key");
  assert.equal(redeemer.own_rsa_private_keys.length, 2,
    "simultaneous rotation must not prematurely discard the old RSA key");

  // The next rotations target the newly learned public keys. Successful
  // unwrap at index 1 proves peer advancement, so index 0 can now retire.
  const [creatorSecond, redeemerSecond] = await Promise.all([
    prepareRotation(creator, 1, 2, "creator confirms peer RSA advancement"),
    prepareRotation(redeemer, 1, 3, "redeemer confirms peer RSA advancement")
  ]);
  creator = creatorSecond.sender;
  redeemer = redeemerSecond.sender;

  const [creatorSecondReceived, redeemerSecondReceived] = await Promise.all([
    deliver(creator, redeemerSecond.envelope, 1),
    deliver(redeemer, creatorSecond.envelope, 1)
  ]);
  creator = creatorSecondReceived.receiver;
  redeemer = redeemerSecondReceived.receiver;
  assert.equal(creatorSecondReceived.rsaPrivateKeyIndex, 1);
  assert.equal(redeemerSecondReceived.rsaPrivateKeyIndex, 1);
  assert.deepEqual(creator.own_rsa_private_keys.map(item => item.public_key), [
    creatorFirst.sender.own_rsa_public_key,
    creatorSecond.sender.own_rsa_public_key
  ]);
  assert.deepEqual(redeemer.own_rsa_private_keys.map(item => item.public_key), [
    redeemerFirst.sender.own_rsa_public_key,
    redeemerSecond.sender.own_rsa_public_key
  ]);

  // Current directional keys decrypt ordinary messages in both directions.
  const [creatorOrdinary, redeemerOrdinary] = await Promise.all([
    prepareOrdinary(creator, 2, 3, "creator ordinary after rotation"),
    prepareOrdinary(redeemer, 2, 4, "redeemer ordinary after rotation")
  ]);
  const [creatorOrdinaryMessage, redeemerOrdinaryMessage] = await Promise.all([
    decryptPairwiseInboxRowV2(redeemer, {
      sender_surrogate: CONTACT, inbox_seq: "2", sender_seq: "2",
      message_id: "creator-ordinary-row", payload: creatorOrdinary
    }),
    decryptPairwiseInboxRowV2(creator, {
      sender_surrogate: CONTACT, inbox_seq: "2", sender_seq: "2",
      message_id: "redeemer-ordinary-row", payload: redeemerOrdinary
    })
  ]);
  assert.equal(creatorOrdinaryMessage.body.text, "creator ordinary after rotation");
  assert.equal(redeemerOrdinaryMessage.body.text, "redeemer ordinary after rotation");
  assert.equal(creatorOrdinaryMessage.__pairwise_key_transition.rotation, false);
  assert.equal(creatorOrdinaryMessage.__pairwise_key_transition.authenticatedSecret, creator.current_outgoing_secret);
  assert.equal(redeemerOrdinaryMessage.__pairwise_key_transition.rotation, false);
  assert.equal(redeemerOrdinaryMessage.__pairwise_key_transition.authenticatedSecret, redeemer.current_outgoing_secret);
});
