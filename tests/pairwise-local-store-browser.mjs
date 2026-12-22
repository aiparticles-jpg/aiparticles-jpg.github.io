import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl=process.env.VOICELINK_BASE_URL||"http://127.0.0.1:4173/";
const browser=await chromium.launch({headless:true,args:["--ignore-certificate-errors"]});
try{
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 await page.goto(new URL("tests/pairwise-local-store-harness.html",baseUrl).href);
 const result=await page.evaluate(async()=>{
  const name="voicelink-local-pairwise-v2";
  const req=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  const txDone=tx=>new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);});
  const open=indexedDB.open(name,1);
  open.onupgradeneeded=()=>{
   const db=open.result;
   const stores={
    meta:["key"],contacts:["user_id"],history:["id"],conversation:["id"],invitations:["id"],
    supabase_outbox:["id"],supabase_inbox_quarantine:["id"],pairwise_contacts:["contact_surrogate"],
    pairwise_conversation:["id"],pairwise_call_history:["id"],pairwise_outbox:["id"],
    pairwise_sequence:["contact_surrogate"],pairwise_transport_sequence:["contact_surrogate"],
    pairwise_inbox_pending:["id"],pairwise_quarantine:["id"],pairwise_pending_call_cancel:["id"],pairwise_meta:["key"]
   };
   for(const [store,[keyPath]] of Object.entries(stores))if(!db.objectStoreNames.contains(store))db.createObjectStore(store,{keyPath});
   for(const [store,indexes] of Object.entries({
    conversation:[["contact_user_id","contact_user_id"]],supabase_outbox:[["peer_id","peer_id"]],
    supabase_inbox_quarantine:[["sender_id","sender_id"],["recipient_id","recipient_id"]],
    pairwise_contacts:[["updated_at","updated_at"]],
    pairwise_conversation:[["contact_surrogate","contact_surrogate"],["created_at","created_at"]],
    pairwise_call_history:[["contact_surrogate","contact_surrogate"],["created_at","created_at"]],
    pairwise_outbox:[["contact_surrogate","contact_surrogate"],["status","status"]],
    pairwise_inbox_pending:[["contact_surrogate","contact_surrogate"]],
    pairwise_quarantine:[["contact_surrogate","contact_surrogate"]],
    pairwise_pending_call_cancel:[["contact_surrogate","contact_surrogate"],["valid_until","valid_until"]]
   }))for(const [idx,path] of indexes)open.transaction.objectStore(store).createIndex(idx,path);
  };
  const db=await req(open);
  const legacy=["contacts","history","conversation","supabase_outbox","supabase_inbox_quarantine"];
  const retained=["meta","invitations","pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"];
  const seed=db.transaction([...legacy,...retained],"readwrite");
  seed.objectStore("contacts").put({user_id:"11111111-1111-4111-8111-111111111111",name:"old contact"});
  seed.objectStore("history").put({id:"old-history"});
  seed.objectStore("conversation").put({id:"old-conversation",contact_user_id:"11111111-1111-4111-8111-111111111111"});
  seed.objectStore("supabase_outbox").put({id:"old-outbox",peer_id:"11111111-1111-4111-8111-111111111111"});
  seed.objectStore("supabase_inbox_quarantine").put({id:"old-quarantine",recipient_id:"11111111-1111-4111-8111-111111111111",sender_id:"11111111-1111-4111-8111-111111111111"});
  seed.objectStore("pairwise_contacts").put({contact_surrogate:"0123456789abcdef",display_name:"Старый контакт",shared_secret:"S".repeat(43)});
  seed.objectStore("pairwise_conversation").put({id:"pairwise-event",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_call_history").put({id:"pairwise-call",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_outbox").put({id:"pairwise-outbox",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_sequence").put({contact_surrogate:"0123456789abcdef",outgoing:"9"});
  seed.objectStore("pairwise_transport_sequence").put({contact_surrogate:"0123456789abcdef",outgoing_sender_seq:"9"});
  seed.objectStore("pairwise_inbox_pending").put({id:"pairwise-pending",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_quarantine").put({id:"pairwise-quarantine",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_pending_call_cancel").put({id:"pairwise-cancel",contact_surrogate:"0123456789abcdef"});
  seed.objectStore("pairwise_meta").put({key:"call_state:0123456789abcdef"});
  seed.objectStore("invitations").put({id:"pairwise:invite",kind:"pairwise",invitation_id:"I".repeat(43)});
  await txDone(seed);db.close();

  const store=await import("/js/local-store.js?pairwise-schema-v12=1");
  await store.listPairwiseContacts();
  const migrated=await req(indexedDB.open(name));
  const oldStoresPresent=legacy.filter(n=>migrated.objectStoreNames.contains(n));
  const names=[...retained];
  const read=migrated.transaction(names,"readonly"),readDone=txDone(read);
  const countRequests=Object.fromEntries(names.map(n=>[n,req(read.objectStore(n).count())]));
  const countValues=await Promise.all(Object.values(countRequests));
  const counts=Object.fromEntries(names.map((n,i)=>[n,countValues[i]]));
  const version=migrated.version;migrated.close();await readDone;
  const contact=await store.savePairwiseContact({contact_surrogate:"fedcba9876543210",display_name:"Новый контакт",shared_secret:"N".repeat(43)});
  const listed=await store.listPairwiseContacts();
  let oldAliasRejected=false;
  try{await store.savePairwiseContact({contact_surrogate:"a".repeat(64),shared_secret:"X".repeat(43)});}catch{oldAliasRejected=true;}
  return {version,oldStoresPresent,counts,contact:contact.contact_surrogate,oldAliasRejected,invitationHash:listed[0]?.invitation_key_hash};
 });
 assert.equal(result.version,12);
 assert.deepEqual(result.oldStoresPresent,[]);
 assert.equal(result.counts.pairwise_contacts,2);
 for(const name of ["pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"])assert.equal(result.counts[name],1,name+" should be retained");
 assert.equal(result.counts.invitations,1,"issued pairwise invitation secrets are retained");
 assert.equal(result.contact,"fedcba9876543210");
 assert.equal(result.oldAliasRejected,true);
 assert.equal(result.invitationHash,undefined);
 console.log("pairwise IndexedDB v12 removes retired UUID stores and preserves pairwise v2 data");
 await context.close();
}finally{await browser.close();}
