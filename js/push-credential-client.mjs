const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREDENTIAL_RE=/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;
const RENDER_URL="https://signal-backend-9tai.onrender.com/v2/register";
const STORAGE_PREFIX="voicelink.push-credential.v1:";

export function getCachedOwnPushCredential(userId) {
  if(typeof userId!=="string"||!UUID_RE.test(userId))return null;
  try {
    const value=localStorage.getItem(STORAGE_PREFIX+userId.toLowerCase());
    return typeof value==="string"&&CREDENTIAL_RE.test(value)?value:null;
  } catch { return null; }
}

export async function registerOwnPushCredential(userId,accessToken,{fetchImpl=globalThis.fetch}={}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId)||typeof accessToken!=="string"||accessToken.length<20)
    throw new TypeError("Supabase Auth identity and access token are required before push registration.");
  if(typeof fetchImpl!=="function")throw new TypeError("fetch_unavailable");
  let lastError="push_registration_unavailable";
  for(let attempt=0;attempt<5;attempt++){
    const response=await fetchImpl(RENDER_URL,{
      method:"POST",
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+accessToken},
      body:"{}",
      cache:"no-store"
    });
    const result=await response.json().catch(()=>({}));
    if(response.ok&&result?.ok===true&&typeof result.credential==="string"&&CREDENTIAL_RE.test(result.credential)){
      try{localStorage.setItem(STORAGE_PREFIX+userId.toLowerCase(),result.credential)}catch{}
      return result.credential;
    }
    lastError=result?.error||"push_registration_http_"+response.status;
    if(response.status!==409)throw new Error(lastError);
    if(attempt<4)await new Promise(resolve=>setTimeout(resolve,400*(attempt+1)));
  }
  if(lastError==="web_push_subscription_not_ready"||lastError==="onesignal_user_not_ready")return null;
  throw new Error(lastError);
}
