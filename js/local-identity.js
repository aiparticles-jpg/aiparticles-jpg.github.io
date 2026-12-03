import { getContact } from "./local-store.js?v=27";
import { getSupabaseIdentity } from "./supabase-client.js?v=12";

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUserId(value){return typeof value==="string"&&UUID_RE.test(value)}

export async function getCurrentSignalingIdentity(){
 const identity=await getSupabaseIdentity();
 if(!isUserId(identity.user_id))throw new Error("Supabase Auth UUID is invalid.");
 return {user_id:identity.user_id.toLowerCase()};
}

export async function getPeerSignalingIdentity(id){
 if(!isUserId(id))throw new TypeError("A valid Supabase Auth user_id is required.");
 const contact=await getContact(id.toLowerCase());
 if(!contact)throw new Error("This contact is not saved on this device.");
 if(typeof contact.invitation_id!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id))
  throw new Error("У контакта отсутствует 256-битный ключ. Попросите собеседника повторно обменяться приглашениями.");
 return {user_id:contact.user_id,name:contact.name,invitation_id:contact.invitation_id,grant_id:contact.grant_id||contact.invitation_id};
}
