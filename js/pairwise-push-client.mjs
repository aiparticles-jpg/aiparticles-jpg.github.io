const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CREDENTIAL_RE=/^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}\.[A-Za-z0-9_-]{86}$/;
const ALLOWED_EVENTS=new Set(["incoming_call","new_message","call_cancelled","call_ignored","call_ended"]);

export async function sendPairwisePushEvent({
  userId,accessToken,credential,senderSurrogate,event,callId,expiresAt,senderName="",
  fetchImpl=globalThis.fetch,now=Date.now()
}) {
  if(typeof userId!=="string"||!UUID_RE.test(userId)||typeof accessToken!=="string"||accessToken.length<20)throw new TypeError("invalid_pairwise_push_sender_auth");
  if(typeof credential!=="string"||!CREDENTIAL_RE.test(credential)||typeof senderSurrogate!=="string"||!/^[0-9a-f]{16}$/.test(senderSurrogate))throw new TypeError("invalid_pairwise_push_permission");
  if(!ALLOWED_EVENTS.has(event))throw new TypeError("invalid_pairwise_push_event");
  if(typeof callId!=="string"||!UUID_RE.test(callId))throw new TypeError("invalid_pairwise_push_call_id");
  if(!Number.isSafeInteger(expiresAt)||expiresAt<=now)throw new TypeError("invalid_pairwise_push_expiry");
  if(typeof senderName!=="string"||senderName.length>40||senderName.trim()!==senderName||/[\u0000-\u001f\u007f]/.test(senderName))
    throw new TypeError("invalid_pairwise_push_sender_name");
  if(typeof fetchImpl!=="function")throw new TypeError("fetch_unavailable");
  const response=await fetchImpl("https://signal-backend-9tai.onrender.com/v2/push",{
    method:"POST",
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+accessToken},
    body:JSON.stringify({
      v:2,user_id:userId,timestamp:now,event,call_id:callId,
      credential,sender_surrogate:senderSurrogate,expires_at:expiresAt,
      ...(senderName?{sender_name:senderName}:{})
    })
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error("Render /v2/push вернул HTTP "+response.status+": "+(result.error||"unknown"));
  return Object.freeze({ok:true,event,call_id:callId});
}
