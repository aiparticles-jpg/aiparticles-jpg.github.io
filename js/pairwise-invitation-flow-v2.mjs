import { createPairwiseRotationMaterial, decryptPairwiseInvitationPublicKey } from "./pairwise-rotation-keys-v2.mjs?v=2";
import {
  parsePairwiseInvitationPackage,
  inspectPairwiseInvitation,
  redeemPairwiseInvitation
} from "./pairwise-identity-client.mjs?v=15";

const SURROGATE_RE = /^[0-9a-f]{16}$/;

function fail(message) {
  throw new Error(message);
}

export function decodePairwiseInvitationInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) fail("empty_invitation");
  let encoded = raw;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") fail("invitation_requires_https");
    encoded = new URLSearchParams(url.hash.slice(1)).get("contact") || "";
  } catch {
    if (raw.startsWith("#")) encoded = new URLSearchParams(raw.slice(1)).get("contact") || "";
  }
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) fail("invalid_invitation_link");
  let parsed;
  try {
    const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(base64 + "=".repeat((4 - base64.length % 4) % 4)), c => c.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    fail("invalid_invitation_payload");
  }
  return parsePairwiseInvitationPackage(parsed);
}

export function encodePairwiseInvitationUrl(baseUrl, invitationPackage) {
  const parsed = parsePairwiseInvitationPackage(invitationPackage);
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") fail("invitation_requires_https");
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(parsed))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
  url.search = "";
  url.hash = "contact=" + encoded;
  return url.href;
}

export async function resolveRedeemedPairwiseContact(supabase, invitationInput, displayName, localContacts = []) {
  const invitation = typeof invitationInput === "string"
    ? decodePairwiseInvitationInput(invitationInput)
    : parsePairwiseInvitationPackage(invitationInput);
  if (!Array.isArray(localContacts)) fail("invalid_local_pairwise_contacts");

  // Preview is read-only. It lets us detect an already-established pair before
  // generating keys or consuming a fresh one-time invitation.
  const previewSurrogate = await inspectPairwiseInvitation(supabase, invitation);
  if (previewSurrogate !== null && !SURROGATE_RE.test(previewSurrogate)) {
    fail("invalid_pairwise_invitation_preview");
  }
  const localMatches = previewSurrogate
    ? localContacts.filter(contact => contact?.contact_surrogate === previewSurrogate)
    : [];
  if (localMatches.length > 1) fail("duplicate_local_pairwise_contact");
  const existing = localMatches[0] || null;
  if (previewSurrogate && !existing) {
    fail("pairwise_existing_contact_local_state_missing");
  }

  let creatorPublicKey = null;
  let rotation = null;
  if (!previewSurrogate) {
    // Finish local cryptographic preparation before consuming the one-time
    // server invitation, so a WebCrypto failure cannot strand a new pair.
    creatorPublicKey = await decryptPairwiseInvitationPublicKey(
      invitation.invitation_id, invitation.creator_public_key_ciphertext
    );
    rotation = await createPairwiseRotationMaterial(creatorPublicKey);
  }

  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  if (!SURROGATE_RE.test(redemption.contact_surrogate) ||
      typeof redemption.local_is_canonical_a !== "boolean" ||
      typeof redemption.pair_created !== "boolean") {
    fail("invalid_resolved_pairwise_contact");
  }
  if (previewSurrogate && redemption.contact_surrogate !== previewSurrogate) {
    fail("pairwise_invitation_preview_changed");
  }

  // A re-issued invitation for an existing pair has a new invitation_id,
  // but redemption returns the pair's stable server-side surrogate. Keep the
  // old local E2EE secret and role; only replace the directional push grant.
  if (existing) {
    if (existing.local_is_canonical_a !== redemption.local_is_canonical_a ||
        typeof existing.shared_secret !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(existing.shared_secret)) {
      fail("existing_pairwise_contact_credentials_mismatch");
    }
    const permissionCiphertext = redemption.permission_ciphertext || existing.permission_ciphertext;
    return Object.freeze({
      ...existing,
      contact_surrogate: redemption.contact_surrogate,
      local_is_canonical_a: existing.local_is_canonical_a,
      shared_secret: existing.shared_secret,
      ...(permissionCiphertext ? { permission_ciphertext: permissionCiphertext } : {}),
      ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
    });
  }

  if (!redemption.pair_created || !rotation || !creatorPublicKey) {
    fail("pairwise_existing_contact_local_state_missing");
  }

  const bootstrap = invitation.invitation_id;
  return Object.freeze({
    contact_surrogate: redemption.contact_surrogate,
    local_is_canonical_a: redemption.local_is_canonical_a,
    // The first locally generated key becomes active immediately. The
    // invitation-derived key remains only as the peer's bootstrap receive key
    // and as the old key needed to authenticate this first rotation header.
    shared_secret: rotation.sharedSecret,
    current_outgoing_secret: rotation.sharedSecret,
    peer_proposed_keys: [bootstrap],
    own_rsa_public_key: rotation.newPublicKey,
    own_rsa_private_key: rotation.newPrivateKey,
    own_rsa_private_keys: [{
      public_key: rotation.newPublicKey,
      private_key: rotation.newPrivateKey
    }],
    peer_rsa_public_key: creatorPublicKey,
    pending_rotation_secret: bootstrap,
    pending_rotation_header: {
      wrapped_symmetric_key: rotation.wrappedSymmetricKey,
      new_public_key: rotation.newPublicKey
    },
    pending_outgoing_secret: rotation.sharedSecret,
    pending_outgoing_rsa_public_key: rotation.newPublicKey,
    pending_outgoing_rsa_private_key: rotation.newPrivateKey,
    ...(redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  });
}

