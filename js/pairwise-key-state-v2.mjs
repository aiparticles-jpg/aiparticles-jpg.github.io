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
 * One current outgoing key plus two independent inbound key histories.
 * No timestamp, counter, or cross-queue comparison is used for key selection.
 */
export function normalizePairwiseKeyState(contact) {
  if (!contact || typeof contact !== "object" || !validSecret(contact.shared_secret)) {
    throw new TypeError("A Pairwise bootstrap/current outgoing secret is required.");
  }
  const bootstrap = contact.shared_secret;
  const locallyProposed = queue(contact.locally_proposed_keys, "locally-proposed", [bootstrap]);
  const peerProposed = queue(contact.peer_proposed_keys, "peer-proposed", [bootstrap]);
  const outgoing = contact.current_outgoing_secret === undefined
    ? bootstrap : contact.current_outgoing_secret;
  if (!validSecret(outgoing)) throw new TypeError("Invalid Pairwise current outgoing secret.");
  return Object.freeze({
    locally_proposed_keys: locallyProposed,
    peer_proposed_keys: peerProposed,
    current_outgoing_secret: outgoing,
    own_rsa_private_keys: rsaKeyList(contact),
    peer_rsa_public_key: contact.peer_rsa_public_key || null
  });
}

/**
 * Return every distinct candidate. A bootstrap secret present in both queues
 * is represented once with both locations; callers must test every candidate
 * and must not invent a cross-queue priority.
 */
export function getPairwiseDecryptionCandidates(contact) {
  const state = normalizePairwiseKeyState(contact);
  const bySecret = new Map();
  for (const [name, keys] of [
    ["locally-proposed", state.locally_proposed_keys],
    ["peer-proposed", state.peer_proposed_keys]
  ]) {
    keys.forEach((secret, index) => {
      const existing = bySecret.get(secret);
      if (existing) existing.locations.push({ queue: name, index });
      else bySecret.set(secret, { secret, locations: [{ queue: name, index }] });
    });
  }
  return [...bySecret.values()].map(item => Object.freeze({
    secret: item.secret,
    locations: Object.freeze(item.locations.map(location => Object.freeze(location)))
  }));
}

/**
 * Commit only after the whole incoming envelope and its application effects
 * have succeeded. A rotation body is authenticated with the newly appended
 * peer-proposed key; it prunes older entries in that queue only.
 */
export function applyPairwiseIncomingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || typeof transition !== "object" ||
      !validSecret(transition.authenticatedSecret)) {
    throw new TypeError("Invalid authenticated Pairwise key transition.");
  }
  let local = state.locally_proposed_keys.slice();
  let peer = state.peer_proposed_keys.slice();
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
    if (local.includes(transition.newSecret) || peer.includes(transition.newSecret)) throw new Error("pairwise_rotation_key_reuse");
    peer.push(transition.newSecret);
    // Successful body decryption used the just-appended key. Retire only
    // older peer-proposed keys; locally-proposed history is untouched.
    peer = peer.slice(-1);
    ownRsa = ownRsa.slice(transition.rsaPrivateKeyIndex);
    peerPublic = transition.newPublicKey;
  } else {
    const localIndexes = local.map((key, index) => key === transition.authenticatedSecret ? index : -1).filter(index => index >= 0);
    const peerIndexes = peer.map((key, index) => key === transition.authenticatedSecret ? index : -1).filter(index => index >= 0);
    if (!localIndexes.length && !peerIndexes.length) throw new Error("pairwise_authenticated_key_not_in_queue");
    // The bootstrap key starts in both queues. Until the histories diverge,
    // its use cannot identify which independent queue should be pruned.
    if (localIndexes.length && peerIndexes.length) {
      const currentRsa = state.own_rsa_private_keys.length
        ? state.own_rsa_private_keys[state.own_rsa_private_keys.length - 1] : null;
      return Object.freeze({
        ...contact,
        shared_secret: transition.authenticatedSecret,
        current_outgoing_secret: transition.authenticatedSecret,
        locally_proposed_keys: local,
        peer_proposed_keys: peer,
        own_rsa_private_keys: state.own_rsa_private_keys,
        own_rsa_public_key: currentRsa?.public_key ?? contact.own_rsa_public_key,
        own_rsa_private_key: currentRsa?.private_key ?? contact.own_rsa_private_key,
        peer_rsa_public_key: state.peer_rsa_public_key
      });
    }
    if (localIndexes.length) local = local.slice(localIndexes[0]);
    else peer = peer.slice(peerIndexes[0]);
  }

  return Object.freeze({
    ...contact,
    shared_secret: transition.authenticatedSecret,
    current_outgoing_secret: transition.authenticatedSecret,
    locally_proposed_keys: local,
    peer_proposed_keys: peer,
    own_rsa_private_keys: ownRsa,
    own_rsa_public_key: ownRsa.length ? ownRsa[ownRsa.length - 1].public_key : contact.own_rsa_public_key,
    own_rsa_private_key: ownRsa.length ? ownRsa[ownRsa.length - 1].private_key : contact.own_rsa_private_key,
    peer_rsa_public_key: peerPublic
  });
}

/** Commit a local rotation only after the exact prepared Outbox item is accepted. */
export function applyPairwiseOutgoingKeyTransition(contact, transition) {
  const state = normalizePairwiseKeyState(contact);
  if (!transition || !validSecret(transition.newSecret) ||
      typeof transition.newPublicKey !== "string" ||
      !transition.newPrivateKey || transition.newPrivateKey.type !== "private" ||
      transition.newPrivateKey.algorithm?.name !== "RSA-OAEP" ||
      !transition.newPrivateKey.usages?.includes("decrypt")) {
    throw new TypeError("Invalid prepared Pairwise outgoing rotation.");
  }
  if (state.locally_proposed_keys.includes(transition.newSecret) ||
      state.peer_proposed_keys.includes(transition.newSecret)) {
    throw new Error("pairwise_rotation_key_reuse");
  }
  const ownRsa = state.own_rsa_private_keys.concat([{
    public_key: transition.newPublicKey,
    private_key: transition.newPrivateKey
  }]);
  return Object.freeze({
    ...contact,
    shared_secret: transition.newSecret,
    current_outgoing_secret: transition.newSecret,
    locally_proposed_keys: state.locally_proposed_keys.concat(transition.newSecret),
    peer_proposed_keys: state.peer_proposed_keys,
    own_rsa_private_keys: ownRsa,
    own_rsa_public_key: transition.newPublicKey,
    own_rsa_private_key: transition.newPrivateKey,
    ...(transition.serverCreatedAt ? { last_outgoing_rotation_created_at: transition.serverCreatedAt } : {})
  });
}
