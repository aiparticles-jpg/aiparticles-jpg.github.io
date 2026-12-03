const BUILD="vl-navigate-diagnostic-20261203-1";
const DB_NAME="voicelink-openwindow-isolated-test";
function openDb(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(DB_NAME,1);
  request.onupgradeneeded=()=>request.result.createObjectStore("events",{autoIncrement:true});
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
 });
}
async function writeLog(stage,details={}){
 const db=await openDb();
 try{
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("events","readwrite");
   tx.objectStore("events").add({time:new Date().toISOString(),build:BUILD,stage,details});
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
 }finally{db.close()}
}
async function readLogs(){
 const db=await openDb();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("events","readonly");
  const request=tx.objectStore("events").getAll();
  request.onsuccess=()=>resolve(request.result||[]);
  request.onerror=()=>reject(request.error);
 })}finally{db.close()}
}
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("message",event=>{
 if(event.data?.type==="READ_TEST_LOG"){
  event.waitUntil(readLogs().then(logs=>event.ports[0]?.postMessage({build:BUILD,workerUrl:self.location.href,logs})).catch(error=>event.ports[0]?.postMessage({build:BUILD,error:String(error)})));
 }
});
self.addEventListener("notificationclick",event=>{
 const notification=event.notification;
 const details={
  build:BUILD,
  workerUrl:self.location.href,
  scope:self.registration.scope,
  title:notification?.title||null,
  tag:notification?.tag||null,
  data:notification?.data??null,
  action:event.action||null
 };
 // Log every click reaching THIS worker, before filtering by test payload.
 event.waitUntil((async()=>{
  let clientsList=[];
  let matchError=null;
  try{clientsList=await self.clients.matchAll({type:"window",includeUncontrolled:true});}
  catch(error){matchError=String(error?.message||error);}
  await writeLog("notificationclick_received",{...details,clients:clientsList.map(c=>({url:c.url,visibilityState:c.visibilityState,focused:c.focused})),matchError});
 })());
 if(notification?.data?.test!=="windowclient-navigate")return;
 event.stopImmediatePropagation();
 notification.close();
 const target=new URL("./?opened=1&via=navigate",self.registration.scope).href;
 event.waitUntil((async()=>{
  let clientsList;
  try{clientsList=await self.clients.matchAll({type:"window",includeUncontrolled:true});}
  catch(error){
   await writeLog("matchAll_rejected",{target,error:String(error?.message||error),name:error?.name||null});
   return;
  }
  const client=clientsList.find(item=>item.url.startsWith(self.registration.scope));
  if(!client){
   await writeLog("navigate_no_existing_client",{target,clientsFound:clientsList.map(item=>item.url)});
   return;
  }
  const before={url:client.url,visibilityState:client.visibilityState,focused:client.focused};
  let navigated;
  try{
   navigated=await client.navigate(target);
   await writeLog("navigate_resolved",{target,before,returned:!!navigated,returnedUrl:navigated?.url||null,visibilityState:navigated?.visibilityState||null,focused:navigated?.focused??null});
  }catch(error){
   await writeLog("navigate_rejected",{target,before,error:String(error?.message||error),name:error?.name||null});
   return;
  }
  if(!navigated){await writeLog("navigate_resolved_null",{target,before});return;}
  try{
   const focused=await navigated.focus();
   await writeLog("focus_after_navigate_resolved",{target,returned:!!focused,url:focused?.url||navigated.url||null,visibilityState:focused?.visibilityState||null,focused:focused?.focused??null});
  }catch(error){
   await writeLog("focus_after_navigate_rejected",{target,url:navigated.url||null,error:String(error?.message||error),name:error?.name||null});
  }
 })());
});
