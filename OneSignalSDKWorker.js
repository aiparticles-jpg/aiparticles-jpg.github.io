const VL_SW_LOG_DB="voicelink-sw-log-v1";
const VL_SW_MAX_LOG_EVENTS=1000;
function vlOpenLogDb(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(VL_SW_LOG_DB,2);
  request.onupgradeneeded=()=>{
   const db=request.result;
   if(!db.objectStoreNames.contains("logs"))db.createObjectStore("logs",{keyPath:"id",autoIncrement:true});
   if(!db.objectStoreNames.contains("settings"))db.createObjectStore("settings");
  };
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error||new Error("Diagnostics database open failed"));
 });
}
async function vlIsDiagnosticEnabled(){
 const db=await vlOpenLogDb();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("settings","readonly"),request=tx.objectStore("settings").get("enabled");
  request.onsuccess=()=>resolve(request.result===true);
  request.onerror=()=>reject(request.error||new Error("Diagnostics setting read failed"));
 })}finally{db.close()}
}
async function vlSetDiagnosticEnabled(enabled){
 const db=await vlOpenLogDb();
 try{await new Promise((resolve,reject)=>{
  const tx=db.transaction(enabled?["settings"]:["settings","logs"],"readwrite");
  tx.objectStore("settings").put(!!enabled,"enabled");
  if(!enabled)tx.objectStore("logs").clear();
  tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("Diagnostic setting write failed"));
 })}finally{db.close()}
}
async function vlWriteLog(stage,details={}){
 try{
  if(!(await vlIsDiagnosticEnabled()))return;
  const db=await vlOpenLogDb();
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("logs","readwrite");
   const store=tx.objectStore("logs");
   store.add({time:Date.now(),stage,details});
   const count=store.count();
   count.onsuccess=()=>{if(count.result>VL_SW_MAX_LOG_EVENTS){const cursor=store.openCursor();let remove=count.result-VL_SW_MAX_LOG_EVENTS;cursor.onsuccess=()=>{const c=cursor.result;if(c&&remove-->0){c.delete();c.continue()}}}};
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
  db.close();
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows)client.postMessage({type:"VL_SW_LOG_UPDATED"});
 }catch(error){
  try{
   const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
   for(const client of windows)client.postMessage({type:"VL_SW_LOG_WRITE_ERROR",stage,error:String(error?.message||error)});
  }catch{}
 }
}
// Notification-click outcomes must survive even when app diagnostics are disabled
// or no VoiceLink window exists. Store only non-sensitive navigation/focus metadata.
async function vlWriteClickLog(stage,details={}){
 let db;
 try{
  db=await vlOpenLogDb();
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("logs","readwrite");
   const store=tx.objectStore("logs");
   store.add({time:Date.now(),stage,details});
   const count=store.count();
   count.onsuccess=()=>{
    if(count.result>VL_SW_MAX_LOG_EVENTS){
     const cursor=store.openCursor();
     let remove=count.result-VL_SW_MAX_LOG_EVENTS;
     cursor.onsuccess=()=>{
      const item=cursor.result;
      if(item&&remove-->0){item.delete();item.continue()}
     };
    }
   };
   tx.oncomplete=resolve;
   tx.onerror=()=>reject(tx.error||new Error("Notification click journal write failed"));
   tx.onabort=()=>reject(tx.error||new Error("Notification click journal write aborted"));
  });
 }finally{db?.close()}
}
async function vlReadLog(){
 const db=await vlOpenLogDb();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("logs","readonly"),request=tx.objectStore("logs").getAll();
  request.onsuccess=()=>resolve(request.result||[]);request.onerror=()=>reject(request.error);
 })}finally{db.close()}
}
const VL_SW_BUILD="2026.12.25-current-outgoing-secret";
const VL_PUSH_DB="voicelink-push-events-v1";
const VL_APP_EVENTS=new Set([
 "incoming_call",
 "new_message",
 "contact_request",
 "call_cancelled"
]);
function vlIsPairwiseSurrogate(value){
 return typeof value==="string"&&/^[0-9a-f]{16}$/.test(value);
}

