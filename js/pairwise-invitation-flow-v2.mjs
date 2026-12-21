import {
  parsePairwiseInvitationPackage,
  redeemPairwiseInvitation,
  loadMyPairwiseContacts,
  derivePairwiseInvitationKeyHash
} from "./pairwise-identity-client.mjs?v=11";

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

export async function restoreIssuedPairwiseContactSecrets(supabase, issuedInvitations) {
  if (!Array.isArray(issuedInvitations)) fail("invalid_issued_pairwise_invitations");
  const contacts = await loadMyPairwiseContacts(supabase);
  const restored = [];
  for (const contact of contacts) {
    const matches = [];
    for (const item of issuedInvitations) {
      const invitationId = typeof item === "string" ? item : item?.invitation_id;
      if (typeof invitationId !== "string") continue;
      const expectedHash = await derivePairwiseInvitationKeyHash(invitationId);
      if (expectedHash === contact.invitation_key_hash) matches.push(invitationId);
    }
    if (matches.length === 1) restored.push(Object.freeze({
      contact_surrogate: contact.contact_surrogate,
      local_is_canonical_a: contact.local_is_canonical_a,
      invitation_key_hash: contact.invitation_key_hash,
      shared_secret: matches[0]
    }));
    else if (matches.length > 1) fail("ambiguous_issued_pairwise_invitation");
  }
  return Object.freeze(restored);
}

export async function resolveRedeemedPairwiseContact(supabase, invitationInput, displayName, localContacts = []) {
  const invitation = typeof invitationInput === "string"
    ? decodePairwiseInvitationInput(invitationInput)
    : parsePairwiseInvitationPackage(invitationInput);
  if (!Array.isArray(localContacts)) fail("invalid_local_pairwise_contacts");

  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  const serverContacts = await loadMyPairwiseContacts(supabase);
  const serverMatches = serverContacts.filter(contact =>
    contact.contact_surrogate === redemption.contact_surrogate
  );
  if (serverMatches.length !== 1) fail("redeemed_pairwise_contact_not_resolved");

  const serverContact = serverMatches[0];
  if (!SURROGATE_RE.test(serverContact.contact_surrogate) ||
      typeof serverContact.local_is_canonical_a !== "boolean" ||
      !/^[0-9a-f]{64}$/.test(serverContact.invitation_key_hash)) {
    fail("invalid_resolved_pairwise_contact");
  }

  // A re-issued invitation for an existing pair has a new invitation_id,
  // but redemption returns the pair's stable server-side surrogate. Keep the
  // old local E2EE secret and role; only replace the directional push grant.
  const localMatches = localContacts.filter(contact =>
    contact?.contact_surrogate === redemption.contact_surrogate
  );
  if (localMatches.length > 1) fail("duplicate_local_pairwise_contact");
  const existing = localMatches[0] || null;
  if (existing) {
    if (existing.local_is_canonical_a !== serverContact.local_is_canonical_a ||
        typeof existing.shared_secret !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(existing.shared_secret)) {
      fail("existing_pairwise_contact_credentials_mismatch");
    }
    const permissionCiphertext = redemption.permission_ciphertext || existing.permission_ciphertext;
    return Object.freeze({
      contact_surrogate: serverContact.contact_surrogate,
      local_is_canonical_a: existing.local_is_canonical_a,
      invitation_key_hash: serverContact.invitation_key_hash,
      shared_secret: existing.shared_secret,
      ...(permissionCiphertext ? { permission_ciphertext: permissionCiphertext } : {}),
      ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
    });
  }

  const expectedHash = await derivePairwiseInvitationKeyHash(invitation.invitation_id);
  if (expectedHash !== serverContact.invitation_key_hash) {
    // The server recognized an existing pair, but the initial local snapshot
    // may be stale (for example, another tab saved it during redemption).
    // Defer secret resolution to the caller's post-redemption local re-read.
    return Object.freeze({
      contact_surrogate: serverContact.contact_surrogate,
      local_is_canonical_a: serverContact.local_is_canonical_a,
      invitation_key_hash: serverContact.invitation_key_hash,
      ...(redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
      ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
    });
  }

  return Object.freeze({
    contact_surrogate: serverContact.contact_surrogate,
    local_is_canonical_a: serverContact.local_is_canonical_a,
    invitation_key_hash: serverContact.invitation_key_hash,
    shared_secret: invitation.invitation_id,
    ...(redemption.permission_ciphertext ? { permission_ciphertext: redemption.permission_ciphertext } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  });
}

