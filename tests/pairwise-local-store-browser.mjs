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
  const open=indexedDB.open(name,10);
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
    pairwise_quarantine:[["contact_surrogate","contact_surrogate"],["recipient_seq","recipient_seq"]],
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
  const names=["contacts","history","conversation","supabase_outbox","supabase_inbox_quarantine","pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta","invitations"];
  const seed=db.transaction(names,"readwrite");
  seed.objectStore("contacts").put({user_id:"11111111-1111-4111-8111-111111111111",name:"old contact"});
  seed.objectStore("pairwise_contacts").put({contact_surrogate:"a".repeat(64),shared_secret:"S".repeat(43)});
  seed.objectStore("pairwise_conversation").put({id:"old-event",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_call_history").put({id:"old-call",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_outbox").put({id:"old-outbox",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_sequence").put({contact_surrogate:"a".repeat(64),outgoing:"9"});
  seed.objectStore("pairwise_transport_sequence").put({contact_surrogate:"a".repeat(64),outgoing_sender_seq:"9"});
  seed.objectStore("pairwise_inbox_pending").put({id:"old-pending",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_quarantine").put({id:"old-quarantine",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_pending_call_cancel").put({id:"old-cancel",contact_surrogate:"a".repeat(64)});
  seed.objectStore("pairwise_meta").put({key:"call_state:a"});
  seed.objectStore("invitations").put({id:"issued-invite",invitation_id:"I".repeat(43)});
  await txDone(seed);db.close();

  const store=await import("/js/local-store.js?pairwise-random-surrogate-v11=1");
  await store.listPairwiseContacts(); // Trigger the lazy IndexedDB v10 -> v11 migration.
  const migrated=await req(indexedDB.open(name));
  const read=migrated.transaction(names,"readonly");
  const readDone=txDone(read);
  const countRequests=Object.fromEntries(names.map(n=>[n,req(read.objectStore(n).count())]));
  const countValues=await Promise.all(Object.values(countRequests));
  const counts=Object.fromEntries(names.map((n,i)=>[n,countValues[i]]));
  await readDone;const version=migrated.version;migrated.close();

  const contact=await store.savePairwiseContact({contact_surrogate:"0123456789abcdef",display_name:"Новый контакт",shared_secret:"N".repeat(43)});
  const loaded=await store.getPairwiseContact("0123456789abcdef");
  const listed=(await store.listPairwiseContacts())[0];
  let oldAliasRejected=false;
  try{await store.savePairwiseContact({contact_surrogate:"a".repeat(64),shared_secret:"S".repeat(43)});}catch{oldAliasRejected=true;}
  return {version,counts,contact:contact.contact_surrogate,loaded:loaded?.display_name,oldAliasRejected,invitationHash:listed?.invitation_key_hash};
 });
 assert.equal(result.version,11);
 for(const name of ["contacts","history","conversation","supabase_outbox","supabase_inbox_quarantine","pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"])assert.equal(result.counts[name],0,name+" should be cleared");
 assert.equal(result.counts.invitations,1,"issued invitation secrets are retained");
 assert.equal(result.contact,"0123456789abcdef");
 assert.equal(result.loaded,"Новый контакт");
 assert.equal(result.oldAliasRejected,true);
 assert.equal(result.invitationHash,undefined);
 console.log("pairwise IndexedDB v11 contact reset and 64-bit alias/hash-removal tests passed");
 await context.close();
}finally{await browser.close();}
