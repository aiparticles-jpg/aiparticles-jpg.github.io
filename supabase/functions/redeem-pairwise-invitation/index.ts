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
const dec = new TextDecoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encryptedPublicKeyPattern = /^[A-Za-z0-9_-]{300,800}$/;
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
function unb64u(value:string){return Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-value.length%4)%4)),c=>c.charCodeAt(0))}
async function open(keyHex:string,token:string,aadText:string){
 const p=token.split(".");if(p.length!==3||p[0]!=="v1")throw new Error("invalid_ciphertext");
 const raw=Uint8Array.from(keyHex.match(/.{2}/g)!,x=>parseInt(x,16));
 const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["decrypt"]);
 return dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64u(p[1]),additionalData:enc.encode(aadText),tagLength:128},key,unb64u(p[2])));
}
async function seal(keyHex:string,payload:unknown,aadText:string){
 const raw=Uint8Array.from(keyHex.match(/.{2}/g)!,x=>parseInt(x,16));
 const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["encrypt"]);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(aadText),tagLength:128},key,enc.encode(JSON.stringify(payload))));
 return "v1."+b64u(iv)+"."+b64u(data);
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const auth=req.headers.get("Authorization")||"";
 const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error:userError}=await userClient.auth.getUser();
 if(userError||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 const invitationId=body?.invitation_id;
 if(typeof invitationId!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(invitationId))return json({ok:false,error:"invalid_invitation_id"},400);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 if(body?.preview===true){
  const [{data:contactSurrogate,error:previewError},{data:payload,error:payloadError}]=await Promise.all([
   admin.rpc("inspect_pairwise_invitation_for_service_v1",{p_invitation_id:invitationId,p_redeemer_id:user.id}),
   admin.rpc("get_pairwise_invitation_payload_for_service_v1",{p_invitation_id:invitationId,p_redeemer_id:user.id})
  ]);
  if(previewError||payloadError||!payload||typeof payload!=="object"||
     typeof payload.creator_public_key_ciphertext!=="string"||
     !encryptedPublicKeyPattern.test(payload.creator_public_key_ciphertext))
    return json({ok:false,error:"invitation_preview_failed"},409);
  if(contactSurrogate!==null&&contactSurrogate!==undefined&&
    (typeof contactSurrogate!=="string"||!/^[0-9a-f]{16}$/.test(contactSurrogate)))
    return json({ok:false,error:"invalid_invitation_preview"},500);
  return json({ok:true,contact_surrogate:contactSurrogate||null,
    creator_public_key_ciphertext:payload.creator_public_key_ciphertext});
 }
 const {data:prepared,error:prepareError}=await admin.rpc("get_pairwise_invitation_payload_for_service_v1",{
  p_invitation_id:invitationId,p_redeemer_id:user.id
 });
 if(prepareError||!prepared||typeof prepared!=="object"||Array.isArray(prepared))
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);
 const invitationPayload=prepared;
 if(typeof invitationPayload.creator_public_key_ciphertext!=="string"||
    !encryptedPublicKeyPattern.test(invitationPayload.creator_public_key_ciphertext))
  return json({ok:false,error:"invalid_invitation_payload"},500);

 let key:string|null=null;
 let recipientSubscriptionId:string|null=null;
 const ownerSubscriptionCiphertext=invitationPayload.push_subscription_ciphertext??null;
 if(ownerSubscriptionCiphertext){
  try{
   const {data:keyValue,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
   if(keyError||typeof keyValue!=="string"||!/^[0-9a-f]{64}$/i.test(keyValue))return json({ok:false,error:"push_key_unavailable"},503);
   key=keyValue;
   recipientSubscriptionId=await open(key,ownerSubscriptionCiphertext,"voicelink:invitation-subscription:v1");
   if(!uuid.test(recipientSubscriptionId))throw new Error("invalid_subscription_id");
  }catch(error){console.error("invitation_push_bootstrap_failed",error);return json({ok:false,error:"invitation_push_bootstrap_failed"},500)}
 }

 const {data:rows,error}=await admin.rpc("redeem_pairwise_invitation_for_service_v2",{
  p_invitation_id:invitationId,p_redeemer_id:user.id
 });
 const row=Array.isArray(rows)?rows[0]:rows;
 if(error||!row||typeof row.contact_surrogate!=="string"||!/^[0-9a-f]{16}$/.test(row.contact_surrogate)||
    typeof row.redeemer_surrogate_for_owner!=="string"||!/^[0-9a-f]{16}$/.test(row.redeemer_surrogate_for_owner)||
    typeof row.local_is_canonical_a!=="boolean"||typeof row.pair_created!=="boolean")
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);

 let permissionCiphertext:string|null=null;
 if(key&&recipientSubscriptionId){
  try{
   const permission={v:1,purpose:"voicelink-push-permission",aud:"voicelink-render-push",
    allowed_sender_user_id:user.id,recipient_subscription_id:recipientSubscriptionId,
    sender_surrogate_for_recipient:row.redeemer_surrogate_for_owner};
   permissionCiphertext=await seal(key,permission,"voicelink:push-permission:v1");
  }catch(error){console.error("invitation_push_permission_seal_failed",error);return json({ok:false,error:"invitation_push_bootstrap_failed"},500)}
 }
 return json({ok:true,contact_surrogate:row.contact_surrogate,local_is_canonical_a:row.local_is_canonical_a,
  pair_created:row.pair_created,creator_public_key_ciphertext:invitationPayload.creator_public_key_ciphertext,
  permission_ciphertext:permissionCiphertext});
});
