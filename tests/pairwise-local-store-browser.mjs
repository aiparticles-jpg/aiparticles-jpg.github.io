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
  const pushCredential="v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB";
  const pushCredentialStore=await import("/js/pairwise-push-credential-store.mjs?fresh-install-test=1");
  await pushCredentialStore.setPairwisePushCredential(pushUserId,pushCredential);
  const pushCredentialRead=await pushCredentialStore.getPairwisePushCredential(pushUserId);
  const secret="N".repeat(43);
  const saved=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",shared_secret:secret});
  await store.markPairwisePushBootstrapSent(saved.contact_surrogate);
  await store.saveIssuedPairwiseInvitation(secret);
  const invitationsWithContact=await store.listIssuedPairwiseInvitations();
  const ownInvitationUrl="https://voicelink.example/#contact=matching-invitation";
  await store.saveMyInvitation(ownInvitationUrl);
  const deleted=await store.deletePairwiseContact(saved.contact_surrogate,secret,ownInvitationUrl);
  const ownInvitationAfter=await store.getMyInvitation();
  const secondSecret="M".repeat(43);
  const second=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Другой контакт",shared_secret:secondSecret});
  await store.markPairwisePushBootstrapSent(second.contact_surrogate);
  await store.savePairwisePushPermission(second.contact_surrogate,"v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB");
  const resetCount=await store.resetPairwisePushBootstrapForMissingPermissionsOnce();
  const resetAgain=await store.resetPairwisePushBootstrapForMissingPermissionsOnce();
  const repairedFirst=await store.getPairwiseContact(saved.contact_surrogate);
  const repairedSecond=await store.getPairwiseContact(second.contact_surrogate);
  const currentOwnInvitationUrl="https://voicelink.example/#contact=unrelated-invitation";
  await store.saveMyInvitation(currentOwnInvitationUrl);
  await store.saveIssuedPairwiseInvitation(secondSecret);
  const deletedSecond=await store.deletePairwiseContact(second.contact_surrogate,secondSecret,ownInvitationUrl);
  const ownInvitationAfterMismatch=await store.getMyInvitation();
  const contactsAfter=await store.listPairwiseContacts();
  const invitationsAfter=await store.listIssuedPairwiseInvitations();
  return {version,names,expected,counts,pushCredentialRead,contactsBefore:contactsBefore.length,invitationsBefore:invitationsBefore.length,
    saved:saved.contact_surrogate,invitationsWithContact:invitationsWithContact.length,deleted,
    resetCount,resetAgain,firstBootstrapSent:!!repairedFirst.push_bootstrap_sent_at,
    secondBootstrapSent:!!repairedSecond.push_bootstrap_sent_at,
    ownInvitationAfter,deletedSecond,ownInvitationAfterMismatch,
    contactsAfter:contactsAfter.length,invitationsAfter:invitationsAfter.length};
 });
 assert.equal(result.version,1);
 assert.equal(result.pushCredentialRead,"v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB");
 assert.deepEqual(result.names,result.expected);
 assert.ok(result.counts.every(count=>count===0),"fresh database must not contain migrated records");
 assert.equal(result.contactsBefore,0);
 assert.equal(result.invitationsBefore,0);
 assert.equal(result.saved,"0123456789abcdef");
 assert.equal(result.resetCount,1,"one-time repair must re-arm only contacts missing a directional permission");
 assert.equal(result.resetAgain,0,"one-time repair must not repeat on reload");
 assert.equal(result.firstBootstrapSent,false,"missing permission must re-arm the bootstrap");
 assert.equal(result.secondBootstrapSent,true,"existing directional permission must preserve bootstrap state");
 assert.equal(result.invitationsWithContact,1);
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
