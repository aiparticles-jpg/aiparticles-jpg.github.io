const PERMISSION_DOMAIN="voicelink:push-permission:v2:";
function decodeB64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encoding");
  const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(normalized+"=".repeat((4-normalized.length%4)%4));
  return Uint8Array.from(raw,ch=>ch.charCodeAt(0));
}
function encodeB64Url(value: Uint8Array): string {
  let binary=""; for(const byte of value) binary+=String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
}
function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy=new Uint8Array(value.length); copy.set(value); return copy.buffer;
}
function pemBytes(value: string): ArrayBuffer {
  const body=value.replace(/-----BEGIN [^-]+-----/g,"").replace(/-----END [^-]+-----/g,"").replace(/\s/g,"");
  return asArrayBuffer(decodeB64Url(body.replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"")));
}
export async function signPairwisePushPermission(encryptedPushTarget: string,senderSurrogateForRecipient: string,allowedSenderUserId: string): Promise<string> {
  if(!/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}$/.test(encryptedPushTarget) ||
     !/^[0-9a-f]{16}$/.test(senderSurrogateForRecipient) ||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(allowedSenderUserId)) throw new Error("invalid_push_permission_input");
  const privatePem=Deno.env.get("PUSH_PERMISSION_SIGNING_PRIVATE_KEY");
  if(!privatePem)throw new Error("push_permission_signing_not_configured");
  const payload={v:2,encrypted_push_target:encryptedPushTarget,sender_surrogate_for_recipient:senderSurrogateForRecipient};
  const encoded=JSON.stringify(payload);
  const key=await crypto.subtle.importKey("pkcs8",pemBytes(privatePem),{name:"Ed25519"},false,["sign"]);
  const signed=new TextEncoder().encode(PERMISSION_DOMAIN+allowedSenderUserId.toLowerCase()+":"+encoded);
  const signature=new Uint8Array(await crypto.subtle.sign({name:"Ed25519"},key,asArrayBuffer(signed)));
  return "v2.push_permission."+encodeB64Url(new TextEncoder().encode(encoded))+"."+encodeB64Url(signature);
}
