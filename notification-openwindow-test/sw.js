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
   tx.objectStore("events").add({time:new Date().toISOString(),stage,details});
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
  event.waitUntil(readLogs().then(logs=>event.ports[0]?.postMessage({logs})).catch(error=>event.ports[0]?.postMessage({error:String(error)})));
 }
});
self.addEventListener("notificationclick",event=>{
 if(!event.notification?.data?.test)return;
 event.stopImmediatePropagation();
 event.notification.close();
 // Critical test: openWindow is invoked immediately, before any await,
 // matchAll(), IndexedDB access, logging, or other asynchronous work.
 const target=new URL("./?opened=1",self.registration.scope).href;
 let openedPromise;
 try{
  openedPromise=self.clients.openWindow(target);
 }catch(error){
  event.waitUntil(writeLog("openWindow_threw_synchronously",{error:String(error?.message||error),target}));
  return;
 }
 event.waitUntil((async()=>{
  try{
   const client=await openedPromise;
   await writeLog("openWindow_resolved",{target,opened:!!client,url:client?.url||null,visibilityState:client?.visibilityState||null,focused:client?.focused??null});
  }catch(error){
   await writeLog("openWindow_rejected",{target,error:String(error?.message||error),name:error?.name||null});
  }
 })());
});
