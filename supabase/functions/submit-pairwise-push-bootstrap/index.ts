import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const corsHeaders={"Access-Control-Allow-Origin":"https://aiparticles-jpg.github.io","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const enc=new TextEncoder(),uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,surrogate=/^[0-9a-f]{64}$/;
const b64u=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"");
async function seal(keyHex:string,plaintext:string,aadText:string){const raw=Uint8Array.from(keyHex.match(/.{2}/g)!,x=>parseInt(x,16));const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM"},false,["encrypt"]);const iv=crypto.getRandomValues(new Uint8Array(12));const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(aadText),tagLength:128},key,enc.encode(plaintext)));return "v1."+b64u(iv)+"."+b64u(data)}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const auth=req.headers.get("Authorization")||"",userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false}});
 const {data:{user},error:userError}=await userClient.auth.getUser();
 if(userError||!user||user.is_anonymous!==true)return json({ok:false,error:"anonymous_authentication_required"},401);
 let body:any;try{body=await req.json()}catch{return json({ok:false,error:"invalid_json"},400)}
 if(!surrogate.test(body?.contact_surrogate)||!surrogate.test(body?.conversation_context)||
   (typeof body?.sender_seq!=="string"||!/^[1-9][0-9]{0,19}$/.test(body.sender_seq))||
   !body?.payload||typeof body.payload!=="object"||body.payload.v!==2||
   typeof body.subscription_id!=="string"||!uuid.test(body.subscription_id))return json({ok:false,error:"invalid_push_bootstrap_message"},400);
 const admin=createClient(url,service,{auth:{persistSession:false}});
 const {data:key,error:keyError}=await admin.rpc("get_push_permission_key_for_service_v1");
 if(keyError||typeof key!=="string"||!/^[0-9a-f]{64}$/i.test(key))return json({ok:false,error:"push_key_unavailable"},503);
 const ciphertext=await seal(key,body.subscription_id,"voicelink:pairwise-message-subscription:v1");
 const {data:rows,error}=await admin.rpc("submit_pairwise_message_with_push_bootstrap_v1",{
  p_sender_id:user.id,p_contact_surrogate:body.contact_surrogate,p_conversation_context:body.conversation_context,
  p_sender_seq:body.sender_seq,p_payload:body.payload,p_push_bootstrap_ciphertext:ciphertext
 });
 const row=Array.isArray(rows)?rows[0]:rows;
 if(error||!row)return json({ok:false,error:"pairwise_push_bootstrap_submit_failed"},409);
 return json({ok:true,message_id:String(row.message_id),recipient_seq:String(row.recipient_seq),created_at:row.created_at});
});