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
const invitationIdPattern = /^[A-Za-z0-9_-]{43}$/;
const encryptedPublicKeyPattern = /^[A-Za-z0-9_-]{300,800}$/;
const enc = new TextEncoder();
const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
async function seal(keyHex: string, plaintext: string, aadText: string) {
  const keyBytes = Uint8Array.from(keyHex.match(/.{2}/g)!, x => parseInt(x,16));
  const key = await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(aadText),tagLength:128},key,enc.encode(plaintext)));
  return "v1."+b64u(iv)+"."+b64u(encrypted);
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok",{headers:corsHeaders});
  if (req.method !== "POST") return json({ok:false,error:"method_not_allowed"},405);
  const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user||user.is_anonymous!==true) return json({ok:false,error:"anonymous_authentication_required"},401);
  let body:any; try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
  const invitationId=body?.invitation_id;
  const creatorPublicKeyCiphertext=body?.creator_public_key_ciphertext;
  if(typeof invitationId!=="string"||!invitationIdPattern.test(invitationId)||
     typeof creatorPublicKeyCiphertext!=="string"||!encryptedPublicKeyPattern.test(creatorPublicKeyCiphertext))
    return json({ok:false,error:"invalid_invitation_payload"},400);
  const subscriptionId=body?.subscription_id ?? null;
  if(subscriptionId!==null&&(typeof subscriptionId!=="string"||!uuid.test(subscriptionId))) return json({ok:false,error:"invalid_subscription_id"},400);
  const admin=createClient(url,service,{auth:{persistSession:false}});
  let pushCiphertext=null;
  if(subscriptionId){
    const {data:key,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
    if(keyError||typeof key!=="string"||!/^[0-9a-f]{64}$/i.test(key)) return json({ok:false,error:"push_key_unavailable"},503);
    pushCiphertext=await seal(key,subscriptionId,"voicelink:invitation-subscription:v1");
  }
  const invitationPayload={
    creator_public_key_ciphertext:creatorPublicKeyCiphertext,
    ...(pushCiphertext?{push_subscription_ciphertext:pushCiphertext}:{})
  };
  const {data:created,error}=await admin.rpc("create_pairwise_invitation_with_payload_v2",{
    p_owner_id:user.id,p_invitation_id:invitationId,p_invitation_payload:invitationPayload
  });
  if(error||created!==true) return json({ok:false,error:"invitation_creation_failed"},500);
  return json({ok:true,invitation_id:invitationId});
});
