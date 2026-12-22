const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

function validSecret(value) {
  return typeof value === "string" && SECRET_RE.test(value);
}
function validateQueue(value, name) {
  if (!Array.isArray(value) || value.some(item => !validSecret(item))) {
    throw new TypeError("Invalid Pairwise " + name + " key queue.");
  }
  return value.slice();
}

/** Normalize the two independent proposal histories without comparing them. */
export function normalizePairwiseKeyState(contact) {
  if (!contact || typeof contact !== "object" || !validSecret(contact.shared_secret)) {
    throw new TypeError("A Pairwise bootstrap secret is required.");
  }
  const bootstrap = contact.shared_secret;
  const locallyProposed = contact.locally_proposed_keys === undefined
    ? [bootstrap] : validateQueue(contact.locally_proposed_keys, "locally-proposed");
  const peerProposed = contact.peer_proposed_keys === undefined
    ? [bootstrap] : validateQueue(contact.peer_proposed_keys, "peer-proposed");
  const outgoing = contact.current_outgoing_secret === undefined
    ? bootstrap : contact.current_outgoing_secret;
  if (!validSecret(outgoing)) throw new TypeError("Invalid Pairwise current outgoing secret.");
  const retained = contact.retained_rsa_private_keys === undefined
    ? (contact.own_rsa_private_key && contact.own_rsa_public_key
      ? [{ public_key: contact.own_rsa_public_key, private_key: contact.own_rsa_private_key }]
      : [])
    : contact.retained_rsa_private_keys;
  if (!Array.isArray(retained) || retained.some(item =>
    !item || typeof item !== "object" || typeof item.public_key !== "string" ||
    !item.private_key || item.private_key.type !== "private" ||
    item.private_key.algorithm?.name !== "RSA-OAEP")) {
    throw new TypeError("Invalid retained Pairwise RSA private-key list.");
  }
  return Object.freeze({
    locally_proposed_keys: locallyProposed,
    peer_proposed_keys: peerProposed,
    current_outgoing_secret: outgoing,
    retained_rsa_private_keys: retained.slice(),
    peer_rsa_public_key: contact.peer_rsa_public_key || null,
    own_rsa_public_key: contact.own_rsa_public_key || null,
    own_rsa_private_key: contact.own_rsa_private_key || null
  });
}

/** Incoming messages may use a key from either independent queue. */
export function getPairwiseDecryptionCandidates(contact) {
  const state = normalizePairwiseKeyState(contact);
  const result = [];
  for (const [queue, name] of [
    [state.peer_proposed_keys, "peer-proposed"],
    [state.locally_proposed_keys, "locally-proposed"]
  ]) {
    for (let index = queue.length - 1; index >= 0; index--) {
      result.push(Object.freeze({ queue: name, index, secret: queue[index] }));
    }
  }
  return result;
}

/** Build a new immutable key state after a fully processed incoming message. */
export function applyPairwiseIncomingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || typeof transition !== "object" ||
      !["peer-proposed", "locally-proposed"].includes(transition.queue) ||
      !Number.isInteger(transition.index) || transition.index < 0) {
    throw new TypeError("Invalid Pairwise authenticated-key transition.");
  }
  let local = state.locally_proposed_keys.slice();
  let peer = state.peer_proposed_keys.slice();
  const selected = transition.queue === "peer-proposed" ? peer : local;
  if (transition.rotation) {
    if (transition.queue !== "peer-proposed" ||
        !validSecret(transition.newSecret) ||
        typeof transition.newPublicKey !== "string" ||
        !Number.isInteger(transition.rsaPrivateKeyIndex) ||
        transition.rsaPrivateKeyIndex < 0 ||
        transition.rsaPrivateKeyIndex >= state.retained_rsa_private_keys.length) {
      throw new TypeError("Invalid authenticated Pairwise rotation transition.");
    }
    peer.push(transition.newSecret);
    peer = peer.slice(peer.length - 1);
  } else {
    if (transition.index >= selected.length) throw new TypeError("Authenticated Pairwise key index is outside its queue.");
    const pruned = selected.slice(transition.index);
    if (transition.queue === "peer-proposed") peer = pruned;
    else local = pruned;
  }
  let retained = state.retained_rsa_private_keys;
  let peerPublic = state.peer_rsa_public_key;
  if (transition.rotation) {
    retained = retained.slice(transition.rsaPrivateKeyIndex);
    peerPublic = transition.newPublicKey;
  }
  return Object.freeze({
    ...contact,
    locally_proposed_keys: local,
    peer_proposed_keys: peer,
    current_outgoing_secret: state.current_outgoing_secret,
    retained_rsa_private_keys: retained,
    peer_rsa_public_key: peerPublic
  });
}

/** Apply a locally-created rotation only after its exact Outbox ciphertext is accepted. */
export function applyPairwiseOutgoingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || !validSecret(transition.newSecret) ||
      typeof transition.newPublicKey !== "string" ||
      !transition.newPrivateKey || transition.newPrivateKey.type !== "private" ||
      transition.newPrivateKey.algorithm?.name !== "RSA-OAEP") {
    throw new TypeError("Invalid prepared Pairwise outgoing rotation.");
  }
  const local = state.locally_proposed_keys.concat(transition.newSecret);
  const retained = state.retained_rsa_private_keys.slice();
  if (state.own_rsa_private_key && state.own_rsa_public_key) {
    retained.push({ public_key: state.own_rsa_public_key, private_key: state.own_rsa_private_key });
  }
  retained.push({ public_key: transition.newPublicKey, private_key: transition.newPrivateKey });
  return Object.freeze({
    ...contact,
    locally_proposed_keys: local,
    peer_proposed_keys: state.peer_proposed_keys,
    current_outgoing_secret: transition.newSecret,
    own_rsa_public_key: transition.newPublicKey,
    own_rsa_private_key: transition.newPrivateKey,
    retained_rsa_private_keys: retained
  });
}
