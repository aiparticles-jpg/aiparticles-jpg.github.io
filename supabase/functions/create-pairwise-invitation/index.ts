import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
function decodeB64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encoding");
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(normalized+"=".repeat((4-normalized.length%4)%4));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function encodeB64Url(value: Uint8Array): string {
  let binary=""; for(const byte of value) binary+=String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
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
const CREDENTIAL_DOMAIN="voicelink:owner-push-credential:v2:";
const PERMISSION_DOMAIN="voicelink:push-permission:v2:";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function verifyEncryptedPushTarget(token: unknown, ownerId: string): Promise<boolean> {
  if(typeof token!=="string"||token.length>4096||!uuid.test(ownerId))return false;
  const parts=token.split(".");
  if(parts.length!==4||parts[0]!=="v2")return false;
  const publicPem=Deno.env.get("PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY");
  if(!publicPem)return false;
  try {
    const signature=decodeB64Url(parts[3]);
    const key=await crypto.subtle.importKey("spki",pemBytes(publicPem),{name:"Ed25519"},false,["verify"]);
    const signed=new TextEncoder().encode(CREDENTIAL_DOMAIN+ownerId.toLowerCase()+":"+parts[1]+"."+parts[2]);
    return await crypto.subtle.verify({name:"Ed25519"},key,asArrayBuffer(signature),asArrayBuffer(signed));
  } catch { return false; }
}
async function signPushPermission(payload: Record<string,unknown>): Promise<string> {
  const privatePem=Deno.env.get("PUSH_PERMISSION_SIGNING_PRIVATE_KEY");
  if(!privatePem)throw new Error("push_permission_signing_not_configured");
  const encoded=JSON.stringify(payload);
  const key=await crypto.subtle.importKey("pkcs8",pemBytes(privatePem),{name:"Ed25519"},false,["sign"]);
  const signature=new Uint8Array(await crypto.subtle.sign({name:"Ed25519"},key,asArrayBuffer(new TextEncoder().encode(PERMISSION_DOMAIN+encoded))));
  return "v2."+encodeB64Url(new TextEncoder().encode(encoded))+"."+encodeB64Url(signature);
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
 const invitationHash=body?.invitation_hash;
 if(typeof invitationHash!=="string"||!/^[0-9a-f]{64}$/.test(invitationHash))
  return json({ok:false,error:"invalid_invitation_hash"},400);
 const encryptedPushTarget=body?.encrypted_push_target??null;
 if(encryptedPushTarget!==null&&!await verifyEncryptedPushTarget(encryptedPushTarget,user.id))
  return json({ok:false,error:"invalid_encrypted_push_target"},400);
 const invitationPayload=encryptedPushTarget===null?{}:{encrypted_push_target:encryptedPushTarget};
 if(new TextEncoder().encode(JSON.stringify(invitationPayload)).length>384)
  return json({ok:false,error:"invitation_payload_too_large"},413);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 const {error}=await admin.rpc("create_pairwise_invitation_with_payload_v1",{
  p_owner_id:user.id,p_invitation_hash:invitationHash,p_invitation_payload:invitationPayload
 });
 if(error)return json({ok:false,error:"invitation_creation_failed"},500);
 return json({ok:true});
});