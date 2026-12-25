import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { signPairwisePushPermission } from "../_shared/push-permission.ts";
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,surrogate=/^[0-9a-f]{16}$/;
function decodeB64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encoding");
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(normalized+"=".repeat((4-normalized.length%4)%4));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(value.length);
  copy.set(value);
  return copy.buffer;
}
function pemBytes(value: string): ArrayBuffer {
  const body=value.replace(/-----BEGIN [^-]+-----/g,"").replace(/-----END [^-]+-----/g,"").replace(/\s/g,"");
  return asArrayBuffer(decodeB64Url(body.replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"")));
}
const SIGNED_ENCRYPTED_PUSH_TARGET_DOMAIN="voicelink:encrypted-push-target:v2:";
async function extractVerifiedEncryptedPushTarget(token: unknown, ownerId: string): Promise<string|null> {
  if(typeof token!=="string"||!uuid.test(ownerId))return null;
  const parts=token.split(".");
  if(parts.length!==4||parts[0]!=="v2"||! /^[A-Za-z0-9_-]{16}$/.test(parts[1])||! /^[A-Za-z0-9_-]{70}$/.test(parts[2])||! /^[A-Za-z0-9_-]{86}$/.test(parts[3]))return null;
  const publicPem=Deno.env.get("PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY");
  if(!publicPem)return null;
  try {
    const signature=decodeB64Url(parts[3]);
    const key=await crypto.subtle.importKey("spki",pemBytes(publicPem),{name:"Ed25519"},false,["verify"]);
    const signed=new TextEncoder().encode(SIGNED_ENCRYPTED_PUSH_TARGET_DOMAIN+ownerId.toLowerCase()+":"+parts[1]+"."+parts[2]);
    const valid=await crypto.subtle.verify({name:"Ed25519"},key,asArrayBuffer(signature),asArrayBuffer(signed));
    return valid?"v1."+parts[1]+"."+parts[2]:null;
  } catch { return null; }
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const auth=req.headers.get("Authorization")||"",userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error:userError}=await userClient.auth.getUser();
 if(userError||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 const payloadKeys=body?.payload&&typeof body.payload==="object"&&!Array.isArray(body.payload)
  ?Object.keys(body.payload).sort().join(","):"";
 const validEnvelopeKeys=payloadKeys==="data,v"||payloadKeys==="data,rotation,v";
 if(!surrogate.test(body?.contact_surrogate)||typeof body?.sender_seq!=="string"||!/^(0|[1-9][0-9]{0,18})$/.test(body.sender_seq)||BigInt(body.sender_seq)>9223372036854775807n||
  !body?.payload||typeof body.payload!=="object"||Array.isArray(body.payload)||body.payload.v!==2||
  typeof body.payload.data!=="string"||!/^[A-Za-z0-9_-]{40,60000}$/.test(body.payload.data)||
  !validEnvelopeKeys||
  (payloadKeys==="data,rotation,v"&&(typeof body.payload.rotation!=="string"||!/^[A-Za-z0-9_-]{40,4096}$/.test(body.payload.rotation)))||
  typeof body.signed_encrypted_push_target!=="string")
  return json({ok:false,error:"invalid_pairwise_message"},400);
 const encryptedPushTarget=await extractVerifiedEncryptedPushTarget(body.signed_encrypted_push_target,user.id);
 if(!encryptedPushTarget)return json({ok:false,error:"invalid_signed_encrypted_push_target"},400);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 const {data:targetRows,error:targetError}=await admin.rpc("resolve_pairwise_push_permission_target_v1",{p_sender_id:user.id,p_contact_surrogate:body.contact_surrogate});
 const target=Array.isArray(targetRows)?targetRows[0]:targetRows;
 if(targetError&&targetError.code!=="P0002")return json({ok:false,error:"pairwise_push_target_unavailable"},503);
 let payload=body.payload;
 if(!target||!uuid.test(target.recipient_id)){
  const {data:rows,error}=await userClient.rpc("submit_pairwise_message_v1",{p_contact_surrogate:body.contact_surrogate,p_sender_seq:body.sender_seq,p_payload:payload});
  const row=Array.isArray(rows)?rows[0]:rows;
  if(error||!row)return json({ok:false,error:"pairwise_message_submit_failed"},409);
  return json({ok:true,message_id:String(row.message_id),inbox_seq:String(row.inbox_seq),created_at:row.created_at});
 }
 try{
  if(!surrogate.test(target.sender_surrogate_for_recipient))
   throw new Error("invalid_pairwise_push_surrogate");
  const permission=await signPairwisePushPermission(encryptedPushTarget,target.sender_surrogate_for_recipient,target.recipient_id);
  payload={...body.payload,push_permission_ciphertext:permission};
 }catch{
  return json({ok:false,error:"push_permission_issuance_failed"},503);
 }
 const {data:rows,error}=await userClient.rpc("submit_pairwise_message_v1",{p_contact_surrogate:body.contact_surrogate,p_sender_seq:body.sender_seq,p_payload:payload});
 const row=Array.isArray(rows)?rows[0]:rows;
 if(error||!row)return json({ok:false,error:"pairwise_message_submit_failed"},409);
 return json({ok:true,message_id:String(row.message_id),inbox_seq:String(row.inbox_seq),created_at:row.created_at});
});