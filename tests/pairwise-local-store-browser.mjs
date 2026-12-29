import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl=process.env.VOICELINK_BASE_URL||"http://127.0.0.1:4173/";
const browser=await chromium.launch({headless:true,args:["--ignore-certificate-errors"]});
try{
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 await page.goto(new URL("tests/pairwise-local-store-harness.html",baseUrl).href);
 let result;
 try { result=await page.evaluate(async()=>{
  window.__pairwiseStoreTestStage="import local store";
  const req=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const store=await import("/js/local-store.js?fresh-install-test=1");
  window.__pairwiseStoreTestStage="get contacts";
  const contactsBefore=await store.getLocalPairwiseContacts();
  window.__pairwiseStoreTestStage="get invitations";
  const invitationsBefore=await store.listIssuedPairwiseInvitations();
  window.__pairwiseStoreTestStage="open inspection database";
  const db=await req(indexedDB.open("voicelink-local-pairwise-v2", 2));
  const expected=["invitations","meta","pairwise_call_history","pairwise_contacts","pairwise_conversation","pairwise_inbox_pending","pairwise_meta","pairwise_outbox","pairwise_pending_call_cancel","pairwise_sequence","pairwise_transport_sequence"];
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
  await store.saveIssuedPairwiseInvitation("N".repeat(43),"Имя контакта",{
    compactPublicKey:creatorKeys.compactPublicKey,
    privateKey:creatorKeys.privateKey
  });
  const creatorInvitation=(await store.listIssuedPairwiseInvitations()).find(item=>item.invitation_id==="N".repeat(43));
  const creatorKeyStored=creatorInvitation?.creator_private_key?.type==="private"&&
    creatorInvitation.creator_private_key.algorithm?.name==="RSA-OAEP"&&
    creatorInvitation.creator_public_key===creatorKeys.compactPublicKey&&
    creatorInvitation.creator_public_key_ciphertext===undefined;
  const deletedCreatorInvitation=await store.deleteIssuedPairwiseInvitation("N".repeat(43));
  const creatorInvitationAfterDelete=(await store.listIssuedPairwiseInvitations())
    .some(item=>item.invitation_id==="N".repeat(43));
  const signedPushTargetStore=await import("/js/pairwise-signed-encrypted-push-target-store.mjs?fresh-install-test=1");
  await signedPushTargetStore.setPairwiseSignedEncryptedPushTarget(pushUserId,pushSubscriptionId,signedEncryptedPushTarget);
  const signedEncryptedPushTargetRead=await signedPushTargetStore.getPairwiseSignedEncryptedPushTarget(pushUserId,pushSubscriptionId);
  const secret="N".repeat(43);
  const generatedOne=await store.savePairwiseContact({contact_surrogate:"1000000000000001",current_outgoing_secret:"1".repeat(43)},{generateDisplayNameIfEmpty:true});
  const generatedTwo=await store.savePairwiseContact({contact_surrogate:"1000000000000002",current_outgoing_secret:"2".repeat(43)},{generateDisplayNameIfEmpty:true});
  const generatedConcurrent=await Promise.all([
    store.savePairwiseContact({contact_surrogate:"1000000000000003",current_outgoing_secret:"3".repeat(43)},{generateDisplayNameIfEmpty:true}),
    store.savePairwiseContact({contact_surrogate:"1000000000000004",current_outgoing_secret:"4".repeat(43)},{generateDisplayNameIfEmpty:true})
  ]);
  const generatedNames=[generatedOne.display_name,generatedTwo.display_name,...generatedConcurrent.map(item=>item.display_name)];
  const customName=await store.savePairwiseContact({contact_surrogate:"1000000000000005",display_name:"Без имени 10",current_outgoing_secret:"5".repeat(43)});
  const afterCustom=await store.savePairwiseContact({contact_surrogate:"1000000000000006",current_outgoing_secret:"6".repeat(43)},{generateDisplayNameIfEmpty:true});
  // Simulate a pre-counter/manual contact occupying the next candidate.
  const dbForOccupiedName=await req(indexedDB.open("voicelink-local-pairwise-v2", 2));
  const occupiedTx=dbForOccupiedName.transaction("pairwise_contacts","readwrite");
  occupiedTx.objectStore("pairwise_contacts").put({contact_surrogate:"1000000000000007",display_name:"Без имени 12"});
  await new Promise((resolve,reject)=>{occupiedTx.oncomplete=resolve;occupiedTx.onerror=()=>reject(occupiedTx.error);occupiedTx.onabort=()=>reject(occupiedTx.error)});
  dbForOccupiedName.close();
  const afterOccupied=await store.savePairwiseContact({contact_surrogate:"1000000000000008",current_outgoing_secret:"8".repeat(43)},{generateDisplayNameIfEmpty:true});
  const generatedOneDeleted=await store.deletePairwiseContact(generatedOne.contact_surrogate);
  const afterGeneratedDelete=await store.savePairwiseContact({contact_surrogate:"1000000000000009",current_outgoing_secret:"9".repeat(43)},{generateDisplayNameIfEmpty:true});
  const dbForGeneratedCleanup=await req(indexedDB.open("voicelink-local-pairwise-v2", 2));
  const cleanupTx=dbForGeneratedCleanup.transaction(["pairwise_contacts","pairwise_outbox"],"readwrite");
  for(const id of ["1000000000000001","1000000000000002","1000000000000003","1000000000000004","1000000000000005","1000000000000006","1000000000000007","1000000000000008","1000000000000009"])cleanupTx.objectStore("pairwise_contacts").delete(id);
  cleanupTx.objectStore("pairwise_outbox").delete("contact-delete:1000000000000001");
  await new Promise((resolve,reject)=>{cleanupTx.oncomplete=resolve;cleanupTx.onerror=()=>reject(cleanupTx.error);cleanupTx.onabort=()=>reject(cleanupTx.error)});
  dbForGeneratedCleanup.close();
  const invitationFingerprint=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret))),byte=>byte.toString(16).padStart(2,"0")).join("");
  const saved=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",current_outgoing_secret:secret,invitation_hashes:[invitationFingerprint],local_is_canonical_a:false});
  await store.savePairwiseContact({contact_surrogate:saved.contact_surrogate,invitation_hashes:["f".repeat(64),invitationFingerprint]});
  const multipleFingerprints=(await store.getPairwiseContact(saved.contact_surrogate)).invitation_hashes;
  const queued=await store.enqueuePairwiseOutboxMessage(saved.contact_surrogate,"text",{text:"lifecycle body",message_id:"lifecycle-message"});
  const initialQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  let sendingFromPendingRejected=false;
  try{await store.markPairwiseOutboxSending(queued.id)}catch(error){sendingFromPendingRejected=/fully prepared/.test(error?.message||"")}
  const preparing=await store.markPairwiseOutboxPreparing(queued.id);
  const prepared=await store.savePairwiseOutboxEnvelope(queued.id,{v:3,items:[{type:"text",v:1,data:"A".repeat(64)}]});
  const preparedQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const sending=await store.markPairwiseOutboxSending(queued.id);
  const sendingQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const rePreparing=await store.markPairwiseOutboxPreparing(queued.id);
  const resetQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const preparedAgain=await store.savePairwiseOutboxEnvelope(queued.id,{v:3,items:[{type:"text",v:1,data:"D".repeat(64)}]});
  const sendingAgain=await store.markPairwiseOutboxSending(queued.id);
  const finalLifecycleQueue=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  await store.deletePairwiseOutboxMessage(queued.id);

  const client=await import("/js/pairwise-inbox-client-v2.mjs?fresh-install-test=1");
  const firstTarget="v2."+"E".repeat(16)+"."+"F".repeat(70)+"."+"G".repeat(86);
  const secondTarget="v2."+"H".repeat(16)+"."+"I".repeat(70)+"."+"J".repeat(86);
  const thirdTarget="v2."+"K".repeat(16)+"."+"L".repeat(70)+"."+"M".repeat(86);
  const submissions=[];
  const permissionCiphertexts=["v2.push_permission."+"P".repeat(40)+"."+"Q".repeat(86),"v2.push_permission."+"R".repeat(40)+"."+"S".repeat(86)];
  let submitCount=0;
  let permissionCount=0;
  let targetRequests=0;
  const supabase={
   rpc:async(name,args)=>{
    submissions.push({name,args});
    submitCount++;
    if(submitCount===1)return {data:null,error:{status:400,message:"definitive test rejection"}};
    if(submitCount===2)return {data:null,error:{status:500,message:"ambiguous test response"}};
    return {data:{message_id:"server-retry-message",inbox_seq:"1",created_at:"2026-12-25T10:00:00.000Z"},error:null};
   },
   functions:{invoke:async(name,options)=>{
    if(name!=="create-permission"||options.body.permission_name!=="push_permission")throw new Error("unexpected permission creation request");
    permissionCount++;
    return {data:{ok:true,permission_ciphertext:permissionCiphertexts[permissionCount-1]},error:null};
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
   contact_surrogate:saved.contact_surrogate,current_outgoing_secret:"M".repeat(43),local_is_canonical_a:false
  });
  const invitationFingerprintPreserved=changedContact.invitation_hashes.includes(invitationFingerprint)&&multipleFingerprints.length===2;
  const secondAttempt=await client.retryPairwiseOutboxMessagesV2(
   supabase,changedContact,async()=>{targetRequests++;return secondTarget},"T".repeat(30),()=>true
  );
  const afterAmbiguous=(await store.listPairwiseOutboxMessages(saved.contact_surrogate))[0];
  const thirdAttempt=await client.retryPairwiseOutboxMessagesV2(
   supabase,changedContact,async()=>{targetRequests++;return thirdTarget},"T".repeat(30),()=>true
  );
  const afterSuccessfulRetry=await store.listPairwiseOutboxMessages(saved.contact_surrogate);

  // A directional rotation is prepared with the pending Outbox head, and an
  // ambiguous submit must retry the exact persisted envelope and sender_seq.
  const rotationEnvelope=await import("/js/pairwise-rotation-envelope-v2.mjs?fresh-install-test=1");
  const previousSymmetricKey="A".repeat(43);
  const rotationLocal=await rotationKeys.createPairwiseRsaKeyPair();
  const rotationPeer=await rotationKeys.createPairwiseRsaKeyPair();
  const rotationContact=await store.savePairwiseContact({
    contact_surrogate:"abcdef0123456789",display_name:"Rotation test",
    current_outgoing_secret:previousSymmetricKey,
    peer_proposed_keys:[previousSymmetricKey],local_is_canonical_a:true,
    own_rsa_public_key:rotationLocal.publicKey,own_rsa_private_key:rotationLocal.privateKey,
    own_rsa_private_keys:[{public_key:rotationLocal.publicKey,private_key:rotationLocal.privateKey}],
    peer_rsa_public_key:rotationPeer.publicKey,outgoing_rotation_required:true
  });
  const rotationQueued=await client.queueAndSubmitPairwiseMessageV2(
    {rpc:async()=>({data:null,error:null})},rotationContact,"text",
    {text:"rotation body",message_id:"rotation-message"},"rotation-dedupe"
  );
  const rotationSubmissions=[];
  let rotationSubmitCount=0;
  const rotationSupabase={rpc:async(name,args)=>{
    rotationSubmissions.push({name,args});
    rotationSubmitCount++;
    if(rotationSubmitCount===1)throw new TypeError("Failed to fetch");
    return {data:{message_id:"rotation-server-message",inbox_seq:"31",
      created_at:"2026-12-25T10:30:00.000Z"},error:null};
  }};
  const rotationFirst=await client.retryPairwiseOutboxMessagesV2(
    rotationSupabase,rotationContact,null,null,()=>true
  );
  const rotationPending=(await store.listPairwiseOutboxMessages(rotationContact.contact_surrogate))[0];
  if(!rotationPending?.payload)throw new Error("Pairwise v3 rotation was not prepared: "+JSON.stringify({rotationFirst,rotationPending}));
  const rotationEnvelopeStored=rotationPending.payload;
  const rotationSenderSeq=rotationPending.sender_seq;
  const rotationSecond=await client.retryPairwiseOutboxMessagesV2(
    rotationSupabase,rotationContact,null,null,()=>true
  );
  const rotationContactAfterAck=await store.getPairwiseContact(rotationContact.contact_surrogate);
  const openedRotationHeader=await rotationEnvelope.decryptPairwiseRotationHeaderV3({
    symmetricKey:previousSymmetricKey,localIsCanonicalA:false,senderSeq:rotationSenderSeq,
    item:rotationEnvelopeStored.items[0]
  });
  const openedRotationSecret=await rotationKeys.unwrapPairwiseRotationKey(
    rotationPeer.privateKey,openedRotationHeader.wrapped_symmetric_key
  );
  const openedRotationMessage=(await rotationEnvelope.decryptPairwisePayloadItemsV3({
    symmetricKey:openedRotationSecret,localIsCanonicalA:false,senderSeq:rotationSenderSeq,
    envelope:rotationEnvelopeStored,rotationCiphertext:rotationEnvelopeStored.items[0].data
  })).message;

  // A definitively rejected preparation may be rebuilt. If the local
  // rotation interval elapsed before that rebuild, the unsent candidate is
  // replaced from the last outgoing key the peer could actually know.
  const retryRotationSecret="Q".repeat(43);
  const retryRotationLocal=await rotationKeys.createPairwiseRsaKeyPair();
  const retryRotationPeer=await rotationKeys.createPairwiseRsaKeyPair();
  const retryRotationContact=await store.savePairwiseContact({
    contact_surrogate:"1234567890abcdef",display_name:"Rotation reprepare test",
    current_outgoing_secret:retryRotationSecret,
    peer_proposed_keys:[retryRotationSecret],local_is_canonical_a:true,
    own_rsa_public_key:retryRotationLocal.publicKey,own_rsa_private_key:retryRotationLocal.privateKey,
    own_rsa_private_keys:[{public_key:retryRotationLocal.publicKey,private_key:retryRotationLocal.privateKey}],
    peer_rsa_public_key:retryRotationPeer.publicKey,outgoing_rotation_required:true
  });
  const realDateNow=Date.now;
  let fakeNow=realDateNow();
  Date.now=()=>fakeNow;
  let retryRotationSubmitCount=0;
  const retryRotationEnvelopes=[];
  const retryRotationSenderSeqs=[];
  const retryRotationSupabase={rpc:async(name,args)=>{
    retryRotationEnvelopes.push(args.p_payload);
    retryRotationSenderSeqs.push(args.p_sender_seq);
    retryRotationSubmitCount++;
    if(retryRotationSubmitCount===1)return {data:null,error:{status:400,message:"definitive rotation rejection"}};
    return {data:{message_id:"rotation-reprepare-ack",inbox_seq:"41",
      created_at:"2026-12-25T10:40:00.000Z"},error:null};
  }};
  let retryRotationFirst, retryRotationSecond, retryRotationTimestampAfterReject,
      retryRotationTimestampAfterAck, retryRotationMessage, retryRotationSecretAfterAck, retryRotationFinalSecretMatches;
  try {
    await client.queueAndSubmitPairwiseMessageV2(
      retryRotationSupabase,retryRotationContact,"text",
      {text:"reprepared rotation body",message_id:"reprepared-rotation-message"},"rotation-reprepare-dedupe"
    );
    retryRotationFirst=await client.retryPairwiseOutboxMessagesV2(
      retryRotationSupabase,retryRotationContact,null,null,()=>true
    );
    const afterRejectedRotation=await store.getPairwiseContact(retryRotationContact.contact_surrogate);
    retryRotationTimestampAfterReject=afterRejectedRotation.outgoing_key_created_at;
    fakeNow+=24*60*60*1000;
    retryRotationSecond=await client.retryPairwiseOutboxMessagesV2(
      retryRotationSupabase,afterRejectedRotation,null,null,()=>true
    );
    const afterAcceptedRotation=await store.getPairwiseContact(retryRotationContact.contact_surrogate);
    retryRotationTimestampAfterAck=afterAcceptedRotation.outgoing_key_created_at;
    retryRotationSecretAfterAck=afterAcceptedRotation.current_outgoing_secret;
    const rebuiltEnvelope=retryRotationEnvelopes[1];
    const rebuiltSenderSeq=retryRotationSenderSeqs[1];
    const rebuiltHeader=await rotationEnvelope.decryptPairwiseRotationHeaderV3({
      symmetricKey:retryRotationSecret,localIsCanonicalA:false,
      senderSeq:rebuiltSenderSeq,item:rebuiltEnvelope.items[0]
    });
    const rebuiltSecret=await rotationKeys.unwrapPairwiseRotationKey(
      retryRotationPeer.privateKey,rebuiltHeader.wrapped_symmetric_key
    );
    retryRotationMessage=(await rotationEnvelope.decryptPairwisePayloadItemsV3({
      symmetricKey:rebuiltSecret,localIsCanonicalA:false,
      senderSeq:rebuiltSenderSeq,envelope:rebuiltEnvelope,
      rotationCiphertext:rebuiltEnvelope.items[0].data
    })).message;
    retryRotationSecretAfterAck=rebuiltSecret;
    retryRotationFinalSecretMatches=rebuiltSecret===afterAcceptedRotation.current_outgoing_secret;
  } finally {
    Date.now=realDateNow;
  }

  // Verify the inbound key transition, inner sequence and pending Inbox row
  // are committed in one IndexedDB transaction.
  await store.persistPairwiseInboxPending({
    message_id:"rotation-incoming",inbox_seq:"30",sender_surrogate:rotationContact.contact_surrogate,
    sender_seq:"0",payload:{v:2,data:"A".repeat(64)},created_at:"2026-12-25T10:31:00.000Z"
  });
  const acceptedIncoming=await store.acceptPairwiseInboxTransportRow(
    rotationContact.contact_surrogate,"30","0"
  );
  const beforeAtomicCommit=await store.getPairwiseContact(rotationContact.contact_surrogate);
  const linkedInvitationId="I".repeat(43);
  await store.saveIssuedPairwiseInvitation(linkedInvitationId,"Linked contact");
  let revisionConflict=false;
  try {
    await store.commitPairwiseInboxProcessing({
      contactSurrogate:rotationContact.contact_surrogate,innerSequence:"1",inboxSequence:"30",
      keyStatePatch:{peer_proposed_keys:["B".repeat(43)]},
      expectedKeyStateRevision:beforeAtomicCommit.key_state_revision+1,
      invitationIdToDelete:linkedInvitationId
    });
  } catch(error) { revisionConflict=error?.message==="pairwise_contact_state_changed"; }
  const pendingAfterConflict=await store.listPairwiseInboxPending(rotationContact.contact_surrogate);
  const sequenceAfterConflict=await store.getPairwiseSequenceState(rotationContact.contact_surrogate);
  const invitationAfterConflict=(await store.listIssuedPairwiseInvitations()).some(item=>item.invitation_id===linkedInvitationId);
  const committedIncoming=await store.commitPairwiseInboxProcessing({
    contactSurrogate:rotationContact.contact_surrogate,innerSequence:"1",inboxSequence:"30",
    keyStatePatch:{peer_proposed_keys:["B".repeat(43)]},
    expectedKeyStateRevision:beforeAtomicCommit.key_state_revision,
    invitationIdToDelete:linkedInvitationId
  });
  const pendingAfterCommit=await store.listPairwiseInboxPending(rotationContact.contact_surrogate);
  const sequenceAfterCommit=await store.getPairwiseSequenceState(rotationContact.contact_surrogate);
  const contactAfterCommit=await store.getPairwiseContact(rotationContact.contact_surrogate);
  const linkedInvitationHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(linkedInvitationId))),byte=>byte.toString(16).padStart(2,"0")).join("");
  const linkedFingerprintCommitted=contactAfterCommit.invitation_hashes?.includes(linkedInvitationHash)===true;
  const invitationAfterCommit=(await store.listIssuedPairwiseInvitations()).some(item=>item.invitation_id===linkedInvitationId);
  await store.saveIssuedPairwiseInvitation(secret,"Имя контакта");
  await store.saveIssuedPairwiseInvitation(secret);
  const invitationsWithContact=await store.listIssuedPairwiseInvitations();
  const savedInvitationName=invitationsWithContact[0]?.local_contact_name||"";
  const ownInvitationUrl="https://voicelink.example/#contact=matching-invitation";
  await store.saveMyInvitation(ownInvitationUrl);
  const deleted=await store.deletePairwiseContact(saved.contact_surrogate,ownInvitationUrl);
  const firstDeletionOperations=await store.listPairwiseContactDeletionOperations();
  await store.deletePairwiseContact(rotationContact.contact_surrogate);
  let readdRejected=false;
  try{
   await store.savePairwiseContact({contact_surrogate:saved.contact_surrogate,current_outgoing_secret:secret,display_name:"Re-added"});
  }catch(error){readdRejected=error?.message==="pairwise_contact_deletion_pending"}
  const ownInvitationAfter=await store.getMyInvitation();
  const secondSecret="M".repeat(43);
  const secondInvitationHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secondSecret))),byte=>byte.toString(16).padStart(2,"0")).join("");
  const second=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Другой контакт",current_outgoing_secret:secondSecret,invitation_hashes:[secondInvitationHash]});
  const currentOwnInvitationUrl="https://voicelink.example/#contact=unrelated-invitation";
  await store.saveMyInvitation(currentOwnInvitationUrl);
  await store.saveIssuedPairwiseInvitation(secondSecret);
  const deletedSecond=await store.deletePairwiseContact(second.contact_surrogate,ownInvitationUrl);
  const allDeletionOperations=await store.listPairwiseContactDeletionOperations();
  // The extra timing scenario is isolated from the contact-deletion counts
  // asserted above; remove its test contact before checking the final address book.
  await store.deletePairwiseContact(retryRotationContact.contact_surrogate);
  const ownInvitationAfterMismatch=await store.getMyInvitation();
  const contactsAfter=await store.getLocalPairwiseContacts();
  const invitationsAfter=await store.listIssuedPairwiseInvitations();
  return {version,names,expected,counts,signedEncryptedPushTargetRead,generatedNames,customName:customName.display_name,afterCustom:afterCustom.display_name,afterOccupied:afterOccupied.display_name,generatedOneDeleted,afterGeneratedDelete:afterGeneratedDelete.display_name,invitationFingerprintPreserved,contactsBefore:contactsBefore.length,invitationsBefore:invitationsBefore.length,
    saved:saved.contact_surrogate,invitationsWithContact:invitationsWithContact.length,savedInvitationName,creatorKeyStored,deletedCreatorInvitation,creatorInvitationAfterDelete,deleted,
    lifecycle:{initialStatus:initialQueue.status,initialBody:initialQueue.body.text,sendingFromPendingRejected,preparingStatus:preparing.status,preparedStatus:prepared.status,preparedBody:prepared.body.text,preparedHasPayload:!!prepared.payload,sendingStatus:sending.status,sendingBody:sendingQueue.body.text,sendingTargetPresent:!!sendingQueue.signed_encrypted_push_target,rePreparingStatus:rePreparing.status,resetStatus:resetQueue.status,resetBody:resetQueue.body.text,resetHasPayload:!!resetQueue.payload,resetHasTarget:!!resetQueue.signed_encrypted_push_target,preparedAgainStatus:preparedAgain.status,sendingAgainStatus:sendingAgain.status,finalBody:finalLifecycleQueue.body.text,finalHasPayload:!!finalLifecycleQueue.payload,finalHasTarget:!!finalLifecycleQueue.signed_encrypted_push_target},
    retryLifecycle:{queued:queuedForRetry.queued,firstStatus:firstAttempt[0]?.status,afterRejectStatus:afterDefinitiveReject.status,afterRejectBody:afterDefinitiveReject.body.text,afterRejectHasPayload:!!afterDefinitiveReject.payload,afterRejectHasTarget:!!afterDefinitiveReject.signed_encrypted_push_target,sequenceAfterReject:afterDefinitiveReject.sequence,senderSeqAfterReject:afterDefinitiveReject.sender_seq,secondStatus:secondAttempt[0]?.status,secondReason:secondAttempt[0]?.reason||secondAttempt[0]?.error||null,afterAmbiguousStatus:afterAmbiguous.status,afterAmbiguousBody:afterAmbiguous.body.text,afterAmbiguousHasPayload:!!afterAmbiguous.payload,afterAmbiguousPermission:afterAmbiguous.payload?.items?.some(item=>item.type==="permissions")===true,thirdStatus:thirdAttempt[0]?.status,targetRequests,permissionCount,submissions:submissions.map(item=>({name:item.name,payload:JSON.stringify(item.args.p_payload),sender_seq:item.args.p_sender_seq,permission:item.args.p_payload.items.find(entry=>entry.type==="permissions")?.data||null,permissionTokenLeaked:permissionCiphertexts.some(token=>JSON.stringify(item.args.p_payload).includes(token))})),queueAfterSuccess:afterSuccessfulRetry.length},
    retryRotationLifecycle:{firstStatus:retryRotationFirst?.[0]?.status,secondStatus:retryRotationSecond?.[0]?.status,
      firstEnvelope:retryRotationEnvelopes[0],secondEnvelope:retryRotationEnvelopes[1],
      timestampAfterReject:retryRotationTimestampAfterReject,timestampAfterAck:retryRotationTimestampAfterAck,
      timestampAdvanced:retryRotationTimestampAfterAck>retryRotationTimestampAfterReject,
      finalSecretMatches:retryRotationFinalSecretMatches,
      message:retryRotationMessage},
    rotationLifecycle:{queued:rotationQueued.queued,firstStatus:rotationFirst[0]?.status,secondStatus:rotationSecond[0]?.status,
      firstEnvelope:rotationSubmissions[0]?.args.p_payload,secondEnvelope:rotationSubmissions[1]?.args.p_payload,
      firstSenderSeq:rotationSubmissions[0]?.args.p_sender_seq,secondSenderSeq:rotationSubmissions[1]?.args.p_sender_seq,
      pendingStatus:rotationPending.status,pendingHasRotation:rotationEnvelopeStored.items[0]?.type==="rotation",
      outgoingKeyCreatedAt:rotationContactAfterAck.outgoing_key_created_at,
      openedMessage:openedRotationMessage,openedSecretMatches:openedRotationSecret===rotationContactAfterAck.current_outgoing_secret,
      outgoingRotationFinalized:!rotationContactAfterAck.pending_rotation_header&&rotationContactAfterAck.outgoing_rotation_required===false,
      inboundAccepted:acceptedIncoming,revisionConflict,pendingAfterConflict:pendingAfterConflict.length,
      incomingAfterConflict:sequenceAfterConflict.incoming,commitDeleted:committedIncoming.deleted,
      invitationDeleted:committedIncoming.invitationDeleted,invitationAfterConflict,invitationAfterCommit,
      pendingAfterCommit:pendingAfterCommit.length,incomingAfterCommit:sequenceAfterCommit.incoming,
      peerQueueAfterCommit:contactAfterCommit.peer_proposed_keys,linkedFingerprintCommitted},
    ownInvitationAfter,deletedSecond,ownInvitationAfterMismatch,
    firstDeletionOperations,allDeletionOperations,readdRejected,
    contactsAfter:contactsAfter.length,invitationsAfter:invitationsAfter.length};
 }); } catch(error) { const stage=await page.evaluate(()=>window.__pairwiseStoreTestStage).catch(()=>"unknown"); throw new Error("Pairwise local-store test failed at "+stage+": "+(error?.stack||error)); }
 assert.equal(result.version,2);
 assert.match(result.signedEncryptedPushTargetRead,/^v2\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{70}\.[A-Za-z0-9_-]{86}$/);
 assert.deepEqual(result.names,result.expected);
 assert.ok(result.counts.every(count=>count===0),"fresh database must start empty");
 assert.equal(result.contactsBefore,0);
 assert.equal(result.invitationsBefore,0);
 assert.equal(result.saved,"0123456789abcdef");
 assert.equal(result.invitationsWithContact,1);
 assert.equal(result.savedInvitationName,"Имя контакта","saving the issued secret again must preserve its local contact name");
 assert.equal(result.creatorKeyStored,true,"creator RSA private key and encrypted public key must survive IndexedDB structured cloning");
 assert.equal(result.deletedCreatorInvitation,true,"the accepted contact-link event must be able to erase its issued invitation key");
 assert.equal(result.creatorInvitationAfterDelete,false);
 assert.deepEqual(result.lifecycle,{
  initialStatus:"pending",initialBody:"lifecycle body",sendingFromPendingRejected:true,
  preparingStatus:"preparing",preparedStatus:"preparing",preparedBody:"lifecycle body",preparedHasPayload:true,
  sendingStatus:"sending",sendingBody:"lifecycle body",sendingTargetPresent:false,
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
 assert.equal(result.retryLifecycle.secondStatus,"ambiguous",JSON.stringify(result.retryLifecycle));
 assert.equal(result.retryLifecycle.afterAmbiguousStatus,"sending");
 assert.equal(result.retryLifecycle.afterAmbiguousBody,"retry body");
 assert.equal(result.retryLifecycle.afterAmbiguousHasPayload,true);
 assert.equal(result.retryLifecycle.afterAmbiguousPermission,true);
 assert.equal(result.retryLifecycle.thirdStatus,"sent");
 assert.equal(result.retryLifecycle.targetRequests,2,"the ambiguous sending retry must not request a new push target");
 assert.equal(result.retryLifecycle.permissionCount,2,"permission is recreated after a definitive rejection, but not after an ambiguous send");
 assert.equal(result.retryLifecycle.submissions.length,3);
 assert.ok(result.retryLifecycle.submissions.every(item=>item.name==="submit_pairwise_message_v1"));
 assert.notEqual(result.retryLifecycle.submissions[0].payload,result.retryLifecycle.submissions[1].payload,
  "a definitive rejection must re-encrypt from the latest key");
 assert.equal(result.retryLifecycle.submissions[0].sender_seq,result.retryLifecycle.submissions[1].sender_seq,
  "a definitive retry must preserve the reserved transport sequence");
 assert.equal(result.retryLifecycle.submissions[1].payload,result.retryLifecycle.submissions[2].payload,
  "an ambiguous retry must reuse the exact prepared envelope");
 assert.equal(result.retryLifecycle.submissions[1].sender_seq,result.retryLifecycle.submissions[2].sender_seq);
 assert.equal(result.retryLifecycle.submissions[1].permission,result.retryLifecycle.submissions[2].permission);
 assert.ok(result.retryLifecycle.submissions[0].permission);
  assert.equal(result.retryLifecycle.submissions[0].permissionTokenLeaked,false);
 assert.ok(result.retryLifecycle.submissions[1].permission);
  assert.equal(result.retryLifecycle.submissions[1].permissionTokenLeaked,false);
  assert.notEqual(result.retryLifecycle.submissions[0].permission,result.retryLifecycle.submissions[1].permission);
 assert.equal(result.retryLifecycle.queueAfterSuccess,0);
 assert.equal(result.retryRotationLifecycle.firstStatus,"preparing");
 assert.equal(result.retryRotationLifecycle.secondStatus,"sent");
 assert.notEqual(result.retryRotationLifecycle.firstEnvelope.items[0].data,result.retryRotationLifecycle.secondEnvelope.items[0].data,
  "a definitive rejection followed by an elapsed interval must prepare a fresh rotation header");
 assert.notEqual(result.retryRotationLifecycle.firstEnvelope.items.at(-1).data,result.retryRotationLifecycle.secondEnvelope.items.at(-1).data,
  "the re-prepared message body must use the newly generated outgoing key");
 assert.equal(result.retryRotationLifecycle.timestampAdvanced,true,
  "outgoing_key_created_at must be updated when the replacement outgoing key is generated");
 assert.equal(result.retryRotationLifecycle.finalSecretMatches,true);
 assert.deepEqual(result.retryRotationLifecycle.message,{
  type:"text",seq:"1",body:{text:"reprepared rotation body",message_id:"reprepared-rotation-message"}
 });
 assert.equal(result.rotationLifecycle.queued,true);
 assert.equal(result.rotationLifecycle.firstStatus,"ambiguous");
 assert.equal(result.rotationLifecycle.secondStatus,"sent");
 assert.equal(result.rotationLifecycle.pendingStatus,"sending");
 assert.equal(result.rotationLifecycle.pendingHasRotation,true);
 assert.deepEqual(result.rotationLifecycle.openedMessage,{
  type:"text",seq:"1",body:{text:"rotation body",message_id:"rotation-message"}
 });
 assert.equal(result.rotationLifecycle.openedSecretMatches,true);
 assert.equal(result.rotationLifecycle.outgoingRotationFinalized,true);
 assert.ok(Number.isSafeInteger(result.rotationLifecycle.outgoingKeyCreatedAt),
  "the outgoing key generation timestamp must be persisted before send and retained after acknowledgement");
 assert.equal(result.rotationLifecycle.firstEnvelope.items[0].data,result.rotationLifecycle.secondEnvelope.items[0].data,
  "ambiguous rotation retry must preserve the exact rotation header");
 assert.equal(result.rotationLifecycle.firstEnvelope.items.at(-1).data,result.rotationLifecycle.secondEnvelope.items.at(-1).data,
  "ambiguous rotation retry must preserve the exact encrypted message body");
 assert.equal(result.rotationLifecycle.firstSenderSeq,result.rotationLifecycle.secondSenderSeq);
 assert.equal(result.rotationLifecycle.inboundAccepted,"accepted");
 assert.equal(result.rotationLifecycle.revisionConflict,true);
 assert.equal(result.rotationLifecycle.pendingAfterConflict,1);
 assert.equal(result.rotationLifecycle.incomingAfterConflict,"0");
 assert.equal(result.rotationLifecycle.commitDeleted,true);
 assert.equal(result.rotationLifecycle.invitationDeleted,true);
 assert.equal(result.rotationLifecycle.invitationAfterConflict,true,"a failed atomic commit must not delete the invitation key");
 assert.equal(result.rotationLifecycle.invitationAfterCommit,false,"the successful Inbox commit must delete the invitation key atomically");
 assert.equal(result.rotationLifecycle.pendingAfterCommit,0);
 assert.equal(result.rotationLifecycle.incomingAfterCommit,"1");
 assert.deepEqual(result.rotationLifecycle.peerQueueAfterCommit,["B".repeat(43)]);
 assert.equal(result.rotationLifecycle.linkedFingerprintCommitted,true,"the creator must atomically associate the invitation fingerprint with the contact when the first contact-link message is committed");
 assert.deepEqual(result.generatedNames,["Без имени 1","Без имени 2","Без имени 3","Без имени 4"]);
 assert.equal(result.customName,"Без имени 10");
 assert.equal(result.afterCustom,"Без имени 11");
 assert.equal(result.afterOccupied,"Без имени 13","an occupied next candidate must be skipped while advancing the persistent counter");
 assert.equal(result.generatedOneDeleted,true);
 assert.equal(result.invitationFingerprintPreserved,true,"invitation fingerprint must survive key rotation updates");
  assert.equal(result.afterGeneratedDelete,"Без имени 14","deleting an earlier generated contact must not reset or reuse its number");
 assert.equal(result.deleted,true);
 assert.equal(result.firstDeletionOperations.length,1);
 assert.equal(result.readdRejected,true,"a pending server deletion must prevent recreating the same surrogate locally");
 assert.deepEqual(
  {operation:result.firstDeletionOperations[0].operation,status:result.firstDeletionOperations[0].status,
   contact_surrogate:result.firstDeletionOperations[0].contact_surrogate},
  {operation:"delete_contact",status:"pending",contact_surrogate:"0123456789abcdef"},
  "local cleanup must atomically preserve a typed server-deletion operation"
 );
 assert.equal(result.allDeletionOperations.length,3,"each deleted pair must have its own queued server operation");
 assert.equal(result.contactsAfter,0,"contact deletion must erase the local contact record");
 assert.equal(result.invitationsAfter,0,"contact deletion must erase its retained invitation secret");
 assert.equal(result.ownInvitationAfter,"","deletion must clear a matching own invitation URL");
 assert.equal(result.deletedSecond,true);
 assert.equal(result.ownInvitationAfterMismatch,"https://voicelink.example/#contact=unrelated-invitation",
  "deletion must preserve a different current own invitation");
 console.log("fresh pairwise v2 database starts empty and contact deletion erases its invitation secret");
 await context.close();
}finally{await browser.close();}
