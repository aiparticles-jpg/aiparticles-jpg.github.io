import { createSupabaseConversationRepository } from "./supabase-conversation-repository.mjs?v=1";
import { addConversationEvent, listConversationEvents, updateConversationMessageDeliveryStatus } from "./local-store.js?v=61";

const INSTANCE_ID=crypto.randomUUID();
const DB_NAME="voicelink-local";
const DB_VERSION=8;
const REQUIRED_STORES=["conversation","meta","contacts","invitations","supabase_outbox","supabase_inbox_quarantine","pairwise_contacts","pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"];
const ports=new Set();
const runs=new Map();
let queue=Promise.resolve();
let autoRunStarted=false;

function send(port,type,payload={}){try{port.postMessage({type,instanceId:INSTANCE_ID,...payload});}catch{}}
function broadcast(type,payload={}){for(const port of ports)send(port,type,payload);}
function enqueue(task){const result=queue.then(task);queue=result.catch(()=>{});return result;}
function openExistingDb(){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(DB_NAME);
  req.onupgradeneeded=()=>{try{req.transaction.abort();}catch{}reject(new Error("IndexedDB отсутствует или требует upgrade; probe не создаёт базу."));};
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error||new Error("Не удалось открыть IndexedDB."));
 });
}
function txDone(tx){return new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("IndexedDB transaction failed."));tx.onabort=()=>reject(tx.error||new Error("IndexedDB transaction aborted."));});}
async function preflight(){
 if(typeof indexedDB.databases!=="function")throw new Error("indexedDB.databases() недоступен; безопасный preflight невозможен.");
 const dbs=await indexedDB.databases();
 const info=dbs.find(x=>x.name===DB_NAME);
 if(!info)throw new Error("Существующая voicelink-local не найдена; probe не создаёт базу.");
 if(info.version!==DB_VERSION)throw new Error("Ожидалась schema v"+DB_VERSION+", обнаружена v"+info.version+".");
 const db=await openExistingDb();
 try{
  const missing=REQUIRED_STORES.filter(x=>!db.objectStoreNames.contains(x));
  if(db.version!==DB_VERSION||missing.length)throw new Error("Схема базы не соответствует ожидаемой: "+missing.join(", "));
  return {version:db.version,stores:REQUIRED_STORES.length};
 }finally{db.close();}
}
async function removeFixture(eventId){
 const db=await openExistingDb();
 try{
  const tx=db.transaction("conversation","readwrite");
  tx.objectStore("conversation").delete(eventId);
  await txDone(tx);
 }finally{db.close();}
}
async function verifyAbsent(contactId,eventId){
 const rows=await listConversationEvents(contactId);
 return !rows.some(x=>x.id===eventId);
}
async function runProbe(){
 if(ports.size<2)throw new Error("Для проверки двух вкладок нужны два подключённых порта.");
 const schema=await preflight();
 const runId=crypto.randomUUID(),contactUserId=crypto.randomUUID(),eventId=crypto.randomUUID();
 const now=new Date().toISOString();
 const event={id:eventId,contact_user_id:contactUserId,type:"text",direction:"outgoing",text:"__VL_SHAREDWORKER_REPOSITORY_PROBE__",created_at:now,delivery_status:"sent"};
 let persisted=false,cleanupOk=false;
 const expected=[...ports];
 const pageResults=new Map(),freshResults=new Map();
 const repository=createSupabaseConversationRepository({addEvent:addConversationEvent,listEvents:listConversationEvents,updateDeliveryStatus:updateConversationMessageDeliveryStatus});
 const waitFor=async map=>{
  const deadline=Date.now()+20000;
  while(map.size<expected.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,100));
  if(map.size!==expected.length)throw new Error("Не все две вкладки подтвердили readback ("+map.size+"/"+expected.length+").");
  const failures=[...map.values()].filter(x=>!x.ok);
  if(failures.length)throw new Error(failures.map(x=>x.error||"readback failed").join("; "));
 };
 runs.set(runId,{expected,pageResults,freshResults});
 broadcast("RUN_STARTED",{runId});
 try{
  persisted=true;
  await repository.persistEvent(event);
  await repository.markSent({contact_user_id:contactUserId,message_id:eventId});
  await repository.markDelivered({contact_user_id:contactUserId,message_id:eventId,delivered_at:now});
  const rows=await listConversationEvents(contactUserId);
  const stored=rows.find(x=>x.id===eventId);
  if(!stored||stored.delivery_status!=="delivered"||stored.text!==event.text)throw new Error("Worker repository не подтвердил запись и статус delivered.");
  broadcast("VERIFY_EVENT",{runId,contactUserId,eventId});
  await waitFor(pageResults);
  await waitFor(freshResults);
  cleanupOk=true;
  return {ok:true,summary:{schemaVersion:schema.version,checkedStores:schema.stores,connectedTabs:expected.length,pageReadbacks:pageResults.size,freshWorkerReadbacks:freshResults.size,repository:"persistEvent + markSent + markDelivered",workerInstance:INSTANCE_ID}};
 }finally{
  if(persisted){
   await removeFixture(eventId);
   cleanupOk=await verifyAbsent(contactUserId,eventId);
  }else cleanupOk=true;
  runs.delete(runId);
  if(!cleanupOk)throw new Error("Не удалось подтвердить удаление временной записи.");
 }
}
onconnect=event=>{
 const port=event.ports[0];ports.add(port);port.start();
 send(port,"READY",{connectedTabs:ports.size});
 broadcast("TAB_COUNT",{connectedTabs:ports.size});
 if(ports.size>=2&&!autoRunStarted){
  autoRunStarted=true;
  enqueue(async()=>{
   try{const result=await runProbe();broadcast("RUN_DONE",result);}
   catch(error){broadcast("RUN_DONE",{ok:false,error:String(error?.message||error).slice(0,500)});}
  });
 }
 port.onmessage=event=>{
  const msg=event.data||{};
  if(msg.type==="VERIFY_AFTER_FRESH_WORKER"){
   (async()=>{
    try{
     await preflight();
     const rows=await listConversationEvents(msg.contactUserId);
     const record=rows.find(x=>x.id===msg.eventId);
     const ok=!!record&&record.text==="__VL_SHAREDWORKER_REPOSITORY_PROBE__"&&record.delivery_status==="delivered"&&!!record.delivered_at;
     send(port,"FRESH_VERIFY_RESULT",{runId:msg.runId,ok,error:ok?"":"Свежий SharedWorker не прочитал событие или статус delivered."});
    }catch(error){send(port,"FRESH_VERIFY_RESULT",{runId:msg.runId,ok:false,error:String(error?.message||error)});}
   })();
  }
  if(msg.type==="RUN_REPOSITORY_PROBE"&&!autoRunStarted){
   autoRunStarted=true;
   enqueue(async()=>{
    try{const result=await runProbe();broadcast("RUN_DONE",result);}
    catch(error){broadcast("RUN_DONE",{ok:false,error:String(error?.message||error).slice(0,500)});}
   });
  }
  if(msg.type==="PAGE_VERIFY_RESULT"||msg.type==="FRESH_VERIFY_RESULT"){
   const run=runs.get(msg.runId);if(!run)return;
   const target=msg.type==="PAGE_VERIFY_RESULT"?run.pageResults:run.freshResults;
   target.set(port,{ok:msg.ok===true,error:String(msg.error||"")});
   send(port,"PAGE_VERIFY_RESULT_ACK",{ok:msg.ok===true});
  }
 };
};
