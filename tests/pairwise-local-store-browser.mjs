import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl=process.env.VOICELINK_BASE_URL||"http://127.0.0.1:4173/";
const browser=await chromium.launch({headless:true,args:["--ignore-certificate-errors"]});
try{
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 await page.goto(new URL("tests/pairwise-local-store-harness.html",baseUrl).href);
 const result=await page.evaluate(async()=>{
  const req=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const store=await import("/js/local-store.js?fresh-install-test=1");
  const contactsBefore=await store.listPairwiseContacts();
  const invitationsBefore=await store.listIssuedPairwiseInvitations();
  const db=await req(indexedDB.open("voicelink-local-pairwise-v2"));
  const expected=["invitations","meta","pairwise_call_history","pairwise_contacts","pairwise_conversation","pairwise_inbox_pending","pairwise_meta","pairwise_outbox","pairwise_pending_call_cancel","pairwise_quarantine","pairwise_sequence","pairwise_transport_sequence"];
  const names=[...db.objectStoreNames].sort();
  const tx=db.transaction(names,"readonly");
  const countRequests=names.map(name=>req(tx.objectStore(name).count()));
  const counts=await Promise.all(countRequests);
  const version=db.version;db.close();
  const pushUserId="11111111-1111-4111-8111-111111111111";
  const signedEncryptedPushTarget="v2."+"A".repeat(16)+"."+"B".repeat(70)+"."+"C".repeat(86);
  const signedPushTargetStore=await import("/js/pairwise-signed-encrypted-push-target-store.mjs?fresh-install-test=1");
  await signedPushTargetStore.setPairwiseSignedEncryptedPushTarget(pushUserId,signedEncryptedPushTarget);
  const signedEncryptedPushTargetRead=await signedPushTargetStore.getPairwiseSignedEncryptedPushTarget(pushUserId);
  const secret="N".repeat(43);
  const saved=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",shared_secret:secret});
  const queued=await store.enqueuePairwiseOutboxMessage(saved.contact_surrogate,"text",{text:"lifecycle body",message_id:"lifecycle-message"});
  const initialQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  let sendingFromPendingRejected=false;
  try{await store.markPairwiseOutboxSending(queued.id)}catch(error){sendingFromPendingRejected=/preparing/.test(error?.message||"")}
  const preparing=await store.markPairwiseOutboxPreparing(queued.id);
  const prepared=await store.savePairwiseOutboxEnvelope(queued.id,{v:2,data:"A".repeat(64)});
  const preparedQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const pushTarget="v2."+"A".repeat(16)+"."+"B".repeat(70)+"."+"C".repeat(86);
  const sending=await store.markPairwiseOutboxSending(queued.id,pushTarget);
  const sendingQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const rePreparing=await store.markPairwiseOutboxPreparing(queued.id);
  const resetQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const preparedAgain=await store.savePairwiseOutboxEnvelope(queued.id,{v:2,data:"D".repeat(64)});
  const sendingAgain=await store.markPairwiseOutboxSending(queued.id,null);
  const finalLifecycleQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  await store.saveIssuedPairwiseInvitation(secret,"Имя контакта");
  await store.saveIssuedPairwiseInvitation(secret);
  const invitationsWithContact=await store.listIssuedPairwiseInvitations();
  const savedInvitationName=invitationsWithContact[0]?.local_contact_name||"";
  const ownInvitationUrl="https://voicelink.example/#contact=matching-invitation";
  await store.saveMyInvitation(ownInvitationUrl);
  const deleted=await store.deletePairwiseContact(saved.contact_surrogate,secret,ownInvitationUrl);
  const firstDeletionOperations=await store.listPairwiseContactDeletionOperations();
  let readdRejected=false;
  try{
   await store.savePairwiseContact({contact_surrogate:saved.contact_surrogate,shared_secret:secret,display_name:"Re-added"});
  }catch(error){readdRejected=error?.message==="pairwise_contact_deletion_pending"}
  const ownInvitationAfter=await store.getMyInvitation();
  const secondSecret="M".repeat(43);
  const second=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Другой контакт",shared_secret:secondSecret});
  const currentOwnInvitationUrl="https://voicelink.example/#contact=unrelated-invitation";
  await store.saveMyInvitation(currentOwnInvitationUrl);
  await store.saveIssuedPairwiseInvitation(secondSecret);
  const deletedSecond=await store.deletePairwiseContact(second.contact_surrogate,secondSecret,ownInvitationUrl);
  const allDeletionOperations=await store.listPairwiseContactDeletionOperations();
  const ownInvitationAfterMismatch=await store.getMyInvitation();
  const contactsAfter=await store.listPairwiseContacts();
  const invitationsAfter=await store.listIssuedPairwiseInvitations();
  return {version,names,expected,counts,signedEncryptedPushTargetRead,contactsBefore:contactsBefore.length,invitationsBefore:invitationsBefore.length,
    saved:saved.contact_surrogate,invitationsWithContact:invitationsWithContact.length,savedInvitationName,deleted,\n    lifecycle:{initialStatus:initialQueue.status,initialBody:initialQueue.body.text,sendingFromPendingRejected,preparingStatus:preparing.status,preparedStatus:prepared.status,preparedBody:prepared.body.text,preparedHasPayload:!!prepared.payload,sendingStatus:sending.status,sendingBody:sendingQueue.body.text,sendingTarget:sendingQueue.signed_encrypted_push_target,rePreparingStatus:rePreparing.status,resetStatus:resetQueue.status,resetBody:resetQueue.body.text,resetHasPayload:!!resetQueue.payload,resetHasTarget:!!resetQueue.signed_encrypted_push_target,preparedAgainStatus:preparedAgain.status,sendingAgainStatus:sendingAgain.status,finalBody:finalLifecycleQueue.body.text,finalHasPayload:!!finalLifecycleQueue.payload,finalHasTarget:!!finalLifecycleQueue.signed_encrypted_push_target},
    ownInvitationAfter,deletedSecond,ownInvitationAfterMismatch,
    firstDeletionOperations,allDeletionOperations,readdRejected,
    contactsAfter:contactsAfter.length,invitationsAfter:invitationsAfter.length};
 });
 assert.equal(result.version,1);
 assert.match(result.signedEncryptedPushTargetRead,/^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/);
 assert.deepEqual(result.names,result.expected);
 assert.ok(result.counts.every(count=>count===0),"fresh database must not contain migrated records");
 assert.equal(result.contactsBefore,0);
 assert.equal(result.invitationsBefore,0);
 assert.equal(result.saved,"0123456789abcdef");
 assert.equal(result.invitationsWithContact,1);
 assert.equal(result.savedInvitationName,"Имя контакта","saving the issued secret again must preserve its local contact name");
 assert.deepEqual(result.lifecycle,{
  initialStatus:"pending",initialBody:"lifecycle body",sendingFromPendingRejected:true,
  preparingStatus:"preparing",preparedStatus:"preparing",preparedBody:"lifecycle body",preparedHasPayload:true,
  sendingStatus:"sending",sendingBody:"lifecycle body",sendingTarget:"v2."+"A".repeat(16)+"."+"B".repeat(70)+"."+"C".repeat(86),
  rePreparingStatus:"preparing",resetStatus:"preparing",resetBody:"lifecycle body",resetHasPayload:false,resetHasTarget:false,
  preparedAgainStatus:"preparing",sendingAgainStatus:"sending",finalBody:"lifecycle body",finalHasPayload:true,finalHasTarget:false
 },"Outbox must preserve plaintext while preparing, freeze the envelope only at sending, and rebuild after a definitive rejection");
 assert.equal(result.deleted,true);
 assert.equal(result.firstDeletionOperations.length,1);
 assert.equal(result.readdRejected,true,"a pending server deletion must prevent recreating the same surrogate locally");
 assert.deepEqual(
  {operation:result.firstDeletionOperations[0].operation,status:result.firstDeletionOperations[0].status,
   contact_surrogate:result.firstDeletionOperations[0].contact_surrogate},
  {operation:"delete_contact",status:"pending",contact_surrogate:"0123456789abcdef"},
  "local cleanup must atomically preserve a typed server-deletion operation"
 );
 assert.equal(result.allDeletionOperations.length,2,"each deleted pair must have its own queued server operation");
 assert.equal(result.contactsAfter,0,"contact deletion must erase the local contact record");
 assert.equal(result.invitationsAfter,0,"contact deletion must erase its retained invitation secret");
 assert.equal(result.ownInvitationAfter,"","deletion must clear a matching own invitation URL");
 assert.equal(result.deletedSecond,true);
 assert.equal(result.ownInvitationAfterMismatch,"https://voicelink.example/#contact=unrelated-invitation",
  "deletion must preserve a different current own invitation");
 console.log("fresh pairwise v2 database starts empty and contact deletion erases its invitation secret");
 await context.close();
}finally{await browser.close();}
