import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" }
});
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8",{fatal:true});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const invitationIdPattern = /^[A-Za-z0-9_-]{43}$/;
const publicKeyPattern = /^[A-Za-z0-9_-]{300,800}$/;
const invitationCiphertextPattern = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{100,8192}$/;
const pushCiphertextPattern = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{20,256}$/;
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
function unb64u(value: string) {
  return Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
}
async function openWithServiceKey(keyHex: string, token: string, aadText: string) {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("invalid_ciphertext");
  const raw = Uint8Array.from(keyHex.match(/.{2}/g)!,x=>parseInt(x,16));
  const key = await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["decrypt"]);
  return dec.decode(await crypto.subtle.decrypt({
    name:"AES-GCM",iv:unb64u(parts[1]),additionalData:enc.encode(aadText),tagLength:128
  },key,unb64u(parts[2])));
}
async function sealWithServiceKey(keyHex: string, value: unknown, aadText: string) {
  const raw = Uint8Array.from(keyHex.match(/.{2}/g)!,x=>parseInt(x,16));
  const key = await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({
    name:"AES-GCM",iv,additionalData:enc.encode(aadText),tagLength:128
  },key,enc.encode(JSON.stringify(value))));
  return "v1."+b64u(iv)+"."+b64u(data);
}
async function decryptInvitationPayload(invitationId: string, token: string) {
  if (!invitationCiphertextPattern.test(token)) throw new Error("invalid_invitation_payload_ciphertext");
  const raw = unb64u(invitationId);
  if (raw.length !== 32) throw new Error("invalid_invitation_id");
  const material = await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256",enc.encode("voicelink-pairwise-invitation-v2"));
  const key = await crypto.subtle.deriveKey({
    name:"HKDF",hash:"SHA-256",salt,
    info:enc.encode("voicelink-pairwise-invitation-v2|payload")
  },material,{name:"AES-GCM",length:256},false,["decrypt"]);
  const parts = token.split(".");
  const plaintext = await crypto.subtle.decrypt({
    name:"AES-GCM",iv:unb64u(parts[1]),
    additionalData:enc.encode("voicelink:pairwise-invitation-payload:v2|"+invitationId),
    tagLength:128
  },key,unb64u(parts[2]));
  const payload = JSON.parse(dec.decode(plaintext));
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).some(k=>k!=="creator_public_key"&&k!=="push_subscription_ciphertext") ||
      typeof payload.creator_public_key!=="string" || !publicKeyPattern.test(payload.creator_public_key) ||
      (payload.push_subscription_ciphertext!==undefined &&
       (typeof payload.push_subscription_ciphertext!=="string" ||
        !pushCiphertextPattern.test(payload.push_subscription_ciphertext)))) {
    throw new Error("invalid_invitation_payload");
  }
  return payload;
}
function storedCiphertext(wrapper: any) {
  const payload = wrapper?.invitation_payload;
  const ciphertext = payload?.ciphertext;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || typeof ciphertext !== "string" ||
      !invitationCiphertextPattern.test(ciphertext)) return null;
  return ciphertext;
}

