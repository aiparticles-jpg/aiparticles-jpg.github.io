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
const credentialPattern = /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$/;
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
  const {data:contactSurrogate,error:previewError}=await admin.rpc("inspect_pairwise_invitation_for_service_v1",{p_invitation_id:invitationId,p_redeemer_id:user.id});
  if(previewError)return json({ok:false,error:"invitation_preview_failed"},409);
  if(contactSurrogate!==null&&contactSurrogate!==undefined&&
    (typeof contactSurrogate!=="string"||!/^[0-9a-f]{16}$/.test(contactSurrogate)))return json({ok:false,error:"invalid_invitation_preview"},500);
  return json({ok:true,contact_surrogate:contactSurrogate||null});
 }
 const {data:prepared,error:prepareError}=await admin.rpc("get_pairwise_invitation_payload_for_service_v1",{
  p_invitation_id:invitationId,p_redeemer_id:user.id
 });
 if(prepareError||!prepared||typeof prepared!=="object"||Array.isArray(prepared))
  return json({ok:false,error:"invitation_invalid_or_already_used"},409);
 const invitationPayload=prepared.invitation_payload;
 if(!invitationPayload||typeof invitationPayload!=="object"||Array.isArray(invitationPayload))
  return json({ok:false,error:"invalid_invitation_payload"},500);

 const ownerCredential=invitationPayload.push_credential??null;
 if(ownerCredential!==null){
  if(typeof prepared.owner_id!=="string"||!/^[0-9a-f-]{36}$/i.test(prepared.owner_id))
   return json({ok:false,error:"invalid_invitation_payload"},500);

  let validationResponse:Response;
  try{
   validationResponse=await fetch("https://signal-backend-9tai.onrender.com/v2/validate-invitation-credential",{
    method:"POST",
    headers:{"Content-Type":"application/json",Authorization:auth},
    body:JSON.stringify({credential:ownerCredential,expected_owner_user_id:prepared.owner_id})
   });
  }catch{
   return json({ok:false,error:"invitation_credential_validation_unavailable"},503);
  }

  const validation=await validationResponse.json().catch(()=>({}));
  if(validationResponse.status===400){
   const {data:invalidated,error:invalidateError}=await admin.rpc("invalidate_pairwise_invitation_for_service_v1",{
    p_invitation_id:invitationId,
    p_redeemer_id:user.id,
    p_expected_owner_id:prepared.owner_id
   });
   if(invalidateError)return json({ok:false,error:"invitation_invalidation_failed"},500);
   return json({ok:false,error:"invalid_invitation_push_credential",invalidated:invalidated===true},409);
  }
  if(!validationResponse.ok||validation?.ok!==true)
   return json({ok:false,error:"invitation_credential_validation_unavailable"},503);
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
 if(ownerCredential){
  try{
   const response=await fetch("https://signal-backend-9tai.onrender.com/v2/permission",{
    method:"POST",
    headers:{"Content-Type":"application/json",Authorization:auth},
    body:JSON.stringify({owner_credential:ownerCredential,sender_surrogate_for_recipient:row.redeemer_surrogate_for_owner})
   });
   const result=await response.json().catch(()=>({}));
   if(response.ok&&result?.ok===true&&typeof result.permission==="string")
    permissionCiphertext=result.permission;
  }catch{
   // Contact redemption succeeds independently of optional push permission issuance.
  }
 }
 return json({ok:true,contact_surrogate:row.contact_surrogate,local_is_canonical_a:row.local_is_canonical_a,pair_created:row.pair_created,permission_ciphertext:permissionCiphertext});
});