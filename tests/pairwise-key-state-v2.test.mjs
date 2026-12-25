import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePairwiseKeyState,
  getPairwiseDecryptionCandidates,
  applyPairwiseIncomingKeyTransition,
  applyPairwiseOutgoingKeyTransition
} from "../js/pairwise-key-state-v2.mjs";

const key = char => char.repeat(43);
const rsa = n => ({
  type: "private",
  algorithm: { name: "RSA-OAEP" },
  usages: ["decrypt"],
  marker: n
});
const base = () => ({
  contact_surrogate: "0123456789abcdef",
  current_outgoing_secret: key("A"),
  current_outgoing_secret: key("A"),
  own_rsa_public_key: "pub-a",
  own_rsa_private_key: rsa("a"),
  own_rsa_private_keys: [{ public_key: "pub-a", private_key: rsa("a") }],
  peer_proposed_keys: [key("A")]
});

test("only peer-proposed keys are incoming decryption candidates", () => {
  const contact = {
    ...base(),
    current_outgoing_secret: key("L"),
    current_outgoing_secret: key("L"),
    peer_proposed_keys: [key("A"), key("B")]
  };
  const state = normalizePairwiseKeyState(contact);
  assert.equal(state.active_outgoing_secret, key("L"));
  assert.deepEqual(state.peer_proposed_keys, [key("A"), key("B")]);
  assert.deepEqual(getPairwiseDecryptionCandidates(contact).map(x => x.secret), [key("A"), key("B")]);
});

test("ordinary incoming message prunes only older peer-proposed keys", () => {
  const contact = {
    ...base(),
    current_outgoing_secret: key("L"),
    current_outgoing_secret: key("L"),
    peer_proposed_keys: [key("A"), key("B"), key("C")]
  };
  const updated = applyPairwiseIncomingKeyTransition(contact, { authenticatedSecret: key("B") });
  assert.deepEqual(updated.peer_proposed_keys, [key("B"), key("C")]);
  assert.equal(updated.current_outgoing_secret, key("L"));
  assert.equal(updated.current_outgoing_secret, key("L"));
});

test("incoming rotation replaces peer queue but never changes local active key", () => {
  const contact = {
    ...base(),
    current_outgoing_secret: key("L"),
    current_outgoing_secret: key("L"),
    peer_proposed_keys: [key("A"), key("C"), key("D")],
    own_rsa_private_keys: [
      { public_key: "pub-old", private_key: rsa("old") },
      { public_key: "pub-current", private_key: rsa("current") }
    ],
    own_rsa_public_key: "pub-current",
    own_rsa_private_key: rsa("current")
  };
  const updated = applyPairwiseIncomingKeyTransition(contact, {
    authenticatedSecret: key("C"),
    rotation: true,
    newSecret: key("E"),
    newPublicKey: "peer-new-public",
    rsaPrivateKeyIndex: 1
  });
  assert.deepEqual(updated.peer_proposed_keys, [key("E")]);
  assert.equal(updated.current_outgoing_secret, key("L"));
  assert.equal(updated.current_outgoing_secret, key("L"));
  assert.equal(updated.peer_rsa_public_key, "peer-new-public");
  assert.equal(updated.own_rsa_private_keys.length, 1);
  assert.equal(updated.own_rsa_private_keys[0].public_key, "pub-current");
});

test("incoming transition rejects a key that is not peer-proposed", () => {
  assert.throws(() => applyPairwiseIncomingKeyTransition(base(), {
    authenticatedSecret: key("Z")
  }), /pairwise_authenticated_peer_key_not_in_queue/);
});

test("outgoing rotation immediately replaces the active key without a local queue", () => {
  const contact = {
    ...base(),
    peer_proposed_keys: [key("A"), key("C")]
  };
  const updated = applyPairwiseOutgoingKeyTransition(contact, {
    newSecret: key("B"),
    newPublicKey: "pub-next",
    newPrivateKey: rsa("next")
  });
  assert.equal(updated.current_outgoing_secret, key("B"));
  assert.equal(updated.current_outgoing_secret, key("B"));
  assert.deepEqual(updated.peer_proposed_keys, [key("A"), key("C")]);
  assert.equal(Object.hasOwn(updated, "locally_proposed_keys"), false);
  assert.equal(updated.own_rsa_private_keys.at(-1).public_key, "pub-next");
});

test("incoming rotation rejects reuse of the local active outgoing key", () => {
  assert.throws(() => applyPairwiseIncomingKeyTransition({
    ...base(), current_outgoing_secret: key("L"), current_outgoing_secret: key("L"),
    peer_proposed_keys: [key("A")]
  }, {
    authenticatedSecret: key("A"),
    rotation: true,
    newSecret: key("L"),
    newPublicKey: "peer-new-public",
    rsaPrivateKeyIndex: 0
  }), /pairwise_rotation_key_reuse/);
});

test("outgoing rotation rejects a key already proposed by the peer", () => {
  assert.throws(() => applyPairwiseOutgoingKeyTransition({
    ...base(), peer_proposed_keys: [key("A"), key("B")]
  }, {
    newSecret: key("B"),
    newPublicKey: "pub-next",
    newPrivateKey: rsa("next")
  }), /pairwise_rotation_key_reuse/);
});

console.log("PASS: independent directional Pairwise key state transitions.");
