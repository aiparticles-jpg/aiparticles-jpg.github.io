import { createPairwiseRsaKeyPair, encryptPairwiseInvitationPublicKey } from "./pairwise-rotation-keys-v2.mjs?v=2";
const INVITATION_VERSION = "2026-12-23";
const INVITATION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SURROGATE_RE = /^[0-9a-f]{16}$/;
const CIPHERTEXT_RE = /^[A-Za-z0-9_-]{300,800}$/;
const PERMISSION_RE = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;

function fail(message) { throw new Error(message); }

function validateDisplayName(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 40 || value.trim() !== value ||
      /[\u0000-\u001f\u007f]/.test(value)) fail("invalid_display_name");
  return value;
}

function createInvitationId() {
  if (!globalThis.crypto?.getRandomValues) fail("web_crypto_unavailable");
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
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
  const subscriptionId=options.subscription_id??null;
  if(subscriptionId!==null&&(typeof subscriptionId!=="string"||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(subscriptionId))) {
    fail("invalid_subscription_id");
  }
  const creatorKeys = await createPairwiseRsaKeyPair();
  const invitationId = createInvitationId();
  const creatorPublicKeyCiphertext = await encryptPairwiseInvitationPublicKey(invitationId, creatorKeys.publicKey);
  const {data,error}=await supabase.functions.invoke("create-pairwise-invitation",{
    body:{
      invitation_id:invitationId,
      creator_public_key_ciphertext:creatorPublicKeyCiphertext,
      subscription_id:subscriptionId
    }
  });
  if(error)throw error;
  if(data?.ok!==true||data.invitation_id!==invitationId) {
    fail(data?.error||"invalid_server_invitation_response");
  }
  const invitation = {
    version: INVITATION_VERSION,
    invitation_id: invitationId,
    ...(displayName ? { display_name: displayName } : {})
  };
  Object.defineProperty(invitation, "creator_key_material", {
    value: Object.freeze({
      publicKey: creatorKeys.publicKey,
      privateKey: creatorKeys.privateKey,
      publicKeyCiphertext: creatorPublicKeyCiphertext
    }),
    enumerable: false
  });
  return Object.freeze(invitation);
}

export async function inspectPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed=typeof invitationPackage==="string"?{invitation_id:invitationPackage}:parsePairwiseInvitationPackage(invitationPackage);
  if(!INVITATION_ID_RE.test(parsed.invitation_id))fail("invalid_invitation_id");
  const {data,error}=await supabase.functions.invoke("redeem-pairwise-invitation",{
    body:{invitation_id:parsed.invitation_id,preview:true}
  });
  if(error)throw error;
  if(data?.ok!==true||
    (data.contact_surrogate!=null&&(typeof data.contact_surrogate!=="string"||!SURROGATE_RE.test(data.contact_surrogate)))||
    typeof data.creator_public_key_ciphertext!=="string"||!CIPHERTEXT_RE.test(data.creator_public_key_ciphertext)) {
    fail(data?.error||"invalid_pairwise_invitation_preview");
  }
  return Object.freeze({
    contact_surrogate:data.contact_surrogate||null,
    creator_public_key_ciphertext:data.creator_public_key_ciphertext
  });
}

export async function redeemPairwiseInvitation(supabase, invitationPackage) {
  if (!supabase?.functions || typeof supabase.functions.invoke !== "function") fail("supabase_functions_client_required");
  const parsed=typeof invitationPackage==="string"?{invitation_id:invitationPackage}:parsePairwiseInvitationPackage(invitationPackage);
  if(!INVITATION_ID_RE.test(parsed.invitation_id))fail("invalid_invitation_id");
  const {data,error}=await supabase.functions.invoke("redeem-pairwise-invitation",{body:{invitation_id:parsed.invitation_id}});
  if(error)throw error;
  if(data?.ok!==true||!SURROGATE_RE.test(data.contact_surrogate)||
    typeof data.local_is_canonical_a!=="boolean"||typeof data.pair_created!=="boolean"||
    typeof data.creator_public_key_ciphertext!=="string"||!CIPHERTEXT_RE.test(data.creator_public_key_ciphertext)||
    (data.permission_ciphertext!=null&&(typeof data.permission_ciphertext!=="string"||!PERMISSION_RE.test(data.permission_ciphertext)))) {
    fail(data?.error||"invalid_pairwise_redemption_response");
  }
  return Object.freeze({contact_surrogate:data.contact_surrogate,
    local_is_canonical_a:data.local_is_canonical_a,
    pair_created:data.pair_created,
    creator_public_key_ciphertext:data.creator_public_key_ciphertext,
    permission_ciphertext:data.permission_ciphertext||null});
}


/** Permanently delete a pair on the server without exposing whether it existed. */
export async function deletePairwiseContactV2(supabase, contactSurrogate) {
  if (!supabase || typeof supabase.rpc !== "function") fail("supabase_rpc_client_required");
  if (typeof contactSurrogate !== "string" || !SURROGATE_RE.test(contactSurrogate)) {
    fail("invalid_pairwise_contact_surrogate");
  }
  const { data, error } = await supabase.rpc("delete_pairwise_contact_v1", {
    p_contact_surrogate: contactSurrogate
  });
  if (error) throw error;
  if (data !== true) fail("pairwise_contact_delete_not_confirmed");
  return true;
}
