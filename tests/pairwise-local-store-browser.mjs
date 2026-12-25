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
  const contactsBefore=await store.getLocalPairwiseContacts();
  const invitationsBefore=await store.listIssuedPairwiseInvitations();
  const db=await req(indexedDB.open("voicelink-local-pairwise-v2"));
  const expected=["invitations","meta","pairwise_call_history","pairwise_contacts","pairwise_conversation","pairwise_inbox_pending","pairwise_meta","pairwise_outbox","pairwise_pending_call_cancel","pairwise_quarantine","pairwise_sequence","pairwise_transport_sequence"];
  const names=[...db.objectStoreNames].sort();
  const tx=db.transaction(names,"readonly");
  const countRequests=names.map(name=>req(tx.objectStore(name).count()));
  const counts=await Promise.all(countRequests);
  const version=db.version;db.close();
  const pushUserId="11111111-1111-4111-8111-111111111111";
  const pushSubscriptionId="22222222-2222-4222-8222-222222222222";
  const signedEncryptedPushTarget="v2."+"A".repeat(16)+"."+"B".repeat(70)+"."+"C".repeat(86);
  const rotationKeys=await import("/js/pairwise-rotation-keys-v2.mjs?fresh-install-test=1");
  const creatorKeys=await rotationKeys.createPairwiseRsaKeyPair();
  const invitationPayloadCiphertext=await rotationKeys.encryptPairwiseInvitationPayload(
    "N".repeat(43),{creator_public_key:creatorKeys.publicKey}
  );
  await store.saveIssuedPairwiseInvitation("N".repeat(43),"Имя контакта",{
    publicKey:creatorKeys.publicKey,
    privateKey:creatorKeys.privateKey,
    invitationPayloadCiphertext
  });
  const creatorInvitation=(await store.listIssuedPairwiseInvitations()).find(item=>item.invitation_id==="N".repeat(43));
  const creatorKeyStored=creatorInvitation?.creator_private_key?.type==="private"&&
    creatorInvitation.creator_private_key.algorithm?.name==="RSA-OAEP"&&
    creatorInvitation.creator_public_key===creatorKeys.publicKey&&
    creatorInvitation.creator_public_key_ciphertext===invitationPayloadCiphertext;
  const signedPushTargetStore=await import("/js/pairwise-signed-encrypted-push-target-store.mjs?fresh-install-test=1");
  await signedPushTargetStore.setPairwiseSignedEncryptedPushTarget(pushUserId,pushSubscriptionId,signedEncryptedPushTarget);
  const signedEncryptedPushTargetRead=await signedPushTargetStore.getPairwiseSignedEncryptedPushTarget(pushUserId,pushSubscriptionId);
  const secret="N".repeat(43);
  const saved=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",shared_secret:secret,local_is_canonical_a:false});
  const queued=await store.enqueuePairwiseOutboxMessage(saved.contact_surrogate,"text",{text:"lifecycle body",message_id:"lifecycle-message"});
  const initialQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  let sendingFromPendingRejected=false;
  try{await store.markPairwiseOutboxSending(queued.id)}catch(error){sendingFromPendingRejected=/fully prepared/.test(error?.message||"")}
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
  await store.deletePairwiseOutboxMessage(queued.id);

  const client=await import("/js/pairwise-inbox-client-v2.mjs?fresh-install-test=1");
  const firstTarget="v2."+"E".repeat(16)+"."+"F".repeat(70)+"."+"G".repeat(86);
  const secondTarget="v2."+"H".repeat(16)+"."+"I".repeat(70)+"."+"J".repeat(86);
  const thirdTarget="v2."+"K".repeat(16)+"."+"L".repeat(70)+"."+"M".repeat(86);
  const submissions=[];
  let submitCount=0;
  let targetRequests=0;
  const supabase={
   rpc:async()=>({data:null,error:null}),
   functions:{invoke:async(name,options)=>{
    submissions.push({name,body:options.body});
    submitCount++;
    if(submitCount===1)return {data:null,error:{status:400,message:"definitive test rejection"}};
    if(submitCount===2)return {data:null,error:{status:500,message:"ambiguous test response"}};
    return {data:{ok:true,message_id:"server-retry-message",inbox_seq:"1",created_at:"2026-12-25T10:00:00.000Z"},error:null};
   }}
  };
  const retryContact=await store.getPairwiseContact(saved.contact_surrogate);
  const queuedForRetry=await client.queueAndSubmitPairwiseMessageV2(
   supabase,retryContact,"text",{text:"retry body",message_id:"retry-message"},"retry-dedupe"
  );
  const firstAttempt=await client.retryPairwiseOutboxMessagesV2(
   supabase,retryContact,async()=>{targetRequests++;return firstTarget},"T".repeat(30),()=>true
  );
  const afterDefinitiveReject=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const changedContact=await store.savePairwiseContact({
   contact_surrogate:saved.contact_surrogate,shared_secret:"M".repeat(43),local_is_canonical_a:false
  });
  const secondAttempt=await client.retryPairwiseOutboxMessagesV2(
   supabase,changedContact,async()=>{targetRequests++;return secondTarget},"T".repeat(30),()=>true
  );
  const afterAmbiguous=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const thirdAttempt=await client.retryPairwiseOutboxMessagesV2(
   supabase,changedContact,async()=>{targetRequests++;return thirdTarget},"T".repeat(30),()=>true
  );
  const afterSuccessfulRetry=await store.listPairwiseOutboxMessages(saved.contact_surrogate);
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
  const contactsAfter=await store.getLocalPairwiseContacts();
  const invitationsAfter=await store.listIssuedPairwiseInvitations();
  return {version,names,expected,counts,signedEncryptedPushTargetRead,contactsBefore:contactsBefore.length,invitationsBefore:invitationsBefore.length,
    saved:saved.contact_surrogate,invitationsWithContact:invitationsWithContact.length,savedInvitationName,creatorKeyStored,deleted,
    lifecycle:{initialStatus:initialQueue.status,initialBody:initialQueue.body.text,sendingFromPendingRejected,preparingStatus:preparing.status,preparedStatus:prepared.status,preparedBody:prepared.body.text,preparedHasPayload:!!prepared.payload,sendingStatus:sending.status,sendingBody:sendingQueue.body.text,sendingTarget:sendingQueue.signed_encrypted_push_target,rePreparingStatus:rePreparing.status,resetStatus:resetQueue.status,resetBody:resetQueue.body.text,resetHasPayload:!!resetQueue.payload,resetHasTarget:!!resetQueue.signed_encrypted_push_target,preparedAgainStatus:preparedAgain.status,sendingAgainStatus:sendingAgain.status,finalBody:finalLifecycleQueue.body.text,finalHasPayload:!!finalLifecycleQueue.payload,finalHasTarget:!!finalLifecycleQueue.signed_encrypted_push_target},
    retryLifecycle:{queued:queuedForRetry.queued,firstStatus:firstAttempt[0]?.status,afterRejectStatus:afterDefinitiveReject.status,afterRejectBody:afterDefinitiveReject.body.text,afterRejectHasPayload:!!afterDefinitiveReject.payload,afterRejectHasTarget:!!afterDefinitiveReject.signed_encrypted_push_target,sequenceAfterReject:afterDefinitiveReject.sequence,senderSeqAfterReject:afterDefinitiveReject.sender_seq,secondStatus:secondAttempt[0]?.status,afterAmbiguousStatus:afterAmbiguous.status,afterAmbiguousBody:afterAmbiguous.body.text,afterAmbiguousHasPayload:!!afterAmbiguous.payload,afterAmbiguousTarget:afterAmbiguous.signed_encrypted_push_target,thirdStatus:thirdAttempt[0]?.status,targetRequests,submissions:submissions.map(item=>({name:item.name,payload:item.body.payload.data,sender_seq:item.body.sender_seq,target:item.body.signed_encrypted_push_target})),queueAfterSuccess:afterSuccessfulRetry.length},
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
 assert.equal(result.creatorKeyStored,true,"creator RSA private key and encrypted public key must survive IndexedDB structured cloning");
 assert.deepEqual(result.lifecycle,{
  initialStatus:"pending",initialBody:"lifecycle body",sendingFromPendingRejected:true,
  preparingStatus:"preparing",preparedStatus:"preparing",preparedBody:"lifecycle body",preparedHasPayload:true,
  sendingStatus:"sending",sendingBody:"lifecycle body",sendingTarget:"v2."+"A".repeat(16)+"."+"B".repeat(70)+"."+"C".repeat(86),
  rePreparingStatus:"preparing",resetStatus:"preparing",resetBody:"lifecycle body",resetHasPayload:false,resetHasTarget:false,
  preparedAgainStatus:"preparing",sendingAgainStatus:"sending",finalBody:"lifecycle body",finalHasPayload:true,finalHasTarget:false
 },"Outbox must preserve plaintext while preparing, freeze the envelope only at sending, and rebuild after a definitive rejection");
 assert.equal(result.retryLifecycle.queued,true);
 assert.equal(result.retryLifecycle.firstStatus,"preparing");
 assert.equal(result.retryLifecycle.afterRejectStatus,"preparing");
 assert.equal(result.retryLifecycle.afterRejectBody,"retry body");
 assert.equal(result.retryLifecycle.afterRejectHasPayload,false);
 assert.equal(result.retryLifecycle.afterRejectHasTarget,false);
 assert.equal(result.retryLifecycle.sequenceAfterReject,"2");
 assert.ok(result.retryLifecycle.senderSeqAfterReject);
 assert.equal(result.retryLifecycle.secondStatus,"ambiguous");
 assert.equal(result.retryLifecycle.afterAmbiguousStatus,"sending");
 assert.equal(result.retryLifecycle.afterAmbiguousBody,"retry body");
 assert.equal(result.retryLifecycle.afterAmbiguousHasPayload,true);
 assert.equal(result.retryLifecycle.afterAmbiguousTarget,"v2."+"H".repeat(16)+"."+"I".repeat(70)+"."+"J".repeat(86));
 assert.equal(result.retryLifecycle.thirdStatus,"sent");
 assert.equal(result.retryLifecycle.targetRequests,2,"the ambiguous sending retry must not request or replace its frozen push target");
 assert.equal(result.retryLifecycle.submissions.length,3);
 assert.ok(result.retryLifecycle.submissions.every(item=>item.name==="submit-pairwise-message"));
 assert.notEqual(result.retryLifecycle.submissions[0].payload,result.retryLifecycle.submissions[1].payload,
  "a definitive rejection must re-encrypt from the latest key");
 assert.equal(result.retryLifecycle.submissions[0].sender_seq,result.retryLifecycle.submissions[1].sender_seq,
  "a definitive retry must preserve the reserved transport sequence");
 assert.equal(result.retryLifecycle.submissions[1].payload,result.retryLifecycle.submissions[2].payload,
  "an ambiguous retry must reuse the exact prepared envelope");
 assert.equal(result.retryLifecycle.submissions[1].sender_seq,result.retryLifecycle.submissions[2].sender_seq);
 assert.equal(result.retryLifecycle.submissions[1].target,result.retryLifecycle.submissions[2].target);
 assert.equal(result.retryLifecycle.submissions[0].target,"v2."+"E".repeat(16)+"."+"F".repeat(70)+"."+"G".repeat(86));
 assert.equal(result.retryLifecycle.submissions[1].target,"v2."+"H".repeat(16)+"."+"I".repeat(70)+"."+"J".repeat(86));
 assert.equal(result.retryLifecycle.queueAfterSuccess,0);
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