function vlOpenPushDb(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(VL_PUSH_DB,2);
  request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains("events"))request.result.createObjectStore("events",{autoIncrement:true});};
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error||new Error("IndexedDB open failed"));
 });
}
async function vlStorePush(payload){
 const db=await vlOpenPushDb();
 try{
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("events","readwrite");
   tx.objectStore("events").add({receivedAt:Date.now(),payload});
   tx.oncomplete=resolve;
   tx.onerror=()=>reject(tx.error||new Error("IndexedDB write failed"));
   tx.onabort=()=>reject(tx.error||new Error("IndexedDB write aborted"));
  });
 }finally{db.close()}
}
async function vlClearPushes(){
 const db=await vlOpenPushDb();
 try{
  await new Promise((resolve,reject)=>{
   const tx=db.transaction("events","readwrite");
   tx.objectStore("events").clear();
   tx.oncomplete=resolve;
   tx.onerror=()=>reject(tx.error||new Error("IndexedDB clear failed"));
   tx.onabort=()=>reject(tx.error||new Error("IndexedDB clear aborted"));
  });
 }finally{db.close()}
}

function vlDecodeData(value){
 if(typeof value==="string"){
  try{return JSON.parse(value)}catch{return {}}
 }
 return value&&typeof value==="object"?value:{};
}
function vlParsePushData(parsed){
 const candidates=[
  parsed?.custom?.a,
  parsed?.data,
  parsed?.additionalData,
  parsed?.notification?.data
 ];
 for(const candidate of candidates){
  const data=vlDecodeData(candidate);
  if(VL_APP_EVENTS.has(data.event))return data;
 }
 return {};
}
function vlIsActivePairwiseContactRecord(surrogate,contact){
 return vlIsPairwiseSurrogate(surrogate)&&!!contact&&contact.contact_surrogate===surrogate&&
  typeof contact.current_outgoing_secret==="string"&&/^[A-Za-z0-9_-]{43}$/.test(contact.current_outgoing_secret);
}
async function vlFindActiveContact(contactSurrogate){
 const details={senderIdSuffix:typeof contactSurrogate==="string"?contactSurrogate.slice(-8):null};
 if(!vlIsPairwiseSurrogate(contactSurrogate))return {contact:null,reason:"invalid_sender_surrogate",details};
 let db;
 try{
  db=await new Promise((resolve,reject)=>{
   const request=indexedDB.open("voicelink-local-pairwise-v2");
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error||new Error("IndexedDB open failed"));
   request.onblocked=()=>reject(new Error("IndexedDB open blocked"));
  });
  details.databaseVersion=db.version;
  details.objectStores=Array.from(db.objectStoreNames);
  if(!db.objectStoreNames.contains("pairwise_contacts")){
   return {contact:null,reason:"object_store_missing",details};
  }
  const record=await new Promise((resolve,reject)=>{
   const tx=db.transaction("pairwise_contacts","readonly");
   const request=tx.objectStore("pairwise_contacts").get(contactSurrogate);
   request.onsuccess=()=>resolve(request.result||null);
   request.onerror=()=>reject(request.error||new Error("Pairwise contact lookup failed"));
   tx.onabort=()=>reject(tx.error||new Error("Pairwise contact lookup transaction aborted"));
  });
  details.recordFound=!!record;
  if(!record)return {contact:null,reason:"record_not_found",details};
  details.recordSurrogateSuffix=typeof record.contact_surrogate==="string"?record.contact_surrogate.slice(-8):null;
  details.surrogateMatches=record.contact_surrogate===contactSurrogate;
  details.currentOutgoingSecretIsString=typeof record.current_outgoing_secret==="string";
  details.currentOutgoingSecretLength=typeof record.current_outgoing_secret==="string"?record.current_outgoing_secret.length:null;
  details.currentOutgoingSecretFormatValid=typeof record.current_outgoing_secret==="string"&&/^[A-Za-z0-9_-]{43}$/.test(record.current_outgoing_secret);
  details.displayNameIsString=typeof record.display_name==="string";
  details.displayNamePresent=typeof record.display_name==="string"&&!!record.display_name.trim();
  details.displayNameLength=typeof record.display_name==="string"?record.display_name.trim().length:null;
  if(!details.surrogateMatches)return {contact:null,reason:"record_surrogate_mismatch",details};
  if(!details.currentOutgoingSecretFormatValid)return {contact:null,reason:"current_outgoing_secret_invalid",details};
  return {
   contact:{name:typeof record.display_name==="string"?record.display_name.trim():"",pairwise:true},
   reason:"active_contact",
   details
  };
 }catch(error){
  details.errorName=String(error?.name||"Error");
  details.errorMessage=String(error?.message||error).slice(0,180);
  return {contact:null,reason:"indexeddb_lookup_error",details};
 }finally{db?.close()}
}