Deno.serve(async req=>{
  if(req.method==="OPTIONS") return new Response("ok",{headers:corsHeaders});
  if(req.method!=="POST") return json({ok:false,error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user||user.is_anonymous!==true) return json({ok:false,error:"anonymous_authentication_required"},401);
  let body:any;
  try { body=await req.json(); } catch { return json({ok:false,error:"invalid_json"},400); }
  const invitationId=body?.invitation_id;
  if(typeof invitationId!=="string"||!invitationIdPattern.test(invitationId)) return json({ok:false,error:"invalid_invitation_id"},400);
  const admin=createClient(url,service,{auth:{persistSession:false}});

  if(body?.preview===true) {
    const [{data:contactSurrogate,error:previewError},{data:wrapper,error:payloadError}]=await Promise.all([
      admin.rpc("inspect_pairwise_invitation_for_service_v1",{p_invitation_id:invitationId,p_redeemer_id:user.id}),
      admin.rpc("get_pairwise_invitation_payload_for_service_v1",{p_invitation_id:invitationId,p_redeemer_id:user.id})
    ]);
    const ciphertext=storedCiphertext(wrapper);
    if(previewError||payloadError||!ciphertext) return json({ok:false,error:"invitation_preview_failed"},409);
    if(contactSurrogate!==null&&contactSurrogate!==undefined&&
       (typeof contactSurrogate!=="string"||!/^[0-9a-f]{16}$/.test(contactSurrogate))) {
      return json({ok:false,error:"invalid_invitation_preview"},500);
    }
    return json({ok:true,contact_surrogate:contactSurrogate||null,invitation_payload_ciphertext:ciphertext});
  }

  const expectedCiphertext=body?.expected_payload_ciphertext;
  if(typeof expectedCiphertext!=="string"||!invitationCiphertextPattern.test(expectedCiphertext)) {
    return json({ok:false,error:"invalid_pairwise_invitation_payload_ciphertext"},400);
  }

  // Read and authenticate the exact ciphertext before attempting one-time redemption.
  const {data:wrapper,error:payloadError}=await admin.rpc("get_pairwise_invitation_payload_for_service_v1",{
    p_invitation_id:invitationId,p_redeemer_id:user.id
  });
  const currentCiphertext=storedCiphertext(wrapper);
  if(payloadError||!currentCiphertext||currentCiphertext!==expectedCiphertext) {
    return json({ok:false,error:"pairwise_invitation_payload_changed"},409);
  }

  let invitationPayload:any;
  try { invitationPayload=await decryptInvitationPayload(invitationId,currentCiphertext); }
  catch(error) {
    console.error("invitation_payload_authentication_failed",error);
    return json({ok:false,error:"invalid_invitation_payload"},409);
  }

  let key:string|null=null;
  let recipientSubscriptionId:string|null=null;
  if(invitationPayload.push_subscription_ciphertext) {
    try {
      const {data:keyValue,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
      if(keyError||typeof keyValue!=="string"||!/^[0-9a-f]{64}$/i.test(keyValue)) {
        return json({ok:false,error:"push_key_unavailable"},503);
      }
      key=keyValue;
      recipientSubscriptionId=await openWithServiceKey(
        key,invitationPayload.push_subscription_ciphertext,"voicelink:invitation-subscription:v1"
      );
      if(!uuid.test(recipientSubscriptionId)) throw new Error("invalid_subscription_id");
    } catch(error) {
      console.error("invitation_push_bootstrap_failed",error);
      return json({ok:false,error:"invitation_push_bootstrap_failed"},500);
    }
  }

  const {data:rows,error}=await admin.rpc("redeem_pairwise_invitation_for_service_v2",{
    p_invitation_id:invitationId,
    p_redeemer_id:user.id,
    p_expected_payload_ciphertext:expectedCiphertext
  });
  const row=Array.isArray(rows)?rows[0]:rows;
  if(error||!row||typeof row.contact_surrogate!=="string"||!/^[0-9a-f]{16}$/.test(row.contact_surrogate)||
     typeof row.redeemer_surrogate_for_owner!=="string"||!/^[0-9a-f]{16}$/.test(row.redeemer_surrogate_for_owner)||
     typeof row.local_is_canonical_a!=="boolean"||typeof row.pair_created!=="boolean"||
     storedCiphertext({invitation_payload:row.invitation_payload})!==expectedCiphertext) {
    return json({ok:false,error:"invitation_invalid_or_already_used"},409);
  }

  let permissionCiphertext:string|null=null;
  if(key&&recipientSubscriptionId) {
    try {
      const permission={
        v:1,purpose:"voicelink-push-permission",aud:"voicelink-render-push",
        allowed_sender_user_id:user.id,recipient_subscription_id:recipientSubscriptionId,
        sender_surrogate_for_recipient:row.redeemer_surrogate_for_owner
      };
      permissionCiphertext=await sealWithServiceKey(key,permission,"voicelink:push-permission:v1");
    } catch(error) {
      console.error("invitation_push_permission_seal_failed",error);
      return json({ok:false,error:"invitation_push_bootstrap_failed"},500);
    }
  }
  return json({
    ok:true,
    contact_surrogate:row.contact_surrogate,
    local_is_canonical_a:row.local_is_canonical_a,
    pair_created:row.pair_created,
    permission_ciphertext:permissionCiphertext
  });
});
