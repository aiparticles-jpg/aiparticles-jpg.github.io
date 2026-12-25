import {
  parsePairwiseInvitationPackage,
  hashPairwiseInvitationId,
  inspectPairwiseInvitation,
  redeemPairwiseInvitation
} from "./pairwise-identity-client.mjs?v=25";
import { decryptPairwiseInvitationPayload } from "./pairwise-rotation-keys-v2.mjs?v=1";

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

  // Match the stable local fingerprint before asking the server about a consumed invitation.
  const invitationHash = await hashPairwiseInvitationId(invitation.invitation_id);
  if (localContacts.some(contact =>
    Array.isArray(contact?.invitation_hashes) && contact.invitation_hashes.includes(invitationHash)
  )) fail("pairwise_contact_already_exists");

  // Preview identifies an existing server pair without consuming the invitation.
  const previewSurrogate = await inspectPairwiseInvitation(supabase, invitation);
  if (previewSurrogate !== null && !SURROGATE_RE.test(previewSurrogate)) {
    fail("invalid_pairwise_invitation_preview");
  }
  if (previewSurrogate !== null) {
    const existing = localContacts.find(contact => contact?.contact_surrogate === previewSurrogate);
    if (!existing) fail("pairwise_existing_contact_local_state_missing");
    const association = await redeemExistingPairwiseInvitation(supabase, invitation, existing);
    return Object.freeze({
      contact_surrogate: association.contact_surrogate,
      invitation_hash: association.invitation_hash,
      pair_created: false
    });
  }

  // The public key is carried only inside an authenticated encrypted payload
  // in the invitation fragment. Supabase receives neither key nor plaintext payload.
  const invitationPayload = await decryptPairwiseInvitationPayload(
    invitation.invitation_id, invitation.invitation_payload_ciphertext
  );
  const creatorPublicKey = invitationPayload.creator_public_key;

  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  if (!SURROGATE_RE.test(redemption.contact_surrogate) ||
      typeof redemption.local_is_canonical_a !== "boolean" ||
      typeof redemption.pair_created !== "boolean") {
    fail("invalid_resolved_pairwise_contact");
  }
  if (!redemption.pair_created) {
    const existing = localContacts.find(contact => contact?.contact_surrogate === redemption.contact_surrogate);
    if (!existing) fail("pairwise_existing_contact_local_state_missing");
    return Object.freeze({
      contact_surrogate: existing.contact_surrogate,
      invitation_hash: invitationHash,
      pair_created: false
    });
  }
  if (!creatorPublicKey) fail("invalid_resolved_pairwise_contact");
  const bootstrap = invitation.invitation_id;
  return Object.freeze({
    contact_surrogate: redemption.contact_surrogate,
    invitation_hashes: [invitationHash],
    local_is_canonical_a: redemption.local_is_canonical_a,
    // Keep the invitation bootstrap key as the only known outgoing key until the
    // first real message is prepared. Outbox creates and advertises the fresh
    // directional key in that message; redemption itself does not pre-generate
    // a candidate that preparation would immediately replace.
    current_outgoing_secret: bootstrap,
    peer_proposed_keys: [bootstrap],
    peer_rsa_public_key: creatorPublicKey,
    outgoing_rotation_required: true,
    ...(redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  });
}
export async function redeemExistingPairwiseInvitation(supabase, invitationInput, localContact) {
  const invitation = typeof invitationInput === "string"
    ? decodePairwiseInvitationInput(invitationInput)
    : parsePairwiseInvitationPackage(invitationInput);
  if (!localContact || !SURROGATE_RE.test(localContact.contact_surrogate)) {
    fail("invalid_existing_pairwise_contact");
  }
  const invitationHash = await hashPairwiseInvitationId(invitation.invitation_id);
  if (Array.isArray(localContact.invitation_hashes) &&
      localContact.invitation_hashes.includes(invitationHash)) {
    return Object.freeze({ contact_surrogate: localContact.contact_surrogate, invitation_hash: invitationHash, alreadyKnown: true });
  }
  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  if (redemption.pair_created !== false ||
      redemption.contact_surrogate !== localContact.contact_surrogate ||
      !SURROGATE_RE.test(redemption.contact_surrogate) ||
      typeof redemption.local_is_canonical_a !== "boolean") {
    fail("pairwise_existing_contact_redemption_mismatch");
  }
  return Object.freeze({
    contact_surrogate: redemption.contact_surrogate,
    invitation_hash: invitationHash,
    alreadyKnown: false
  });
}