function vlNotificationTitle(){return "VoiceLink";}
function vlNotificationBody(data,name){
 const who=name||"неизвестный контакт";
 switch(data.event){
  case "incoming_call":return "Входящий звонок от "+who+".";
  case "new_message":return "Новое сообщение от "+who+".";
  case "contact_request":return "";
  case "call_cancelled":return "Вызов от "+who+" отменён.";
  case "call_ignored":return "Вызов от "+who+" отклонён.";
  case "call_ended":return "Звонок с "+who+" завершён.";
  case "call_answered":return "Собеседник ответил на ваш вызов. Нажмите, чтобы открыть VoiceLink.";
  default:return "Новое событие VoiceLink.";
 }
}
async function vlShouldSuppressNotification(data,windows){
 const visible=windows.filter(client=>client.visibilityState==="visible");
 if(!visible.length)return false;
 const checks=visible.map(client=>new Promise(resolve=>{
  const channel=new MessageChannel();
  let settled=false;
  const finish=value=>{if(settled)return;settled=true;channel.port1.close();resolve(value)};
  channel.port1.onmessage=event=>finish(event.data?.suppress===true);
  try{client.postMessage({type:"VL_PUSH_PREPARE_NOTIFICATION",data},[channel.port2])}catch{finish(false)}
  setTimeout(()=>finish(false),700);
 }));
 const results=await Promise.all(checks);
 return results.some(Boolean);
}
async function vlShowCustomNotification(data,activeContact=null){
 const localName=String(activeContact?.name||"").trim();
 const senderName=typeof data.sender_name==="string"?data.sender_name.trim().slice(0,40):"";
 const name=localName||senderName;
 const nameSource=localName?"local_contact":senderName?"push_sender_name":"unavailable";
 await vlWriteLog("contact_lookup",{event:data.event,found:!!name,nameSource,localNamePresent:!!localName,senderNamePresent:!!senderName});
 const options={
  body:vlNotificationBody(data,name),
  tag:"voicelink-"+String(data.event||"event")+"-"+String(data.sender_id||"unknown"),
  data:{voicelink:true,event:data.event||"",sender_id:data.sender_id||"",call_id:data.call_id||"",expires_at:data.expires_at||0}
 };
 await self.registration.showNotification(vlNotificationTitle(data,name),options);
 await vlWriteLog("notification_shown",{event:data.event,withName:!!name,nameSource});
}

