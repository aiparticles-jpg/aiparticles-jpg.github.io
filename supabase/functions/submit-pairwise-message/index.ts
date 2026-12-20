import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const corsHeaders={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const enc=new TextEncoder(),uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,surrogate=/^[0-9a-f]{64}$/;
const b64u=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
async function sealPermission(keyHex:string,payload:unknown,stableId:string){
 const keyBytes=Uint8Array.from(keyHex.match(/.{2}/g)!,byte=>parseInt(byte,16));
 const key=await crypto.subtle.importKey("raw",keyBytes,{name:"AES-GCM"},false,["encrypt"]);
 const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode("voicelink:push-permission-nonce:v1|"+stableId)));
 const iv=digest.slice(0,12);
 const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode("voicelink:push-permission:v1"),tagLength:128},key,enc.encode(JSON.stringify(payload))));
 return "v1."+b64u(iv)+"."+b64u(ciphertext);
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const auth=req.headers.get("Authorization")||"",userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error:userError}=await userClient.auth.getUser();
 if(userError||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 if(!surrogate.test(body?.contact_surrogate)||typeof body?.sender_seq!=="string"||!/^[1-9][0-9]{0,19}$/.test(body.sender_seq)||
  !body?.payload||typeof body.payload!=="object"||Array.isArray(body.payload)||body.payload.v!==2||typeof body.payload.data!=="string"||
  Object.keys(body.payload).sort().join(",")!=="data,v"||typeof body.subscription_id!=="string"||!uuid.test(body.subscription_id)||
  false)return json({ok:false,error:"invalid_pairwise_message"},400);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 const {data:targetRows,error:targetError}=await admin.rpc("resolve_pairwise_push_permission_target_v1",{
  p_sender_id:user.id,p_contact_surrogate:body.contact_surrogate
 });
 const target=Array.isArray(targetRows)?targetRows[0]:targetRows;
 if(targetError||!target||!uuid.test(target.recipient_id)||!/^[0-9a-f]{64}$/.test(target.sender_surrogate_for_recipient)) {
  return json({ok:false,error:"pairwise_push_target_unavailable"},409);
 }
 const {data:key,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
 if(keyError||typeof key!=="string"||!/^[0-9a-f]{64}$/i.test(key))return json({ok:false,error:"push_key_unavailable"},503);
 const permission={v:1,purpose:"voicelink-push-permission",aud:"voicelink-render-push",allowed_sender_user_id:target.recipient_id,
  recipient_subscription_id:body.subscription_id,sender_surrogate_for_recipient:target.sender_surrogate_for_recipient};
 const token=await sealPermission(key,permission,user.id+"|"+target.recipient_id+"|"+body.contact_surrogate+"|"+body.sender_seq+"|"+body.subscription_id+"|"+target.sender_surrogate_for_recipient);
 const payload={...body.payload,push_permission_ciphertext:token};
 const {data:rows,error}=await userClient.rpc("submit_pairwise_message_v1",{p_contact_surrogate:body.contact_surrogate,p_sender_seq:body.sender_seq,p_payload:payload});
 const row=Array.isArray(rows)?rows[0]:rows;
 if(error||!row)return json({ok:false,error:"pairwise_message_submit_failed"},409);
 return json({ok:true,message_id:String(row.message_id),recipient_seq:String(row.recipient_seq),created_at:row.created_at});
});