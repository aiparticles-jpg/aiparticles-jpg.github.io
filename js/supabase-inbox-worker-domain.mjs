/** Resolve local key material and decrypt an Inbox row without returning secrets. */
export async function decryptSupabaseInboxWithLocalKeys(record,{getContact,listIssuedInvitations,decrypt,fingerprint}={}) {
 if(typeof getContact!=="function"||typeof listIssuedInvitations!=="function"||typeof decrypt!=="function")throw new TypeError("Inbox key lookup dependencies are required.");
 const contact=await getContact(record?.sender_id);
 if(contact){
  const candidates=[["pending_secret",contact.pending_secret],["invitation_id",contact.invitation_id],["previous_secret",contact.previous_secret],...(Array.isArray(contact.historical_secrets)?contact.historical_secrets.map((item,index)=>["historical_secret_"+index,item?.secret]):[])].filter(([,secret])=>typeof secret==="string"&&!!secret);
  const keyFingerprints=[];let lastError=null;
  for(const [slot,secret] of candidates){
   if(typeof fingerprint==="function"){try{keyFingerprints.push({slot,fingerprint:await fingerprint(secret,record)})}catch(error){keyFingerprints.push({slot,fingerprint_error:String(error?.name||"unknown")})}}
   try{return {contactFound:true,message:await decrypt(record,secret),matchedKeySlot:slot,keyFingerprints,candidateCount:candidates.length}}
   catch(error){lastError=error;if(error?.name!=="OperationError")throw error}
  }
  return {contactFound:true,message:null,matchedKeySlot:null,keyFingerprints,candidateCount:candidates.length,failure:candidates.length?"aes_gcm_decrypt_failed":"no_shared_key",lastError:lastError?{name:String(lastError.name||"Error"),message:String(lastError.message||lastError).slice(0,180)}:null};
 }
 const issued=await listIssuedInvitations();let attempts=0,failures=0;
 for(const invitation of issued){if(!invitation||invitation.revoked||typeof invitation.secret!=="string")continue;attempts++;
  try{const message=await decrypt(record,invitation.secret);if(message?.type==="contact_accept"&&message?.seq==="1"&&message?.body&&typeof message.body==="object"&&message.body.invitation_id===invitation.id)return {contactFound:false,message,invitationId:invitation.id,invitationAttempts:attempts,invitationAuthFailures:failures}}
  catch(error){if(error?.name==="OperationError"){failures++;continue}throw error}
 }
 return {contactFound:false,message:null,invitationAttempts:attempts,invitationAuthFailures:failures,failure:"unknown_contact_or_invitation"};
}
