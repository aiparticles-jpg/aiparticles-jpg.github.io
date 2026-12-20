import {
  parsePairwiseInvitationPackage,
  redeemPairwiseInvitation,
  loadMyPairwiseContacts,
  derivePairwiseContactSurrogate
} from "./pairwise-identity-client.mjs?v=9";

const SURROGATE_RE = /^[0-9a-f]{64}$/;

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

export async function restoreIssuedPairwiseContactSecrets(supabase, issuedInvitations) {
  if (!Array.isArray(issuedInvitations)) fail("invalid_issued_pairwise_invitations");
  const contacts = await loadMyPairwiseContacts(supabase);
  const restored = [];
  for (const contact of contacts) {
    const matches = [];
    for (const item of issuedInvitations) {
      const invitationId = typeof item === "string" ? item : item?.invitation_id;
      if (typeof invitationId !== "string") continue;
      const expected = await derivePairwiseContactSurrogate(invitationId, contact.local_is_canonical_a);
      if (expected === contact.contact_surrogate) matches.push(invitationId);
    }
    if (matches.length === 1) restored.push(Object.freeze({
      contact_surrogate: contact.contact_surrogate,
      local_is_canonical_a: contact.local_is_canonical_a,
      shared_secret: matches[0]
    }));
    else if (matches.length > 1) fail("ambiguous_issued_pairwise_invitation");
  }
  return Object.freeze(restored);
}

export async function resolveRedeemedPairwiseContact(supabase, invitationInput, displayName) {
  const invitation = typeof invitationInput === "string"
    ? decodePairwiseInvitationInput(invitationInput)
    : parsePairwiseInvitationPackage(invitationInput);
  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  const contacts = await loadMyPairwiseContacts(supabase);
  const matches = [];
  for (const contact of contacts) {
    const expected = await derivePairwiseContactSurrogate(invitation.invitation_id, contact.local_is_canonical_a);
    if (contact.contact_surrogate === expected && contact.contact_surrogate === redemption.contact_surrogate) matches.push(contact);
  }
  if (matches.length !== 1) fail("redeemed_pairwise_contact_not_resolved");
  const contact = matches[0];
  if (!SURROGATE_RE.test(contact.contact_surrogate) ||
      typeof contact.local_is_canonical_a !== "boolean") {
    fail("invalid_resolved_pairwise_contact");
  }
  return Object.freeze({
    contact_surrogate: contact.contact_surrogate,
    local_is_canonical_a: contact.local_is_canonical_a,
    shared_secret: invitation.invitation_id,
    ...(redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  });
}

