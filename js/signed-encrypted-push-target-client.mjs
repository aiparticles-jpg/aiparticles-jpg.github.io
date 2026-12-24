import { getPairwiseSignedEncryptedPushTarget, setPairwiseSignedEncryptedPushTarget } from "./pairwise-signed-encrypted-push-target-store.mjs?v=1";

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIGNED_ENCRYPTED_PUSH_TARGET_RE=/^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/;
const RENDER_URL="https://signal-backend-9tai.onrender.com/v2/register";
const registrationInFlightByUser=new Map();
const subscriptionNotReadyUsers=new Set();

export async function getCachedOwnSignedEncryptedPushTarget(userId,{readSignedEncryptedPushTarget=getPairwiseSignedEncryptedPushTarget}={}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId))return null;
  const stored=await readSignedEncryptedPushTarget(userId.toLowerCase());
  return typeof stored==="string"&&SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(stored)?stored:null;
}

export async function registerOwnSignedEncryptedPushTarget(userId,accessToken,{fetchImpl=globalThis.fetch,saveSignedEncryptedPushTarget=setPairwiseSignedEncryptedPushTarget,retryIfNotReady=false}={}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId)||typeof accessToken!=="string"||accessToken.length<20)
    throw new TypeError("Supabase Auth identity and access token are required before push registration.");
  if(typeof fetchImpl!=="function")throw new TypeError("fetch_unavailable");
  const normalizedUserId=userId.toLowerCase();
  if(registrationInFlightByUser.has(normalizedUserId))return registrationInFlightByUser.get(normalizedUserId);
  if(subscriptionNotReadyUsers.has(normalizedUserId)&&!retryIfNotReady)return null;
  if(retryIfNotReady)subscriptionNotReadyUsers.delete(normalizedUserId);
  const operation=(async()=>{
    const response=await fetchImpl(RENDER_URL,{
      method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+accessToken},
      body:"{}",
      cache:"no-store"
    });
    const result=await response.json().catch(()=>({}));
    if(response.ok&&result?.ok===true&&typeof result.signed_encrypted_push_target==="string"&&SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(result.signed_encrypted_push_target)){
      subscriptionNotReadyUsers.delete(normalizedUserId);
      await saveSignedEncryptedPushTarget(normalizedUserId,result.signed_encrypted_push_target);
      return result.signed_encrypted_push_target;
    }
    const error=result?.error||"push_registration_http_"+response.status;
    // A 409 means OneSignal has not finished creating/linking the Web Push
    // Subscription. Suppress further lookups in this page session; an explicit
    // user request to enable notifications may retry once.
    if(response.status===409&&["web_push_subscription_not_ready","onesignal_user_not_ready"].includes(error)){
      subscriptionNotReadyUsers.add(normalizedUserId);
      return null;
    }
    throw new Error(error);
  })();
  registrationInFlightByUser.set(normalizedUserId,operation);
  try{return await operation}
  finally{if(registrationInFlightByUser.get(normalizedUserId)===operation)registrationInFlightByUser.delete(normalizedUserId)}
}
