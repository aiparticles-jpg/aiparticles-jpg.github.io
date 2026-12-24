import {
  parsePairwiseInvitationPackage,
  redeemPairwiseInvitation
} from "./pairwise-identity-client.mjs?v=14";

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

  const redemption = await redeemPairwiseInvitation(supabase, invitation);
  if (!SURROGATE_RE.test(redemption.contact_surrogate) ||
      typeof redemption.local_is_canonical_a !== "boolean" ||
      typeof redemption.pair_created !== "boolean") {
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
    if (existing.local_is_canonical_a !== redemption.local_is_canonical_a ||
        typeof existing.shared_secret !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(existing.shared_secret)) {
      fail("existing_pairwise_contact_credentials_mismatch");
    }
    const pushCredential = redemption.push_credential || existing.push_credential;
    const pushSurrogate = redemption.push_surrogate || existing.push_surrogate;
    return Object.freeze({
      contact_surrogate: redemption.contact_surrogate,
      local_is_canonical_a: existing.local_is_canonical_a,
      shared_secret: existing.shared_secret,
      ...(pushCredential ? { push_credential: pushCredential, ...(pushSurrogate ? { push_surrogate: pushSurrogate } : {}) } : {}),
      ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
    });
  }

  if (!redemption.pair_created) {
    // The server confirms that this pair already existed, but this tab may
    // have a stale local snapshot. The caller re-reads IndexedDB before saving.
    return Object.freeze({
      contact_surrogate: redemption.contact_surrogate,
      local_is_canonical_a: redemption.local_is_canonical_a,
      ...(redemption.push_credential ? { push_credential: redemption.push_credential, push_surrogate: redemption.push_surrogate } : {}),
      ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
    });
  }

  return Object.freeze({
    contact_surrogate: redemption.contact_surrogate,
    local_is_canonical_a: redemption.local_is_canonical_a,
    shared_secret: invitation.invitation_id,
    ...(redemption.push_credential ? { push_credential: redemption.push_credential, push_surrogate: redemption.push_surrogate } : {}),
    ...(typeof displayName === "string" && displayName ? { display_name: displayName } : {})
  });
}

