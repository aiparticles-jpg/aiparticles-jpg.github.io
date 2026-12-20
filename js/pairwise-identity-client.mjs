const INVITATION_VERSION = "2026-12-17";
const INVITATION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SURROGATE_RE = /^[0-9a-f]{64}$/;
const PERMISSION_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;
const HASH_RE = /^[0-9a-f]{64}$/;

function fail(message) {
  throw new Error(message);
}

function validateDisplayName(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 40 || value.trim() !== value ||
      /[\u0000-\u001f\u007f]/.test(value)) {
    fail("invalid_display_name");
  }
  return value;
}

export function parsePairwiseInvitationPackage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid_invitation_package");
  }
  const allowed = new Set(["version", "invitation_id", "display_name"]);
  if (Object.keys(value).some(key => !allowed.has(key)) ||
      typeof value.version !== "string" ||
      value.version !== INVITATION_VERSION ||
      typeof value.invitation_id !== "string" ||
      !INVITATION_ID_RE.test(value.invitation_id)) {
    fail("invalid_invitation_package");
  }
  const displayName = validateDisplayName(value.display_name);
  return Object.freeze({
    version: value.version,
    invitation_id: value.invitation_id,
    ...(displayName ? { display_name: displayName } : {})
  });
}

export async function createPairwiseInvitation(supabase, options = {}) {
  if (!supabase || !supabase.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const displayName = validateDisplayName(options.display_name);
  const subscriptionId = options.subscription_id ?? null;
  if (subscriptionId !== null && (typeof subscriptionId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subscriptionId))) {
    fail("invalid_subscription_id");
  }
  const { data, error } = await supabase.functions.invoke("create-pairwise-invitation", {
    body: { subscription_id: subscriptionId }
  });
  if (error) throw error;
  if (data?.ok !== true || typeof data.invitation_id !== "string" || !INVITATION_ID_RE.test(data.invitation_id)) {
    fail(data?.error || "invalid_server_invitation_response");
  }
  return Object.freeze({
    version: INVITATION_VERSION,
    invitation_id: data.invitation_id,
    ...(displayName ? { display_name: displayName } : {})
  });
}

/**
 * Resolve legacy UUIDs through the authenticated server mapping RPC.
 * The server returns only ordered indexes and pairwise metadata; UUIDs are
 * re-associated locally with the exact submitted array positions.
 */
export async function mapLegacyPairwiseContacts(supabase, legacyPeerIds) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  if (!Array.isArray(legacyPeerIds) || legacyPeerIds.length < 1 || legacyPeerIds.length > 500) {
    fail("invalid_legacy_contact_batch");
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const ids = legacyPeerIds.map(value => {
    if (typeof value !== "string" || !uuidPattern.test(value)) fail("invalid_legacy_contact_uuid");
    return value.toLowerCase();
  });
  if (new Set(ids).size !== ids.length) fail("duplicate_legacy_contact_uuid");

  const result = [];
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const { data, error } = await supabase.rpc("map_legacy_pairwise_contacts_v1", {
      p_peer_ids: batch
    });
    if (error) throw error;
    if (!Array.isArray(data) || data.length !== batch.length) fail("incomplete_legacy_contact_mapping");
    const seen = new Set();
    for (const row of data) {
      const index = Number(row?.input_index);
      if (!Number.isInteger(index) || index < 1 || index > batch.length || seen.has(index) ||
          typeof row.is_linked !== "boolean") fail("invalid_legacy_contact_mapping_row");
      seen.add(index);
      if (row.is_linked) {
        if (!SURROGATE_RE.test(row.contact_surrogate) ||
            !SURROGATE_RE.test(row.conversation_context) ||
            typeof row.local_is_canonical_a !== "boolean") {
          fail("invalid_linked_legacy_contact_mapping");
        }
      } else if (row.contact_surrogate != null || row.conversation_context != null ||
          row.local_is_canonical_a != null) {
        fail("invalid_unlinked_legacy_contact_mapping");
      }
      result.push(Object.freeze({
        legacy_user_id: batch[index - 1],
        is_linked: row.is_linked,
        ...(row.is_linked ? {
          contact_surrogate: row.contact_surrogate,
          conversation_context: row.conversation_context,
          local_is_canonical_a: row.local_is_canonical_a
        } : {})
      }));
    }
    if (seen.size !== batch.length) fail("incomplete_legacy_contact_mapping");
  }
  return Object.freeze(result);
}

