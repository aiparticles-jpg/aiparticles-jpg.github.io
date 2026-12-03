const BUILD="vl-android-intent-click-20261203-1";
const DB_NAME="voicelink-openwindow-isolated-test";
const TEST_MARKER="android-intent-notification-click-20261203";
const TARGET_URL="https://aiparticles-jpg.github.io/notification-openwindow-test/?opened=1&via=android-intent";
const INTENT_URL="intent://aiparticles-jpg.github.io/notification-openwindow-test/?opened=1&via=android-intent#Intent;scheme=https;package=org.mozilla.firefox;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end";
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
  event.waitUntil(readLogs().then(logs=>event.ports[0]?.postMessage({build:BUILD,workerUrl:self.location.href,intentUrl:INTENT_URL,logs})).catch(error=>event.ports[0]?.postMessage({build:BUILD,error:String(error)})));
 }
});
self.addEventListener("notificationclick",event=>{
 const notification=event.notification;
 const data=notification?.data??{};
 const details={build:BUILD,workerUrl:self.location.href,scope:self.registration.scope,title:notification?.title||null,tag:notification?.tag||null,data,action:event.action||null};
 if(data.test!=="android-intent-notification-click"||data.marker!==TEST_MARKER)return;
 event.stopImmediatePropagation();
 notification.close();

 // Important: invoke openWindow(intent://...) immediately in notificationclick,
 // before any await, IndexedDB operation, or clients.matchAll().
 let intentPromise;
 let synchronousError=null;
 try{intentPromise=self.clients.openWindow(INTENT_URL);}
 catch(error){synchronousError={message:String(error?.message||error),name:error?.name||null};}

 event.waitUntil((async()=>{
  await writeLog("intent_notificationclick_received",{...details,intentUrl:INTENT_URL,targetUrl:TARGET_URL,openWindowCalledImmediately:true});
  if(synchronousError){
   await writeLog("intent_openwindow_sync_throw",{intentUrl:INTENT_URL,error:synchronousError.message,name:synchronousError.name});
   return;
  }
  try{
   const client=await intentPromise;
   await writeLog("intent_openwindow_resolved",{intentUrl:INTENT_URL,returned:!!client,id:client?.id||null,url:client?.url||null,visibilityState:client?.visibilityState||null,focused:client?.focused??null});
  }catch(error){
   await writeLog("intent_openwindow_rejected",{intentUrl:INTENT_URL,error:String(error?.message||error),name:error?.name||null});
  }
 })());
});
