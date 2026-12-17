const INVITATION_VERSION = "2026-12-17";
const INVITATION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SURROGATE_RE = /^[0-9a-f]{64}$/;
const PERMISSION_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;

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
      !/^\d{4}-\d{2}-\d{2}(?:_\d+)?$/.test(value.version) ||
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
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  const displayName = validateDisplayName(options.display_name);
  const { data, error } = await supabase.rpc("create_invitation_v1");
  if (error) throw error;
  if (typeof data !== "string" || !INVITATION_ID_RE.test(data)) {
    fail("invalid_server_invitation_response");
  }
  return Object.freeze({
    version: INVITATION_VERSION,
    invitation_id: data,
    ...(displayName ? { display_name: displayName } : {})
  });
}

export async function redeemPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  const parsed = typeof invitationPackage === "string"
    ? { invitation_id: invitationPackage }
    : parsePairwiseInvitationPackage(invitationPackage);
  if (!INVITATION_ID_RE.test(parsed.invitation_id)) fail("invalid_invitation_id");

  const { data, error } = await supabase.rpc("redeem_invitation_v1", {
    p_invitation_id: parsed.invitation_id
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !SURROGATE_RE.test(row.contact_surrogate) ||
      !SURROGATE_RE.test(row.conversation_context)) {
    fail("invalid_pairwise_redemption_response");
  }
  return Object.freeze({
    contact_surrogate: row.contact_surrogate,
    conversation_context: row.conversation_context
  });
}

export async function issuePairwisePushPermissions(supabase, contactSurrogate) {
  if (!supabase || !supabase.functions ||
      typeof supabase.functions.invoke !== "function") {
    fail("supabase_functions_client_required");
  }
  if (typeof contactSurrogate !== "string" || !SURROGATE_RE.test(contactSurrogate)) {
    fail("invalid_contact_surrogate");
  }
  const { data, error } = await supabase.functions.invoke("issue-push-permissions", {
    body: { contact_surrogate: contactSurrogate }
  });
  if (error) throw error;
  if (!data || data.ok !== true || data.stored !== true) {
    fail("push_permission_issuance_failed");
  }
  return Object.freeze({ ok: true, stored: true });
}

export async function loadMyPairwisePushPermissions(supabase) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_client_required");
  const { data, error } = await supabase.rpc("get_my_push_permissions_v1");
  if (error) throw error;
  if (!Array.isArray(data)) fail("invalid_push_permission_list");
  return Object.freeze(data.map(row => {
    if (!row || !SURROGATE_RE.test(row.contact_surrogate) ||
        typeof row.permission_ciphertext !== "string" ||
        !PERMISSION_RE.test(row.permission_ciphertext)) {
      fail("invalid_push_permission_record");
    }
    return Object.freeze({
      contact_surrogate: row.contact_surrogate,
      permission_ciphertext: row.permission_ciphertext
    });
  }));
}
