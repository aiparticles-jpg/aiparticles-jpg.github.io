import { createPairwiseRsaKeyPair } from "./pairwise-rotation-keys-v2.mjs?v=2";
const INVITATION_VERSION = "2026-12-26";
const COMPACT_PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{342}$/;
const INVITATION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SURROGATE_RE = /^[0-9a-f]{16}$/;
const PERMISSION_RE = /^v2(?:\.push_permission)?\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{86}$/;
const SIGNED_ENCRYPTED_PUSH_TARGET_RE = /^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/;

function fail(message) { throw new Error(message); }

async function throwFunctionInvocationError(error) {
  let payload=null;
  try {
    const response=error?.context;
    if(response&&typeof response.clone==="function")payload=await response.clone().json();
  } catch {}
  const code=payload?.error;
  if(typeof code==="string"&&/^[a-z][a-z0-9_]*$/.test(code))fail(code);
  throw error;
}

export async function hashPairwiseInvitationId(invitationId) {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(invitationId)
  ));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function validateDisplayName(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 40 || value.trim() !== value ||
      /[\u0000-\u001f\u007f]/.test(value)) fail("invalid_display_name");
  return value;
}

export function parsePairwiseInvitationPackage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("invalid_invitation_package");
  const allowed = new Set(["version", "invitation_id", "display_name"]);
  if (Object.keys(value).some(key => !allowed.has(key)) ||
      typeof value.version !== "string" || value.version !== INVITATION_VERSION ||
      typeof value.invitation_id !== "string" || !INVITATION_ID_RE.test(value.invitation_id)) {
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
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const displayName=validateDisplayName(options.display_name);
  const signedEncryptedPushTarget=options.signed_encrypted_push_target??null;
  if(signedEncryptedPushTarget!==null&&(typeof signedEncryptedPushTarget!=="string"||!SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(signedEncryptedPushTarget))) fail("invalid_signed_encrypted_push_target");
  const invitationBytes = new Uint8Array(32);
  crypto.getRandomValues(invitationBytes);
  const invitationId = btoa(String.fromCharCode(...invitationBytes))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
  if (!INVITATION_ID_RE.test(invitationId)) fail("invalid_generated_invitation_id");
  const creatorKeys = await createPairwiseRsaKeyPair();
  const creatorPublicKey = creatorKeys.compactPublicKey;
  if (!COMPACT_PUBLIC_KEY_RE.test(creatorPublicKey)) fail("invalid_creator_public_key");
  const invitationHash = await hashPairwiseInvitationId(invitationId);

  const {data:authData,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const session=authData?.session;
  if(typeof session?.access_token!=="string"||session.access_token.length<20) {
    fail("supabase_auth_session_unavailable");
  }
  const {data,error}=await supabase.functions.invoke("create-pairwise-invitation",{
    body:{invitation_hash:invitationHash,creator_public_key:creatorPublicKey,signed_encrypted_push_target:signedEncryptedPushTarget},
    headers:{Authorization:"Bearer "+session.access_token}
  });
  if(error)await throwFunctionInvocationError(error);
  if(data?.ok!==true) fail(data?.error||"invitation_creation_failed");
  const invitation = {
    version: INVITATION_VERSION,
    invitation_id: invitationId,
    ...(displayName ? { display_name: displayName } : {})
  };
  Object.defineProperty(invitation, "creator_key_material", {
    value: Object.freeze({
      publicKey: creatorKeys.publicKey,
      compactPublicKey: creatorPublicKey,
      privateKey: creatorKeys.privateKey
    }),
    enumerable: false
  });
  return Object.freeze(invitation);
}

export async function inspectPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed=typeof invitationPackage==="string"?{invitation_id:invitationPackage}:parsePairwiseInvitationPackage(invitationPackage);
  if(!INVITATION_ID_RE.test(parsed.invitation_id))fail("invalid_invitation_id");
  const invitationHash=await hashPairwiseInvitationId(parsed.invitation_id);
  const {data,error}=await supabase.functions.invoke("redeem-pairwise-invitation",{
    body:{invitation_hash:invitationHash,preview:true}
  });
  if(error)await throwFunctionInvocationError(error);
  if(data?.ok!==true||
    (data.contact_surrogate!=null&&(typeof data.contact_surrogate!=="string"||!SURROGATE_RE.test(data.contact_surrogate)))) {
    fail(data?.error||"invalid_pairwise_invitation_preview");
  }
  return data.contact_surrogate||null;
}

export async function revokePairwiseInvitation(supabase, invitationPackage) {
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed=typeof invitationPackage==="string"?{invitation_id:invitationPackage}:parsePairwiseInvitationPackage(invitationPackage);
  if(!INVITATION_ID_RE.test(parsed.invitation_id))fail("invalid_invitation_id");
  const invitationHash=await hashPairwiseInvitationId(parsed.invitation_id);
  const {data:authData,error:authError}=await supabase.auth.getSession();
  if(authError)throw authError;
  const session=authData?.session;
  if(typeof session?.access_token!=="string"||session.access_token.length<20)fail("supabase_auth_session_unavailable");
  const {data,error}=await supabase.functions.invoke("redeem-pairwise-invitation",{
    body:{invitation_hash:invitationHash,revoke:true},
    headers:{Authorization:"Bearer "+session.access_token}
  });
  if(error)await throwFunctionInvocationError(error);
  if(data?.ok!==true||data?.revoked!==true)fail(data?.error||"invitation_revocation_failed");
  return true;
}

export async function redeemPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed=typeof invitationPackage==="string"?{invitation_id:invitationPackage}:parsePairwiseInvitationPackage(invitationPackage);
  if(!INVITATION_ID_RE.test(parsed.invitation_id))fail("invalid_invitation_id");
  const invitationHash=await hashPairwiseInvitationId(parsed.invitation_id);
  const {data,error}=await supabase.functions.invoke("redeem-pairwise-invitation",{body:{invitation_hash:invitationHash}});
  if(error)await throwFunctionInvocationError(error);
  if(data?.ok!==true||!SURROGATE_RE.test(data.contact_surrogate)||
    typeof data.local_is_canonical_a!=="boolean"||typeof data.pair_created!=="boolean"||
    (data.permission_ciphertext!=null&&(typeof data.permission_ciphertext!=="string"||!PERMISSION_RE.test(data.permission_ciphertext))) ||
    typeof data.creator_public_key!=="string" || !COMPACT_PUBLIC_KEY_RE.test(data.creator_public_key)) {
    fail(data?.error||"invalid_pairwise_redemption_response");
  }
  return Object.freeze({contact_surrogate:data.contact_surrogate,
    local_is_canonical_a:data.local_is_canonical_a,
    pair_created:data.pair_created,
    permission_ciphertext:data.permission_ciphertext||null,creator_public_key:data.creator_public_key});
}