async function vlHandlePush(event){
 let payload="";
 let parsed={};
 try{
  payload=event.data?event.data.text():"";
  parsed=payload?JSON.parse(payload):{};
 }catch{}
 const data=vlParsePushData(parsed);
 const customEvent=VL_APP_EVENTS.has(data.event);
 
 if(customEvent)event.stopImmediatePropagation();
 event.waitUntil((async()=>{
  await vlWriteLog("push_received",{payloadPresent:!!payload,topLevelKeys:Object.keys(parsed||{}),customKeys:Object.keys(vlDecodeData(parsed?.custom?.a)),dataKeys:Object.keys(vlDecodeData(parsed?.data)),event:data.event||null,recognized:customEvent,senderIdSuffix:typeof data.sender_id==="string"?data.sender_id.slice(-8):null});
  let pushStoreError=null;
  try{await vlStorePush(payload)}catch(error){pushStoreError=String(error?.message||error)}
  if(pushStoreError){
   await vlWriteLog("push_store_failed",{event:data.event||null,error:pushStoreError});
  }
  let windows=[];
  try{
   windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
   for(const client of windows)client.postMessage({type:"VL_PUSH_RECEIVED"});
  }catch{}
  if(!customEvent){
   await vlWriteLog("unrecognized_push",{topLevelKeys:Object.keys(parsed||{})});
   if(typeof vlOneSignalPushHandler==="function"){
    try{await vlOneSignalPushHandler(parsed)}catch{}
   }
   return;
  }
  // Legacy contact-request pushes belong to the retired UUID invitation protocol.
  // Preserve receipt evidence, but never surface or act on these stale events.
  if(data.event==="contact_request"){
   await vlWriteLog("legacy_contact_request_ignored");
   return;
  }
  // App notifications are accepted only for an active pairwise contact.
  // Legacy UUID contact rows are deliberately not consulted.
  const lookup=await vlFindActiveContact(data.sender_id);
  await vlWriteLog("contact_lookup_diagnostic",{
   event:data.event,reason:lookup.reason,...lookup.details
  });
  const activeContact=lookup.contact;
  if(!activeContact){
   await vlWriteLog("notification_suppressed_unknown_contact",{
    event:data.event,
    senderIdSuffix:typeof data.sender_id==="string"?data.sender_id.slice(-8):null,
    reason:lookup.reason
   });
   return;
  }
  try{
   if(data.event==="call_cancelled"){
    const tag="voicelink-incoming_call-"+String(data.sender_id||"");
    const notifications=await self.registration.getNotifications({tag});
    let dismissed=0;
    for(const notification of notifications){
     if(notification.data?.call_id===data.call_id){
      notification.close();
      dismissed++;
     }
    }
    await vlWriteLog("incoming_call_notification_dismissed",{callIdPresent:!!data.call_id,dismissed});
    return;
   }
   const suppressed=await vlShouldSuppressNotification(data,windows);
   if(suppressed){await vlWriteLog("notification_suppressed",{event:data.event});return;}
   await vlShowCustomNotification(data,activeContact);
  }catch(error){
   await vlWriteLog("notification_error",{event:data.event,error:String(error?.message||error)});
   if(data.event==="call_cancelled")return;
   // The active-contact gate above has already succeeded for contact events.
   // Keep app events out of OneSignal's generic notification path.
   try{await self.registration.showNotification(vlNotificationTitle(data,activeContact?.name||""),{
    body:vlNotificationBody(data,activeContact?.name||""),
    tag:"voicelink-event-"+String(data.event||"unknown")
   })}catch{}
  }
 })());
}

self.addEventListener("notificationclick",event=>{
 if(!event.notification?.data?.voicelink)return;
 event.stopImmediatePropagation();
 const data=event.notification.data;
 event.notification.close();
 event.waitUntil((async()=>{
  const targetUrl=new URL(self.registration.scope);
  if(data.event==="new_message"&&vlIsPairwiseSurrogate(data.sender_id)){
   targetUrl.searchParams.set("openChat",data.sender_id);
  }

  // Keep the notification-click activation window free of diagnostic I/O.
  // Notify the existing app before focus so it can process the click even if
  // Firefox refuses to select the tab.
  let windows=[];
  let clientsError=null;
  try{
   windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  }catch(error){
   clientsError=String(error?.message||error);
  }
  const existing=windows.find(client=>client.url.startsWith(self.registration.scope));
  if(existing){
   let messageSent=false;
   let messageError=null;
   try{
    existing.postMessage({type:"VL_NOTIFICATION_CLICKED",data});
    messageSent=true;
   }catch(error){
    messageError=String(error?.message||error);
   }

   let focused=null;
   let focusError=null;
   try{
    focused=await existing.focus();
   }catch(error){
    focusError=String(error?.message||error);
   }
   // A matching VoiceLink tab already exists. Firefox may reject focus() or
   // return a WindowClient that still reports hidden; neither means the tab
   // is absent. The message above is enough for the app to process the click.
   // Never create a second tab when an existing VoiceLink client was found.
   await vlWriteClickLog("notification_click_existing_tab_result",{
    event:data.event||null,
    existingUrl:existing.url,
    messageSent,
    messageError,
    focusError,
    returnedVisibilityState:focused?.visibilityState||null,
    returnedFocused:focused?.focused??null
   });
   return;
  }

  // No app tab exists: open immediately, before writing diagnostic entries.
  let opened=null;
  let openError=null;
  try{
   opened=await self.clients.openWindow(targetUrl.href);
  }catch(error){
   openError=String(error?.message||error);
  }
  let openedFocus=null;
  let openedFocusError=null;
  if(opened){
   try{
    openedFocus=await opened.focus();
   }catch(error){
    openedFocusError=String(error?.message||error);
   }
  }
  await vlWriteClickLog("notification_click_open_without_existing_result",{
   event:data.event||null,
   clientsFound:windows.length,
   clientsError,
   opened:!!opened,
   openedUrl:opened?.url||null,
   openError,
   openedFocusVisibilityState:openedFocus?.visibilityState||null,
   openedFocusFocused:openedFocus?.focused??null,
   openedFocusError
  });
 })().catch(async error=>{
  await vlWriteClickLog("notification_click_handler_failed",{error:String(error?.message||error),stack:String(error?.stack||"")});
 }));
});

