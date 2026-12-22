import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl=process.env.VOICELINK_BASE_URL||"http://127.0.0.1:4173/";
const browser=await chromium.launch({headless:true,args:["--ignore-certificate-errors"]});
try{
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 await page.goto(new URL("tests/pairwise-local-store-harness.html",baseUrl).href);
 const result=await page.evaluate(async()=>{
  const dbName="voicelink-pairwise";
  const deleteRequest=indexedDB.deleteDatabase(dbName);
  await new Promise((resolve,reject)=>{deleteRequest.onsuccess=resolve;deleteRequest.onerror=()=>reject(deleteRequest.error);deleteRequest.onblocked=()=>reject(new Error("Pairwise database is unexpectedly open."));});
  const store=await import("/js/local-store.js?fresh-pairwise-store=1");
  const contacts=await store.listPairwiseContacts();
  const openRequest=indexedDB.open(dbName);
  const db=await new Promise((resolve,reject)=>{openRequest.onsuccess=()=>resolve(openRequest.result);openRequest.onerror=()=>reject(openRequest.error);});
  const expected=[
   "pairwise_issued_invitations","pairwise_contacts","pairwise_conversation","pairwise_call_history",
   "pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending",
   "pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"
  ];
  const actual=[...db.objectStoreNames].sort();
  const counts={};
  const tx=db.transaction(expected,"readonly");
  for(const name of expected){
   counts[name]=await new Promise((resolve,reject)=>{
    const request=tx.objectStore(name).count();
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
   });
  }
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});
  const version=db.version;
  db.close();
  const saved=await store.savePairwiseContact({
   contact_surrogate:"0123456789abcdef",display_name:"Fresh contact",shared_secret:"S".repeat(43)
  });
  const after=await store.listPairwiseContacts();
  for(let i=0;i<12;i++){
   await store.addPairwiseCallHistoryEntry({
    contact_surrogate:saved.contact_surrogate,
    contact_name:"Fresh contact",
    outcome:"completed",
    created_at:new Date(1700000000000+i*1000).toISOString()
   });
  }
  const history=await store.listPairwiseCallHistory();
  return {version,actual,expected:expected.sort(),counts,contactsBefore:contacts.length,saved:saved.contact_surrogate,contactsAfter:after.length,historyCount:history.length,oldestRetained:history.at(-1)?.created_at};
 });
 assert.equal(result.version,1);
 assert.deepEqual(result.actual,result.expected);
 assert.ok(Object.values(result.counts).every(count=>count===0));
 assert.equal(result.contactsBefore,0);
 assert.equal(result.saved,"0123456789abcdef");
 assert.equal(result.contactsAfter,1);
 assert.equal(result.historyCount,10);
 assert.equal(result.oldestRetained,new Date(1700000002000).toISOString());
 console.log("Fresh pairwise IndexedDB schema passed:",JSON.stringify(result));
 await context.close();
}finally{
 await browser.close();
}
