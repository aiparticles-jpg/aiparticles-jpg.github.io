import { getPairwisePushCredential, setPairwisePushCredential } from "./pairwise-push-credential-store.mjs?v=1";

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREDENTIAL_RE=/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;
const RENDER_URL="https://signal-backend-9tai.onrender.com/v2/register";
const STORAGE_PREFIX="voicelink.push-credential.v1:";

export async function getCachedOwnPushCredential(userId,{readCredential=getPairwisePushCredential,writeCredential=setPairwisePushCredential,legacyStorage=globalThis.localStorage}={}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId))return null;
  const normalizedUserId=userId.toLowerCase();
  const stored=await readCredential(normalizedUserId);
  if(stored)return stored;

  // One-time migration from the previous localStorage location. Keep the
  // legacy value until IndexedDB confirms the write.
  let legacy=null;
  try { legacy=legacyStorage?.getItem(STORAGE_PREFIX+normalizedUserId); } catch {}
  if(typeof legacy!=="string"||!CREDENTIAL_RE.test(legacy))return null;
  await writeCredential(normalizedUserId,legacy);
  try {
    if(legacyStorage?.getItem(STORAGE_PREFIX+normalizedUserId)===legacy)
      legacyStorage.removeItem(STORAGE_PREFIX+normalizedUserId);
  } catch {}
  return legacy;
}

export async function registerOwnPushCredential(userId,accessToken,{fetchImpl=globalThis.fetch,saveCredential=setPairwisePushCredential}={}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId)||typeof accessToken!=="string"||accessToken.length<20)
    throw new TypeError("Supabase Auth identity and access token are required before push registration.");
  if(typeof fetchImpl!=="function")throw new TypeError("fetch_unavailable");
  const response=await fetchImpl(RENDER_URL,{
    method:"POST",
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+accessToken},
    body:"{}",
    cache:"no-store"
  });
  const result=await response.json().catch(()=>({}));
  if(response.ok&&result?.ok===true&&typeof result.credential==="string"&&CREDENTIAL_RE.test(result.credential)){
    await saveCredential(userId.toLowerCase(),result.credential);
    return result.credential;
  }
  const error=result?.error||"push_registration_http_"+response.status;
  // A 409 means the OneSignal user or Web Push subscription is not ready.
  // Repeating the same lookup cannot create that subscription; retry only
  // after a later app start or an explicit user-initiated opt-in.
  if(response.status===409&&["web_push_subscription_not_ready","onesignal_user_not_ready"].includes(error))return null;
  throw new Error(error);
}