async function vlReadPushes(){
 const db=await vlOpenPushDb();
 try{
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction("events","readonly");
   const request=tx.objectStore("events").getAll();
   request.onsuccess=()=>resolve(request.result||[]);
   request.onerror=()=>reject(request.error||new Error("IndexedDB read failed"));
  });
 }finally{db.close()}
}

self.addEventListener("message",event=>{
 if(event.data?.type==="VL_SET_DIAGNOSTIC_MODE"){
  event.waitUntil(vlSetDiagnosticEnabled(event.data.enabled===true).catch(()=>{}));
  return;
 }
 if(event.data?.type==="VL_GET_SW_STATUS"){
  event.source?.postMessage({type:"VL_SW_STATUS",requestRole:event.data.role||"unknown",workerBuild:VL_SW_BUILD,scriptURL:self.location.href,scope:self.registration.scope});
  return;
 }
 if(event.data?.type==="VL_GET_SW_LOG"){event.waitUntil(vlReadLog().then(logs=>event.source?.postMessage({type:"VL_SW_LOG",logs})).catch(()=>event.source?.postMessage({type:"VL_SW_LOG",logs:[]})));return;}
 if(event.data?.type==="VL_CLEAR_PUSH_EVENTS"){
  event.waitUntil(vlClearPushes().catch(()=>{}));
  return;
 }
 if(event.data?.type==="VL_GET_PUSH_EVENTS"){
  event.waitUntil(vlReadPushes().then(events=>{
   event.source?.postMessage({type:"VL_PUSH_EVENTS",events});
  }).catch(()=>event.source?.postMessage({type:"VL_PUSH_EVENTS",events:[]})));
 }
});

// Activate each newly installed VoiceLink worker immediately. Without this,
// an installed worker can remain waiting and the previous push handler keeps running.
self.addEventListener("install",event=>{
 event.waitUntil((async()=>{
  await vlWriteLog("install_skip_waiting_requested",{build:VL_SW_BUILD});
  await self.skipWaiting();
 })());
});

self.addEventListener("activate",event=>{
 event.waitUntil((async()=>{
  await self.clients.claim();
  await vlWriteLog("worker_activated",{build:VL_SW_BUILD});
 })());
});

// Register our handler BEFORE loading OneSignal. Event listeners run in
// registration order, so VoiceLink can stop SDK handling for its own events.
// For all other pushes we leave propagation untouched and OneSignal handles them.
self.addEventListener("push",vlHandlePush);

// OneSignal's worker API does not expose a supported push-listener hook.
// Do not inspect or remove its private listener: intercept app events above.
importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");

void vlWriteLog("worker_loaded",{build:VL_SW_BUILD,pushHandlerRegisteredBeforeOneSignal:true});
