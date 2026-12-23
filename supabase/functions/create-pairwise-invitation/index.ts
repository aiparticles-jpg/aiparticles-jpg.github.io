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
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const publicKey = /^[A-Za-z0-9_-]{300,800}$/;
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok",{headers:corsHeaders});
  if (req.method !== "POST") return json({ok:false,error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user||user.is_anonymous!==true) return json({ok:false,error:"anonymous_authentication_required"},401);
  let body:any; try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
  const creatorPublicKey=body?.creator_public_key;
  if(typeof creatorPublicKey!=="string"||!publicKey.test(creatorPublicKey)) return json({ok:false,error:"invalid_creator_public_key"},400);
  const subscriptionId=body?.subscription_id ?? null;
  if(subscriptionId!==null&&(typeof subscriptionId!=="string"||!uuid.test(subscriptionId))) return json({ok:false,error:"invalid_subscription_id"},400);
  const admin=createClient(url,service,{auth:{persistSession:false}});
  let ciphertext=null;
  if(subscriptionId){
    const {data:key,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
    if(keyError||typeof key!=="string"||!/^[0-9a-f]{64}$/i.test(key)) return json({ok:false,error:"push_key_unavailable"},503);
    const keyBytes=Uint8Array.from(key.match(/.{2}/g)!,x=>parseInt(x,16));
    const cryptoKey=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["encrypt"]);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=new Uint8Array(await crypto.subtle.encrypt({
      name:"AES-GCM",iv,additionalData:new TextEncoder().encode("voicelink:invitation-subscription:v1"),tagLength:128
    },cryptoKey,new TextEncoder().encode(subscriptionId)));
    const b64u=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
    ciphertext="v1."+b64u(iv)+"."+b64u(encrypted);
  }
  const invitationPayload={creator_public_key:creatorPublicKey,...(ciphertext?{push_subscription_ciphertext:ciphertext}:{})};
  const {data:invitationId,error}=await admin.rpc("create_pairwise_invitation_with_payload_v1",{p_owner_id:user.id,p_invitation_payload:invitationPayload});
  if(error||typeof invitationId!=="string") return json({ok:false,error:"invitation_creation_failed"},500);
  return json({ok:true,invitation_id:invitationId});
});
