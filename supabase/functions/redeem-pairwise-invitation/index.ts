import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const surrogate=/^[0-9a-f]{16}$/;
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const auth=req.headers.get("Authorization")||"";
 const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error:userError}=await userClient.auth.getUser();
 if(userError||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 const admin=createClient(url,service,{auth:{persistSession:false}});
 if(body?.preview===true){
  const invitationHash=body?.invitation_hash;
  if(body?.invitation_id!==undefined||typeof invitationHash!=="string"||!/^[0-9a-f]{64}$/.test(invitationHash))
   return json({ok:false,error:"invalid_invitation_hash"},400);
  const {data:contactSurrogate,error:previewError}=await admin.rpc("inspect_pairwise_invitation_for_service_v1",{p_invitation_hash:invitationHash,p_redeemer_id:user.id});
  if(previewError){
   const message=String(previewError.message||"");
   if(message.includes("invitation_invalid_or_already_used"))
    return json({ok:false,error:"invitation_invalid_or_already_used"},409);
   if(message.includes("cannot_redeem_own_invitation"))
    return json({ok:false,error:"cannot_redeem_own_invitation"},409);
   return json({ok:false,error:"invitation_preview_failed"},409);
  }
  if(contactSurrogate!==null&&contactSurrogate!==undefined&&(typeof contactSurrogate!=="string"||!/^[0-9a-f]{16}$/.test(contactSurrogate)))
   return json({ok:false,error:"invalid_invitation_preview"},500);
  return json({ok:true,contact_surrogate:contactSurrogate||null});
 }
 const invitationHash=body?.invitation_hash;
 if(body?.invitation_id!==undefined||typeof invitationHash!=="string"||!/^[0-9a-f]{64}$/.test(invitationHash))
  return json({ok:false,error:"invalid_invitation_hash"},400);
 const {data:prepared,error:prepareError}=await admin.rpc("get_pairwise_invitation_payload_for_service_v1",{p_invitation_hash:invitationHash,p_redeemer_id:user.id});
 if(prepareError||!prepared||typeof prepared!=="object"||Array.isArray(prepared))
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);
 const invitationPayload=prepared.invitation_payload;
 if(!invitationPayload||typeof invitationPayload!=="object"||Array.isArray(invitationPayload)||
    typeof prepared.owner_id!=="string"||!uuid.test(prepared.owner_id)||
    typeof invitationPayload.creator_public_key!=="string"||! /^[A-Za-z0-9_-]{342}$/.test(invitationPayload.creator_public_key))
  return json({ok:false,error:"invalid_invitation_payload"},500);
 const encryptedPushTarget=invitationPayload.encrypted_push_target??null;
 if(encryptedPushTarget!==null&&(typeof encryptedPushTarget!=="string"||!/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}$/.test(encryptedPushTarget)))
  return json({ok:false,error:"invalid_invitation_payload"},500);
 const {data:rows,error}=await admin.rpc("redeem_pairwise_invitation_for_service_v2",{p_invitation_hash:invitationHash,p_redeemer_id:user.id});
 const row=Array.isArray(rows)?rows[0]:rows;
 if(error){
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);
 }
 if(!row||!surrogate.test(row.contact_surrogate)||!surrogate.test(row.redeemer_surrogate_for_owner)||row.owner_id!==prepared.owner_id||
    typeof row.local_is_canonical_a!=="boolean"||typeof row.pair_created!=="boolean")
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);
 const redeemedPayload=row.invitation_payload;
 if(!redeemedPayload||typeof redeemedPayload!=="object"||Array.isArray(redeemedPayload)||
    redeemedPayload.creator_public_key!==invitationPayload.creator_public_key)
  return json({ok:false,error:"invalid_invitation_payload"},500);
 let permissionCiphertext:string|null=null;
 if(row.pair_created&&encryptedPushTarget!==null){
  try{
   const permissionResponse=await fetch(url+"/functions/v1/create-permission",{method:"POST",headers:{"Authorization":"Bearer "+service,"apikey":anon,"Content-Type":"application/json"},body:JSON.stringify({permission_name:"push_permission",permission_recipient:"caller",contact_surrogate:row.contact_surrogate,encrypted_push_target:encryptedPushTarget,sender_user_id:user.id})});
   const permissionResult=await permissionResponse.json();
   if(permissionResponse.ok&&permissionResult?.ok===true&&typeof permissionResult.permission_ciphertext==="string")permissionCiphertext=permissionResult.permission_ciphertext;
  }catch{}
 }
 return json({ok:true,contact_surrogate:row.contact_surrogate,local_is_canonical_a:row.local_is_canonical_a,pair_created:row.pair_created,permission_ciphertext:permissionCiphertext,creator_public_key:redeemedPayload.creator_public_key});
});