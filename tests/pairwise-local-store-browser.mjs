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
  const secret="N".repeat(43);
  const saved=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",shared_secret:secret});
  await store.saveIssuedPairwiseInvitation(secret);
  const invitationsWithContact=await store.listIssuedPairwiseInvitations();
  const ownInvitationUrl="https://voicelink.example/#contact=matching-invitation";
  await store.saveMyInvitation(ownInvitationUrl);
  const cryptoKeys=await import("/js/pairwise-rotation-keys-v2.mjs?fresh-install-test=1");
  const invitationSecret=secret;
  const rsa=await cryptoKeys.createPairwiseRsaKeyPair();
  const publicKeyCiphertext=await cryptoKeys.encryptPairwiseInvitationPublicKey(invitationSecret,rsa.publicKey);
  await store.saveIssuedPairwiseInvitation(invitationSecret,{
    publicKey:rsa.publicKey,privateKey:rsa.privateKey,publicKeyCiphertext
  });
  const [issuedKeyRecord]=await store.listIssuedPairwiseInvitations();
  const keyRoundTrip=issuedKeyRecord.creator_private_key?.algorithm?.name==="RSA-OAEP" &&
    issuedKeyRecord.creator_private_key?.usages?.includes("decrypt");
  await store.savePairwiseContact({
    contact_surrogate:saved.contact_surrogate,shared_secret:secret,
    locally_proposed_keys:[secret],peer_proposed_keys:[secret],
    own_rsa_public_key:rsa.publicKey,own_rsa_private_key:rsa.privateKey,
    own_rsa_private_keys:[{public_key:rsa.publicKey,private_key:rsa.privateKey}],
    peer_rsa_public_key:rsa.publicKey
  });
  const keyContact=await store.getPairwiseContact(saved.contact_surrogate);
  const contactKeyRoundTrip=keyContact?.own_rsa_private_keys?.[0]?.private_key?.algorithm?.name==="RSA-OAEP";
  const deleted=await store.deletePairwiseContact(saved.contact_surrogate,secret,ownInvitationUrl);
  const ownInvitationAfter=await store.getMyInvitation();
  const secondSecret="M".repeat(43);
  const second=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Другой контакт",shared_secret:secondSecret});
  const currentOwnInvitationUrl="https://voicelink.example/#contact=unrelated-invitation";
  await store.saveMyInvitation(currentOwnInvitationUrl);
  await store.saveIssuedPairwiseInvitation(secondSecret);
  const deletedSecond=await store.deletePairwiseContact(second.contact_surrogate,secondSecret,ownInvitationUrl);
  const ownInvitationAfterMismatch=await store.getMyInvitation();
  const atomicContactId="2222222222222222";
  const atomicOldSecret="U".repeat(43);
  const atomicNewSecret="V".repeat(43);
  const atomicContact=await store.savePairwiseContact({
    contact_surrogate:atomicContactId,shared_secret:atomicOldSecret,
    current_outgoing_secret:atomicOldSecret,
    locally_proposed_keys:[atomicOldSecret],peer_proposed_keys:[atomicOldSecret]
  });
  await store.persistPairwiseInboxPending({
    message_id:"atomic-inbox-1",inbox_seq:"1",sender_seq:"1",
    sender_surrogate:atomicContactId,created_at:new Date().toISOString(),
    payload:{v:2,data:"A".repeat(40)}
  });
  await store.commitPairwiseInboxProcessing({
    contactSurrogate:atomicContactId,innerSequence:"1",inboxSequence:"1",
    expectedKeyStateRevision:atomicContact.key_state_revision,
    keyStatePatch:{
      shared_secret:atomicNewSecret,current_outgoing_secret:atomicNewSecret,
      locally_proposed_keys:[atomicOldSecret,atomicNewSecret],
      peer_proposed_keys:[atomicOldSecret]
    }
  });
  const atomicContactAfter=await store.getPairwiseContact(atomicContactId);
  const atomicPendingAfter=await store.listPairwiseInboxPending(atomicContactId);
  const atomicSequenceAfter=await store.getPairwiseSequenceState(atomicContactId);
  await store.persistPairwiseInboxPending({
    message_id:"atomic-inbox-2",inbox_seq:"2",sender_seq:"2",
    sender_surrogate:atomicContactId,created_at:new Date().toISOString(),
    payload:{v:2,data:"B".repeat(40)}
  });
  await store.updatePairwiseContactRotation(atomicContactId,{peer_rsa_public_key:null});
  let revisionConflict=false;
  try {
    await store.commitPairwiseInboxProcessing({
      contactSurrogate:atomicContactId,innerSequence:"2",inboxSequence:"2",
      expectedKeyStateRevision:atomicContact.key_state_revision+1,
      keyStatePatch:{shared_secret:"W".repeat(43),current_outgoing_secret:"W".repeat(43)}
    });
  } catch(error) { revisionConflict=String(error?.message||error)==="pairwise_contact_state_changed"; }
  const conflictContact=await store.getPairwiseContact(atomicContactId);
  const conflictPending=await store.listPairwiseInboxPending(atomicContactId);
  await store.deletePairwiseInboxPending("2");
  await store.deletePairwiseContact(atomicContactId);
  const contactsAfter=await store.listPairwiseContacts();
  const invitationsAfter=await store.listIssuedPairwiseInvitations();
  return {version,names,expected,counts,contactsBefore:contactsBefore.length,invitationsBefore:invitationsBefore.length,
    saved:saved.contact_surrogate,invitationsWithContact:invitationsWithContact.length,deleted,
    keyRoundTrip,contactKeyRoundTrip,
    atomicCommitSuccess:atomicContactAfter?.shared_secret===atomicNewSecret && atomicPendingAfter.length===0 && atomicSequenceAfter.incoming==="1",
    atomicRevisionConflict:revisionConflict && conflictContact?.shared_secret===atomicNewSecret && conflictPending.length===1,
    ownInvitationAfter,deletedSecond,ownInvitationAfterMismatch,
    contactsAfter:contactsAfter.length,invitationsAfter:invitationsAfter.length};
 });
 assert.equal(result.version,1);
 assert.deepEqual(result.names,result.expected);
 assert.ok(result.counts.every(count=>count===0),"fresh database must not contain migrated records");
 assert.equal(result.contactsBefore,0);
 assert.equal(result.invitationsBefore,0);
 assert.equal(result.saved,"0123456789abcdef");
 assert.equal(result.invitationsWithContact,1);
 assert.equal(result.keyRoundTrip,true,"issued invitation RSA private key must survive IndexedDB structured cloning");
 assert.equal(result.contactKeyRoundTrip,true,"contact RSA private key must survive IndexedDB structured cloning");
 assert.equal(result.atomicCommitSuccess,true,"key state, inner sequence and pending-row deletion must commit atomically");
 assert.equal(result.atomicRevisionConflict,true,"a concurrent key-state change must leave the encrypted pending row intact");
 assert.equal(result.deleted,true);
 assert.equal(result.contactsAfter,0,"contact deletion must erase the local contact record");
 assert.equal(result.invitationsAfter,0,"contact deletion must erase its retained invitation secret");
 assert.equal(result.ownInvitationAfter,"","deletion must clear a matching own invitation URL");
 assert.equal(result.deletedSecond,true);
 assert.equal(result.ownInvitationAfterMismatch,"https://voicelink.example/#contact=unrelated-invitation",
  "deletion must preserve a different current own invitation");
 console.log("fresh pairwise v2 database starts empty and contact deletion erases its invitation secret");
 await context.close();
}finally{await browser.close();}
