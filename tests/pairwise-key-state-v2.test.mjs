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
  shared_secret: key("A"),
  own_rsa_public_key: "pub-a",
  own_rsa_private_key: rsa("a"),
  own_rsa_private_keys: [{ public_key: "pub-a", private_key: rsa("a") }]
});

test("bootstrap key is represented once but associated with both independent queues", () => {
  const contact = base();
  const state = normalizePairwiseKeyState(contact);
  assert.deepEqual(state.locally_proposed_keys, [key("A")]);
  assert.deepEqual(state.peer_proposed_keys, [key("A")]);
  const candidates = getPairwiseDecryptionCandidates(contact);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].secret, key("A"));
  assert.deepEqual(candidates[0].locations.map(x => x.queue).sort(), ["locally-proposed", "peer-proposed"]);
});

test("ordinary authenticated message prunes only its unique queue", () => {
  const contact = {
    ...base(),
    locally_proposed_keys: [key("A"), key("B"), key("C")],
    peer_proposed_keys: [key("A"), key("D")]
  };
  const updated = applyPairwiseIncomingKeyTransition(contact, { authenticatedSecret: key("C") });
  assert.deepEqual(updated.locally_proposed_keys, [key("C")]);
  assert.deepEqual(updated.peer_proposed_keys, [key("A"), key("D")]);
  assert.equal(updated.shared_secret, key("C"));
  assert.equal(updated.current_outgoing_secret, key("C"));
});

test("bootstrap authentication present in both queues does not cross-prune", () => {
  const contact = {
    ...base(),
    locally_proposed_keys: [key("A"), key("B")],
    peer_proposed_keys: [key("A"), key("D")]
  };
  const updated = applyPairwiseIncomingKeyTransition(contact, { authenticatedSecret: key("A") });
  assert.deepEqual(updated.locally_proposed_keys, contact.locally_proposed_keys);
  assert.deepEqual(updated.peer_proposed_keys, contact.peer_proposed_keys);
});

test("incoming rotation advances peer queue without changing local outgoing key/history", () => {
  const contact = {
    ...base(),
    locally_proposed_keys: [key("A"), key("B")],
    peer_proposed_keys: [key("A"), key("C"), key("D")],
    own_rsa_private_keys: [
      { public_key: "pub-old", private_key: rsa("old") },
      { public_key: "pub-current", private_key: rsa("current") }
    ],
    own_rsa_public_key: "pub-current",
    own_rsa_private_key: rsa("current")
  };
  const updated = applyPairwiseIncomingKeyTransition(contact, {
    authenticatedSecret: key("E"),
    rotation: true,
    newSecret: key("E"),
    newPublicKey: "peer-new-public",
    rsaPrivateKeyIndex: 1
  });
  assert.deepEqual(updated.locally_proposed_keys, [key("A"), key("B")]);
  assert.deepEqual(updated.peer_proposed_keys, [key("E")]);
  assert.equal(updated.shared_secret, key("E"));
  assert.equal(updated.current_outgoing_secret, key("E"));
  assert.equal(updated.peer_rsa_public_key, "peer-new-public");
  assert.equal(updated.own_rsa_private_keys.length, 1);
  assert.equal(updated.own_rsa_private_keys[0].public_key, "pub-current");
});

test("incoming rotation rejects a key already present in the local proposal queue", () => {
  const contact = {
    ...base(),
    locally_proposed_keys: [key("A"), key("B")],
    peer_proposed_keys: [key("A")]
  };
  assert.throws(() => applyPairwiseIncomingKeyTransition(contact, {
    authenticatedSecret: key("B"),
    rotation: true,
    newSecret: key("B"),
    newPublicKey: "peer-new-public",
    rsaPrivateKeyIndex: 0
  }), /pairwise_rotation_key_reuse/);
});

test("outgoing rotation updates only own outgoing/local-proposed history", () => {
  const contact = {
    ...base(),
    locally_proposed_keys: [key("A")],
    peer_proposed_keys: [key("A"), key("C")]
  };
  const updated = applyPairwiseOutgoingKeyTransition(contact, {
    newSecret: key("B"),
    newPublicKey: "pub-next",
    newPrivateKey: rsa("next"),
    serverCreatedAt: "2026-12-23T00:00:00.000Z"
  });
  assert.equal(updated.shared_secret, key("B"));
  assert.deepEqual(updated.locally_proposed_keys, [key("A"), key("B")]);
  assert.deepEqual(updated.peer_proposed_keys, [key("A"), key("C")]);
  assert.equal(updated.last_outgoing_rotation_created_at, "2026-12-23T00:00:00.000Z");
});

console.log("PASS: independent Pairwise key queue state transitions.");
