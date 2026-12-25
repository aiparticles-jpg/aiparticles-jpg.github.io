const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

function validSecret(value) {
  return typeof value === "string" && SECRET_RE.test(value);
}
function queue(value, name, fallback) {
  const result = value === undefined ? fallback.slice() : value;
  if (!Array.isArray(result) || result.some(item => !validSecret(item)) ||
      new Set(result).size !== result.length) {
    throw new TypeError("Invalid Pairwise " + name + " key queue.");
  }
  return result.slice();
}
function rsaKeyList(contact) {
  const list = contact.own_rsa_private_keys === undefined
    ? (contact.own_rsa_private_key && contact.own_rsa_public_key
      ? [{ public_key: contact.own_rsa_public_key, private_key: contact.own_rsa_private_key }]
      : [])
    : contact.own_rsa_private_keys;
  if (!Array.isArray(list) || list.some(item =>
    !item || typeof item.public_key !== "string" ||
    !item.private_key || item.private_key.type !== "private" ||
    item.private_key.algorithm?.name !== "RSA-OAEP" ||
    !item.private_key.usages?.includes("decrypt"))) {
    throw new TypeError("Invalid retained Pairwise RSA private-key list.");
  }
  return list.slice();
}

/**
 * One locally-owned outgoing key and one peer-owned inbound key history.
 * The outgoing key is never selected from peer-proposed keys.
 */
export function normalizePairwiseKeyState(contact) {
  if (!contact || typeof contact !== "object" || !validSecret(contact.current_outgoing_secret)) {
    throw new TypeError("A Pairwise active outgoing secret is required.");
  }
  const peerProposed = queue(contact.peer_proposed_keys, "peer-proposed", [contact.current_outgoing_secret]);
  const outgoing = contact.current_outgoing_secret === undefined
    ? contact.current_outgoing_secret : contact.current_outgoing_secret;
  if (!validSecret(outgoing)) throw new TypeError("Invalid Pairwise active outgoing secret.");
  return Object.freeze({
    peer_proposed_keys: peerProposed,
    active_outgoing_secret: outgoing,
    own_rsa_private_keys: rsaKeyList(contact),
    peer_rsa_public_key: contact.peer_rsa_public_key || null
  });
}

/** Only keys proposed by the peer can authenticate incoming messages. */
export function getPairwiseDecryptionCandidates(contact) {
  const state = normalizePairwiseKeyState(contact);
  return state.peer_proposed_keys.map((secret, index) => Object.freeze({
    secret,
    locations: Object.freeze([Object.freeze({ queue: "peer-proposed", index })])
  }));
}

/**
 * Incoming authentication advances only the peer-proposed history.
 * It never changes the local active outgoing key.
 */
export function applyPairwiseIncomingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || typeof transition !== "object" ||
      !validSecret(transition.authenticatedSecret)) {
    throw new TypeError("Invalid authenticated Pairwise key transition.");
  }
  const index = state.peer_proposed_keys.indexOf(transition.authenticatedSecret);
  if (index < 0) throw new Error("pairwise_authenticated_peer_key_not_in_queue");

  let peer = state.peer_proposed_keys.slice(index);
  let ownRsa = state.own_rsa_private_keys.slice();
  let peerPublic = state.peer_rsa_public_key;

  if (transition.rotation === true) {
    if (!validSecret(transition.newSecret) ||
        typeof transition.newPublicKey !== "string" ||
        !Number.isInteger(transition.rsaPrivateKeyIndex) ||
        transition.rsaPrivateKeyIndex < 0 ||
        transition.rsaPrivateKeyIndex >= ownRsa.length) {
      throw new TypeError("Invalid authenticated Pairwise rotation transition.");
    }
    if (peer.includes(transition.newSecret) ||
        state.active_outgoing_secret === transition.newSecret) {
      throw new Error("pairwise_rotation_key_reuse");
    }
    // A rotation message is the sender's first message under its new key.
    // Ordered Inbox processing means all earlier sender messages are already
    // handled, so only the new peer key remains usable for subsequent rows.
    peer = [transition.newSecret];
    ownRsa = ownRsa.slice(transition.rsaPrivateKeyIndex);
    peerPublic = transition.newPublicKey;
  }

  return Object.freeze({
    ...contact,
    current_outgoing_secret: state.active_outgoing_secret,
    current_outgoing_secret: state.active_outgoing_secret,
    peer_proposed_keys: peer,
    own_rsa_private_keys: ownRsa,
    own_rsa_public_key: ownRsa.length ? ownRsa[ownRsa.length - 1].public_key : contact.own_rsa_public_key,
    own_rsa_private_key: ownRsa.length ? ownRsa[ownRsa.length - 1].private_key : contact.own_rsa_private_key,
    peer_rsa_public_key: peerPublic
  });
}

/** Install a locally generated key as active immediately, before Outbox delivery. */
export function applyPairwiseOutgoingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || !validSecret(transition.newSecret) ||
      typeof transition.newPublicKey !== "string" ||
      !transition.newPrivateKey || transition.newPrivateKey.type !== "private" ||
      transition.newPrivateKey.algorithm?.name !== "RSA-OAEP" ||
      !transition.newPrivateKey.usages?.includes("decrypt")) {
    throw new TypeError("Invalid prepared Pairwise outgoing rotation.");
  }
  if (state.peer_proposed_keys.includes(transition.newSecret) ||
      state.active_outgoing_secret === transition.newSecret) {
    throw new Error("pairwise_rotation_key_reuse");
  }
  const ownRsa = state.own_rsa_private_keys.concat([{
    public_key: transition.newPublicKey,
    private_key: transition.newPrivateKey
  }]);
  return Object.freeze({
    ...contact,
    current_outgoing_secret: transition.newSecret,
    current_outgoing_secret: transition.newSecret,
    peer_proposed_keys: state.peer_proposed_keys,
    own_rsa_private_keys: ownRsa,
    own_rsa_public_key: transition.newPublicKey,
    own_rsa_private_key: transition.newPrivateKey
  });
}
