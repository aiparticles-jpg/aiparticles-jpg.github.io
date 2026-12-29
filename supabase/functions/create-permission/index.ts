import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { signPairwisePushPermission } from "../_shared/push-permission.ts";
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const surrogate=/^[0-9a-f]{16}$/;
function decodeB64Url(value:string):Uint8Array{if(!/^[A-Za-z0-9_-]+$/.test(value))throw new Error("invalid_encoding");const normalized=value.replace(/-/g,"+").replace(/_/g,"/");const raw=atob(normalized+"=".repeat((4-normalized.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
function asArrayBuffer(value:Uint8Array):ArrayBuffer{const copy=new Uint8Array(value.length);copy.set(value);return copy.buffer;}
function pemBytes(value:string):ArrayBuffer{const body=value.replace(/-----BEGIN [^-]+-----/g,"").replace(/-----END [^-]+-----/g,"").replace(/\s/g,"");return asArrayBuffer(decodeB64Url(body.replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"")));}
const DOMAIN="voicelink:encrypted-push-target:v2:";
async function verifyTarget(token:unknown,ownerId:string):Promise<string|null>{
 if(typeof token!=="string"||!uuid.test(ownerId))return null;const parts=token.split(".");
 if(parts.length!==4||parts[0]!=="v2"||! /^[A-Za-z0-9_-]{16}$/.test(parts[1])||! /^[A-Za-z0-9_-]{70}$/.test(parts[2])||! /^[A-Za-z0-9_-]{86}$/.test(parts[3]))return null;
 const pem=Deno.env.get("PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY");if(!pem)return null;
 try{const sig=decodeB64Url(parts[3]);const key=await crypto.subtle.importKey("spki",pemBytes(pem),{name:"Ed25519"},false,["verify"]);const data=new TextEncoder().encode(DOMAIN+ownerId.toLowerCase()+":"+parts[1]+"."+parts[2]);const ok=await crypto.subtle.verify({name:"Ed25519"},key,asArrayBuffer(sig),asArrayBuffer(data));return ok?"v1."+parts[1]+"."+parts[2]:null;}catch{return null;}
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,auth=req.headers.get("Authorization")||"";
 const internal=auth==="Bearer "+service;let senderId:string;
 if(internal)senderId="";
 else{const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});const {data:{user},error}=await userClient.auth.getUser();if(error||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);senderId=user.id;}
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 if(body?.permission_name!=="push_permission"||!surrogate.test(body?.contact_surrogate)||
    (body.permission_recipient!==undefined&&!["caller","peer"].includes(body.permission_recipient))||
    (internal&&body.permission_recipient!=="caller")||(!internal&&body.permission_recipient==="caller"))return json({ok:false,error:"invalid_permission_request"},400);
 let encrypted:string|null=null;
 if(internal){if(typeof body.sender_user_id!=="string"||!uuid.test(body.sender_user_id)||typeof body.encrypted_push_target!=="string"||!/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}$/.test(body.encrypted_push_target))return json({ok:false,error:"invalid_internal_permission_request"},400);senderId=body.sender_user_id;encrypted=body.encrypted_push_target;}
 else{if(body.sender_user_id!==undefined||body.encrypted_push_target!==undefined)return json({ok:false,error:"invalid_permission_request"},400);encrypted=await verifyTarget(body.signed_encrypted_push_target,senderId);if(!encrypted)return json({ok:false,error:"invalid_signed_encrypted_push_target"},400);}
 const admin=createClient(url,service,{auth:{persistSession:false}});const {data:targets,error}=await admin.rpc("resolve_pairwise_push_permission_target_v1",{p_sender_id:senderId,p_contact_surrogate:body.contact_surrogate});
 if(error)return json({ok:false,error:"pairwise_permission_target_unavailable"},503);const target=Array.isArray(targets)?targets[0]:targets;if(!target)return json({ok:true,permission_ciphertext:null});
 if(!uuid.test(target.recipient_id)||!surrogate.test(target.sender_surrogate_for_recipient))return json({ok:false,error:"invalid_pairwise_permission_target"},503);
 const allowedSenderUserId=body.permission_recipient==="caller"?senderId:target.recipient_id;
 try{return json({ok:true,permission_ciphertext:await signPairwisePushPermission(encrypted,target.sender_surrogate_for_recipient,allowedSenderUserId)});}catch{return json({ok:false,error:"permission_creation_failed"},503);}
});
