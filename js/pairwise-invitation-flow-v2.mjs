import {
  parsePairwiseInvitationPackage,
  hashPairwiseInvitationId,
  inspectPairwiseInvitation,
  redeemPairwiseInvitation
} from "./pairwise-identity-client.mjs?v=27";

const SURROGATE_RE = /^[0-9a-f]{16}$/;

function fail(message) {
  throw new Error(message);
}

export function decodePairwiseInvitationInput(input) {
  const raw = String(input ?? "").trim();
  if (!raw) fail("empty_invitation");
  let fragment = raw;
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    fragment = url.hash;
  }
  if (!fragment.startsWith("#")) fail("invalid_invitation_link");
  const params = new URLSearchParams(fragment.slice(1));
  if ([...params.keys()].some(key => key !== "invitation" && key !== "name") ||
      params.getAll("invitation").length !== 1 || params.getAll("name").length > 1) {
    fail("invalid_invitation_link");
  }
  const invitationId = params.get("invitation") || "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(invitationId)) fail("invalid_invitation_link");
  const displayName = params.get("name") || undefined;
  return parsePairwiseInvitationPackage({
    version: "2026-12-26",
    invitation_id: invitationId,
    ...(displayName ? { display_name: displayName } : {})
  });
}

export function encodePairwiseInvitationUrl(baseUrl, invitationPackage) {
  const parsed = parsePairwiseInvitationPackage(invitationPackage);
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") fail("invitation_requires_https");
  const params = new URLSearchParams();
  params.set("invitation", parsed.invitation_id);
  if (parsed.display_name) params.set("name", parsed.display_name);
  url.search = "";
  url.hash = params.toString();
  return url.href;
}

export async function resolveRedeemedPairwiseContact(supabase, invitationInput, displayName, localContacts = [], knownPreviewSurrogate = undefined) {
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
  const previewSurrogate = knownPreviewSurrogate === undefined
    ? await inspectPairwiseInvitation(supabase, invitation)
    : knownPreviewSurrogate;
  if (previewSurrogate !== null && !SURROGATE_RE.test(previewSurrogate)) {
    fail("invalid_pairwise_invitation_preview");
  }
  if (previewSurrogate !== null) {
    const existing = localContacts.find(contact => contact?.contact_surrogate === previewSurrogate);
    if (existing) {
      const association = await redeemExistingPairwiseInvitation(supabase, invitation, existing);
      return Object.freeze({
        contact_surrogate: association.contact_surrogate,
        invitation_hash: association.invitation_hash,
        pair_created: false
      });
    }
    // The server pair exists but this browser has no local half. Redeem this
    // fresh invitation normally below to reconstruct the local contact.
  }

  // The creator public key is sourced from the server-stored invitation payload
  // and returned by the authenticated, one-time redemption response.
  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  const creatorPublicKey = redemption.creator_public_key;
  if (!SURROGATE_RE.test(redemption.contact_surrogate) ||
      typeof redemption.local_is_canonical_a !== "boolean" ||
      typeof redemption.pair_created !== "boolean") {
    fail("invalid_resolved_pairwise_contact");
  }
  if (!creatorPublicKey) fail("invalid_resolved_pairwise_contact");
  // A server-side pair can already exist even when this browser has no local
  // contact (for example, a previous redemption succeeded but local persistence
  // did not). The invitation creator still knows this invitation's bootstrap
  // secret, so reconstruct the redeemer's local half from this redemption.
  // The first real message performs the normal directional key rotation.
  const bootstrap = invitation.invitation_id;
  const contact = {
    contact_surrogate: redemption.contact_surrogate,
    invitation_hashes: [invitationHash],
    local_is_canonical_a: redemption.local_is_canonical_a,
    current_outgoing_secret: bootstrap,
    peer_proposed_keys: [bootstrap],
    peer_rsa_public_key: creatorPublicKey,
    outgoing_rotation_required: true,
    ...(redemption.pair_created && redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  };
  // Keep server operation metadata available to the Add flow without making it
  // part of the local contact record accepted by savePairwiseContact().
  Object.defineProperty(contact, "pair_created", { value: redemption.pair_created });
  return Object.freeze(contact);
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
