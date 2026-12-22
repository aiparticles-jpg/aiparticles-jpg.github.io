import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl=process.env.VOICELINK_BASE_URL||"http://127.0.0.1:4173/";
const browser=await chromium.launch({headless:true,args:["--ignore-certificate-errors"]});
try{
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 await page.goto(new URL("tests/pairwise-local-store-harness.html",baseUrl).href);
 const result=await page.evaluate(async()=>{
  const name="voicelink-local";
  const req=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const txDone=tx=>new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);});
  const open=indexedDB.open(name,11);
  open.onupgradeneeded=()=>{
   const db=open.result;
   for(const store of ["meta","contacts","invitations","pairwise_sequence","pairwise_transport_sequence","pairwise_meta"])if(!db.objectStoreNames.contains(store))db.createObjectStore(store,{keyPath:store==="meta"||store==="pairwise_meta"?"key":store==="contacts"?"user_id":store==="invitations"?"id":"contact_surrogate"});
   for(const [store,indexes] of Object.entries({
    history:[["created_at","created_at"]],conversation:[["contact_user_id","contact_user_id"]],
    supabase_outbox:[["peer_id","peer_id"]],supabase_inbox_quarantine:[["sender_id","sender_id"],["recipient_id","recipient_id"]],
    pairwise_contacts:[["updated_at","updated_at"]],pairwise_conversation:[["contact_surrogate","contact_surrogate"],["created_at","created_at"]],
    pairwise_call_history:[["contact_surrogate","contact_surrogate"],["created_at","created_at"]],
    pairwise_outbox:[["contact_surrogate","contact_surrogate"],["status","status"]],
    pairwise_inbox_pending:[["contact_surrogate","contact_surrogate"]],
    pairwise_quarantine:[["contact_surrogate","contact_surrogate"],["inbox_seq","inbox_seq"]],
    pairwise_pending_call_cancel:[["contact_surrogate","contact_surrogate"],["valid_until","valid_until"]]
   })){
    if(!db.objectStoreNames.contains(store)){
     const keyPath=store==="history"||store==="conversation"||store==="supabase_outbox"||store==="supabase_inbox_quarantine"||store==="pairwise_conversation"||store==="pairwise_call_history"||store==="pairwise_outbox"||store==="pairwise_inbox_pending"||store==="pairwise_quarantine"||store==="pairwise_pending_call_cancel"?"id":"contact_surrogate";
     const obj=db.createObjectStore(store,{keyPath});
     for(const [idx,path] of indexes)obj.createIndex(idx,path);
    }
   }
  };
  const db=await req(open);
  const oldNames=["meta","contacts","history","conversation","supabase_outbox","supabase_inbox_quarantine","invitations"];
  const seedNames=[...oldNames,"pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"];
  const seed=db.transaction(seedNames,"readwrite");
  seed.objectStore("contacts").put({user_id:"11111111-1111-4111-8111-111111111111",name:"old contact"});
  seed.objectStore("pairwise_contacts").put({contact_surrogate:"0123456789abcdef",shared_secret:"S".repeat(43)});
  seed.objectStore("pairwise_conversation").put({id:"v2-event",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_call_history").put({id:"v2-call",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_outbox").put({id:"v2-outbox",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_sequence").put({contact_surrogate:"0123456789abcdef",outgoing:"9"});
  seed.objectStore("pairwise_transport_sequence").put({contact_surrogate:"0123456789abcdef",outgoing_sender_seq:"9"});
  seed.objectStore("pairwise_inbox_pending").put({id:"v2-pending",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_quarantine").put({id:"v2-quarantine",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_pending_call_cancel").put({id:"v2-cancel",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_meta").put({key:"call_state:0123456789abcdef"});
  seed.objectStore("invitations").put({id:"pairwise:"+"I".repeat(43),kind:"pairwise",invitation_id:"I".repeat(43),created_at:1234});
  await txDone(seed);db.close();

  const store=await import("/js/local-store.js?pairwise-only-schema-v12=1");
  await store.listPairwiseContacts();
  const migrated=await req(indexedDB.open(name));
  const version=migrated.version;
  const existing=[...migrated.objectStoreNames];
  const names=["pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta","pairwise_issued_invitations"];
  const read=migrated.transaction(names,"readonly");
  const readDone=txDone(read);
  const countValues=await Promise.all(names.map(n=>req(read.objectStore(n).count())));
  const counts=Object.fromEntries(names.map((n,i)=>[n,countValues[i]]));
  await readDone;migrated.close();
  const issued=await store.listIssuedPairwiseInvitations();
  const contact=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Новый контакт",shared_secret:"N".repeat(43)});
  let oldAliasRejected=false;
  try{await store.savePairwiseContact({contact_surrogate:"a".repeat(64),shared_secret:"S".repeat(43)});}catch{oldAliasRejected=true;}
  return {version,existing,oldNamesStillPresent:oldNames.filter(n=>existing.includes(n)),counts,issued,contact:contact.contact_surrogate,oldAliasRejected};
 });
 assert.equal(result.version,12);
 assert.deepEqual(result.oldNamesStillPresent,[]);
 assert.equal(result.counts.pairwise_contacts,1);
 assert.equal(result.counts.pairwise_conversation,1);
 assert.equal(result.counts.pairwise_call_history,1);
 assert.equal(result.counts.pairwise_outbox,1);
 assert.equal(result.counts.pairwise_sequence,1);
 assert.equal(result.counts.pairwise_transport_sequence,1);
 assert.equal(result.counts.pairwise_inbox_pending,1);
 assert.equal(result.counts.pairwise_quarantine,1);
 assert.equal(result.counts.pairwise_pending_call_cancel,1);
 assert.equal(result.counts.pairwise_meta,1);
 assert.equal(result.counts.pairwise_issued_invitations,1);
 assert.equal(result.issued[0].invitation_id,"I".repeat(43));
 assert.equal(result.contact,"fedcba9876543210");
 assert.equal(result.oldAliasRejected,true);
 console.log("pairwise IndexedDB v12 removes UUID stores and preserves pairwise data/invitations");
 await context.close();
}finally{await browser.close();}
