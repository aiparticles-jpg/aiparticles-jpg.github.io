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
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok",{headers:corsHeaders});
  if (req.method !== "POST") return json({ok:false,error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user||user.is_anonymous!==true) return json({ok:false,error:"anonymous_authentication_required"},401);
  let body:any; try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
  const pushCredential=body?.push_credential ?? null;
  if(pushCredential!==null&&(typeof pushCredential!=="string"||!credentialPattern.test(pushCredential))) return json({ok:false,error:"invalid_push_credential"},400);
  if(pushCredential){
    try{
      const verification=await fetch("https://signal-backend-9tai.onrender.com/v2/validate-owner-credential",{
        method:"POST",
        headers:{"Content-Type":"application/json",Authorization:auth},
        body:JSON.stringify({credential:pushCredential})
      });
      const result=await verification.json().catch(()=>({}));
      if(!verification.ok||result?.ok!==true){
        const status=verification.status===400?400:verification.status===401?401:503;
        return json({ok:false,error:verification.status===400?"invalid_push_credential":"push_credential_validation_unavailable"},status);
      }
    }catch{
      return json({ok:false,error:"push_credential_validation_unavailable"},503);
    }
  }
  const admin=createClient(url,service,{auth:{persistSession:false}});
  const invitationPayload=pushCredential?{push_credential:pushCredential}:{};
  const {data:invitationId,error}=await admin.rpc("create_pairwise_invitation_with_payload_v1",{p_owner_id:user.id,p_invitation_payload:invitationPayload});
  if(error||typeof invitationId!=="string") return json({ok:false,error:"invitation_creation_failed"},500);
  return json({ok:true,invitation_id:invitationId});
});