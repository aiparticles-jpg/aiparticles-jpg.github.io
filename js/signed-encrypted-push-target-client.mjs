import { getPairwiseSignedEncryptedPushTarget, setPairwiseSignedEncryptedPushTarget } from "./pairwise-signed-encrypted-push-target-store.mjs?v=2";

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIGNED_ENCRYPTED_PUSH_TARGET_RE=/^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/;
const RENDER_URL="https://signal-backend-9tai.onrender.com/v2/register";
const registrationInFlightByUserAndSubscription=new Map();
export async function getCachedOwnSignedEncryptedPushTarget(userId,subscriptionId,{readSignedEncryptedPushTarget=getPairwiseSignedEncryptedPushTarget}={}) {
 if(typeof userId!=="string"||!UUID_RE.test(userId)||typeof subscriptionId!=="string"||!UUID_RE.test(subscriptionId))return null;
 const stored=await readSignedEncryptedPushTarget(userId.toLowerCase(),subscriptionId.toLowerCase());
 return typeof stored==="string"&&SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(stored)?stored:null;
}
export async function registerOwnSignedEncryptedPushTarget(userId,subscriptionId,{fetchImpl=globalThis.fetch,saveSignedEncryptedPushTarget=setPairwiseSignedEncryptedPushTarget}={}) {
 if(typeof userId!=="string"||!UUID_RE.test(userId))throw new TypeError("A valid Supabase Auth user ID is required before push registration.");
 if(typeof subscriptionId!=="string"||!UUID_RE.test(subscriptionId))throw new TypeError("A valid OneSignal Subscription ID is required before push registration.");
 if(typeof fetchImpl!=="function")throw new TypeError("fetch_unavailable");
 const owner=userId.toLowerCase(),sub=subscriptionId.toLowerCase(),key=owner+":"+sub;
 if(registrationInFlightByUserAndSubscription.has(key))return registrationInFlightByUserAndSubscription.get(key);
 const operation=(async()=>{
  const response=await fetchImpl(RENDER_URL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({user_id:owner,subscription_id:sub}),cache:"no-store"});
  const result=await response.json().catch(()=>({}));
  if(response.ok&&result?.ok===true&&typeof result.signed_encrypted_push_target==="string"&&SIGNED_ENCRYPTED_PUSH_TARGET_RE.test(result.signed_encrypted_push_target)){
   await saveSignedEncryptedPushTarget(owner,sub,result.signed_encrypted_push_target);return result.signed_encrypted_push_target;
  }
  throw new Error(result?.error||"push_registration_http_"+response.status);
 })();
 registrationInFlightByUserAndSubscription.set(key,operation);
 try{return await operation}finally{if(registrationInFlightByUserAndSubscription.get(key)===operation)registrationInFlightByUserAndSubscription.delete(key)}
}