export async function hashPairwiseInvitationId(invitationId) {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId)) {
    fail("invalid_invitation_id");
  }
  if (!globalThis.crypto?.subtle) fail("webcrypto_unavailable");
  const bytes = new TextEncoder().encode(invitationId);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function loadMyPairwiseContacts(supabase) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  const { data, error } = await supabase.rpc("get_pairwise_contacts_v2");
  if (error) throw error;
  if (!Array.isArray(data)) fail("invalid_pairwise_contact_list");
  return Object.freeze(data.map(row => {
    if (!row || !SURROGATE_RE.test(row.contact_surrogate) ||
        !SURROGATE_RE.test(row.conversation_context) ||
        typeof row.local_is_canonical_a !== "boolean" ||
        (row.invitation_key_hash != null && !HASH_RE.test(row.invitation_key_hash))) {
      fail("invalid_pairwise_contact_record");
    }
    return Object.freeze({
      contact_surrogate: row.contact_surrogate,
      conversation_context: row.conversation_context,
      local_is_canonical_a: row.local_is_canonical_a,
      invitation_key_hash: row.invitation_key_hash || null
    });
  }));
}export async function redeemPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase || !supabase.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed = typeof invitationPackage === "string"
    ? { invitation_id: invitationPackage }
    : parsePairwiseInvitationPackage(invitationPackage);
  if (!INVITATION_ID_RE.test(parsed.invitation_id)) fail("invalid_invitation_id");
  const { data, error } = await supabase.functions.invoke("redeem-pairwise-invitation", {
    body: { invitation_id: parsed.invitation_id }
  });
  if (error) throw error;
  if (data?.ok !== true || !SURROGATE_RE.test(data.contact_surrogate) ||
      !SURROGATE_RE.test(data.conversation_context) ||
      !HASH_RE.test(data.invitation_key_hash) ||
      (data.permission_ciphertext != null &&
       (typeof data.permission_ciphertext !== "string" || !PERMISSION_RE.test(data.permission_ciphertext)))) {
    fail(data?.error || "invalid_pairwise_redemption_response");
  }
  const expectedHash = await hashPairwiseInvitationId(parsed.invitation_id);
  if (expectedHash !== data.invitation_key_hash) fail("pairwise_invitation_key_hash_mismatch");
  return Object.freeze({
    contact_surrogate: data.contact_surrogate,
    conversation_context: data.conversation_context,
    invitation_key_hash: data.invitation_key_hash,
    permission_ciphertext: data.permission_ciphertext || null
  });
}

/**
 * Resolve legacy UUIDs through the authenticated server mapping RPC.
 * The server returns only ordered indexes and pairwise metadata; UUIDs are
 * re-associated locally with the exact submitted array positions.
 */
export async function mapLegacyPairwiseContacts(supabase, legacyPeerIds) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  if (!Array.isArray(legacyPeerIds) || legacyPeerIds.length < 1 || legacyPeerIds.length > 500) {
    fail("invalid_legacy_contact_batch");
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const ids = legacyPeerIds.map(value => {
    if (typeof value !== "string" || !uuidPattern.test(value)) fail("invalid_legacy_contact_uuid");
    return value.toLowerCase();
  });
  if (new Set(ids).size !== ids.length) fail("duplicate_legacy_contact_uuid");

  const result = [];
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const { data, error } = await supabase.rpc("map_legacy_pairwise_contacts_v1", {
      p_peer_ids: batch
    });
    if (error) throw error;
    if (!Array.isArray(data) || data.length !== batch.length) fail("incomplete_legacy_contact_mapping");
    const seen = new Set();
    for (const row of data) {
      const index = Number(row?.input_index);
      if (!Number.isInteger(index) || index < 1 || index > batch.length || seen.has(index) ||
          typeof row.is_linked !== "boolean") fail("invalid_legacy_contact_mapping_row");
      seen.add(index);
      if (row.is_linked) {
        if (!SURROGATE_RE.test(row.contact_surrogate) ||
            !SURROGATE_RE.test(row.conversation_context) ||
            typeof row.local_is_canonical_a !== "boolean") {
          fail("invalid_linked_legacy_contact_mapping");
        }
      } else if (row.contact_surrogate != null || row.conversation_context != null ||
          row.local_is_canonical_a != null) {
        fail("invalid_unlinked_legacy_contact_mapping");
      }
      result.push(Object.freeze({
        legacy_user_id: batch[index - 1],
        is_linked: row.is_linked,
        ...(row.is_linked ? {
          contact_surrogate: row.contact_surrogate,
          conversation_context: row.conversation_context,
          local_is_canonical_a: row.local_is_canonical_a
        } : {})
      }));
    }
    if (seen.size !== batch.length) fail("incomplete_legacy_contact_mapping");
  }
  return Object.freeze(result);
}

export async function hashPairwiseInvitationId(invitationId) {
  if (typeof invitationId !== "string" || !INVITATION_ID_RE.test(invitationId)) {
    fail("invalid_invitation_id");
  }
  if (!globalThis.crypto?.subtle) fail("webcrypto_unavailable");
  const bytes = new TextEncoder().encode(invitationId);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function loadMyPairwiseContacts(supabase) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  const { data, error } = await supabase.rpc("get_pairwise_contacts_v2");
  if (error) throw error;
  if (!Array.isArray(data)) fail("invalid_pairwise_contact_list");
  return Object.freeze(data.map(row => {
    if (!row || !SURROGATE_RE.test(row.contact_surrogate) ||
        !SURROGATE_RE.test(row.conversation_context) ||
        typeof row.local_is_canonical_a !== "boolean" ||
        (row.invitation_key_hash != null && !HASH_RE.test(row.invitation_key_hash))) {
      fail("invalid_pairwise_contact_record");
    }
    return Object.freeze({
      contact_surrogate: row.contact_surrogate,
      conversation_context: row.conversation_context,
      local_is_canonical_a: row.local_is_canonical_a,
      invitation_key_hash: row.invitation_key_hash || null
    });
  }));
}
