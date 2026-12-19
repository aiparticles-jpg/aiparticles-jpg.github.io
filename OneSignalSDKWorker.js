const VL_SW_LOG_DB="voicelink-sw-log-v1";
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
  const tx=db.transaction("settings","readwrite");
  tx.objectStore("settings").put(!!enabled,"enabled");
  tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("Diagnostics setting write failed"));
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
   count.onsuccess=()=>{if(count.result>200){const cursor=store.openCursor();let remove=count.result-200;cursor.onsuccess=()=>{const c=cursor.result;if(c&&remove-->0){c.delete();c.continue()}}}};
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
    if(count.result>200){
     const cursor=store.openCursor();
     let remove=count.result-200;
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
const VL_PUSH_DB="voicelink-push-events-v1";
const VL_APP_EVENTS=new Set([
 "incoming_call",
 "new_message",
 "contact_request",
 "call_cancelled",
 "call_ignored",
 "call_ended"
]);
function vlIsContactUserId(value){
 return typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function vlIsPairwiseSurrogate(value){
 return typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);
}

function vlOpenPushDb(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(VL_PUSH_DB,1);
  request.onupgradeneeded=()=>request.result.createObjectStore("events",{autoIncrement:true});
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
async function vlGetPushReceiverTest(){
 const db=await vlOpenLogDb();
 try{return await new Promise((resolve,reject)=>{
  const tx=db.transaction("settings","readonly");
  const request=tx.objectStore("settings").get("push_receiver_test");
  request.onsuccess=()=>{
   const value=request.result;
   if(!value||typeof value.call_id!=="string"||!Number.isFinite(value.expires_at)||value.expires_at<Date.now()){
    resolve(null);return;
   }
   resolve(value);
  };
  request.onerror=()=>reject(request.error||new Error("Push receiver test read failed"));
 })}finally{db.close()}
}
async function vlSetPushReceiverTest(value){
 const db=await vlOpenLogDb();
 try{await new Promise((resolve,reject)=>{
  const tx=db.transaction("settings","readwrite");
  const store=tx.objectStore("settings");
  if(value===null)store.delete("push_receiver_test");
  else store.put(value,"push_receiver_test");
  tx.oncomplete=resolve;
  tx.onerror=()=>reject(tx.error||new Error("Push receiver test write failed"));
 })}finally{db.close()}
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

const VL_CONTACT_REQUEST_DEDUP_DB="voicelink-contact-request-dedup-v1";
function vlOpenContactRequestDedupDb(){
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(VL_CONTACT_REQUEST_DEDUP_DB,1);
  request.onupgradeneeded=()=>{
   const db=request.result;
   if(!db.objectStoreNames.contains("shown"))db.createObjectStore("shown",{keyPath:"invitationId"});
  };
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error||new Error("Contact request dedup database open failed"));
 });
}
async function vlClaimContactRequestNotification(invitationId){
 if(typeof invitationId!=="string"||!/^[0-9a-f-]{36}$/i.test(invitationId))return true;
 const db=await vlOpenContactRequestDedupDb();
 try{
  return await new Promise((resolve,reject)=>{
   let claimed=false;
   const tx=db.transaction("shown","readwrite");
   const store=tx.objectStore("shown");
   const request=store.get(invitationId);
   request.onsuccess=()=>{
    if(request.result)return;
    claimed=true;
    store.put({invitationId,shownAt:Date.now()});
   };
   request.onerror=()=>{try{tx.abort()}catch{}};
   tx.oncomplete=()=>resolve(claimed);
   tx.onerror=()=>reject(tx.error||new Error("Contact request dedup transaction failed"));
   tx.onabort=()=>reject(tx.error||new Error("Contact request dedup transaction aborted"));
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
function vlIsActiveContactRecord(userId,contact){
 return vlIsContactUserId(userId)&&!!contact&&contact.user_id===userId&&
  typeof contact.invitation_id==="string"&&/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id);
}
function vlIsActivePairwiseContactRecord(surrogate,contact){
 return vlIsPairwiseSurrogate(surrogate)&&!!contact&&contact.contact_surrogate===surrogate&&
  typeof contact.conversation_context==="string"&&/^[0-9a-f]{64}$/.test(contact.conversation_context);
}
async function vlFindActiveContact(userId){
 const isPairwise=vlIsPairwiseSurrogate(userId);
 if(!isPairwise&&!vlIsContactUserId(userId))return null;
 let db;
 try{
  db=await new Promise((resolve,reject)=>{
   const request=indexedDB.open("voicelink-local");
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error||new Error("IndexedDB open failed"));
  });
  const storeName=isPairwise?"pairwise_contacts":"contacts";
  if(!db.objectStoreNames.contains(storeName))return null;
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction(storeName,"readonly");
   const request=tx.objectStore(storeName).get(userId);
   request.onsuccess=()=>{
    const contact=request.result;
    if(isPairwise){
     // Pairwise notifications are accepted only while the recipient still
     // has this opaque contact in the local pairwise address book.
     resolve(vlIsActivePairwiseContactRecord(userId,contact)
       ?{name:typeof contact.display_name==="string"?contact.display_name.trim():"",pairwise:true}
       :null);
     return;
    }
    // Legacy UUID contacts keep the existing active-contact validation rule.
    resolve(vlIsActiveContactRecord(userId,contact)?contact:null);
   };
   request.onerror=()=>reject(request.error||new Error("Contact lookup failed"));
  });
 }catch{return null}finally{db?.close()}
}
async function vlFindInvitationName(invitationId){
 if(typeof invitationId!=="string"||!/^[0-9a-f-]{36}$/i.test(invitationId))return "";
 let db;
 try{
  db=await new Promise((resolve,reject)=>{
   const request=indexedDB.open("voicelink-local");
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error||new Error("IndexedDB open failed"));
  });
  if(!db.objectStoreNames.contains("invitations"))return "";
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction("invitations","readonly");
   const request=tx.objectStore("invitations").get(invitationId);
   request.onsuccess=()=>resolve(typeof request.result?.local_contact_name==="string"?request.result.local_contact_name.trim():"");
   request.onerror=()=>reject(request.error||new Error("Invitation lookup failed"));
  });
 }catch{return ""}finally{db?.close()}
}
function vlNotificationTitle(data,name){
 if(data.event==="contact_request"){
  return (name||"Неизвестный контакт")+" откликнулся на ваше приглашение и добавил вас в контакты.";
 }
 return "VoiceLink";
}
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
 if(data.event==="contact_request"){
  const claimed=await vlClaimContactRequestNotification(data.invitation_id);
  if(!claimed){
   await vlWriteLog("contact_request_duplicate_ignored",{invitationId:data.invitation_id||null});
   return false;
  }
 }
 const localInvitationName=data.event==="contact_request"?await vlFindInvitationName(data.invitation_id):"";
 const senderName=data.event==="contact_request"&&typeof data.sender_name==="string"?data.sender_name.trim().slice(0,40):"";
 const name=data.event==="contact_request"?(localInvitationName||senderName):String(activeContact?.name||"").trim();
 await vlWriteLog("contact_lookup",{event:data.event,found:!!name,name:name||null});
 const options={
  body:vlNotificationBody(data,name),
  tag:data.event==="contact_request"&&typeof data.invitation_id==="string"?"voicelink-contact-request-"+data.invitation_id:"voicelink-"+String(data.event||"event")+"-"+String(data.sender_id||"unknown"),
  data:{voicelink:true,event:data.event||"",sender_id:data.sender_id||"",call_id:data.call_id||"",invitation_id:data.invitation_id||"",expires_at:data.expires_at||0}
 };
 await self.registration.showNotification(vlNotificationTitle(data,name),options);
  await vlWriteLog("notification_shown",{event:data.event,withName:!!name});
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
  const receiverTest=customEvent?await vlGetPushReceiverTest().catch(()=>null):null;
  if(receiverTest&&(data.call_id===receiverTest.call_id||(receiverTest.call_id==="*"&&data.sender_name==="Pairwise test"))){
   await vlSetPushReceiverTest(null).catch(()=>{});
   const testWindows=await self.clients.matchAll({type:"window",includeUncontrolled:true}).catch(()=>[]);
   if(pushStoreError){
    await vlWriteLog("push_test_store_failed",{callId:data.call_id,error:pushStoreError});
    for(const client of testWindows){
     try{client.postMessage({type:"VL_PUSH_TEST_RECEIVER_ERROR",call_id:data.call_id,error:pushStoreError})}catch{}
    }
    return;
   }
   await vlWriteLog("push_test_received",{callId:data.call_id,event:data.event,receivedAt:Date.now()});
   for(const client of testWindows){
    try{client.postMessage({type:"VL_PUSH_TEST_RECEIVED",call_id:data.call_id,event:data.event,received_at:Date.now()})}catch{}
   }
   return;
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
  // Contact-originated app events are displayable only while the sender
  // exists in this browser's active local address book. This gate is outside
  // the notification try/catch so no fallback path can bypass it.
  let activeContact=null;
  if(data.event!=="contact_request"){
   activeContact=await vlFindActiveContact(data.sender_id);
   if(!activeContact){
    await vlWriteLog("notification_suppressed_unknown_contact",{
     event:data.event,
     senderIdSuffix:typeof data.sender_id==="string"?data.sender_id.slice(-8):null
    });
    return;
   }
  }
  try{
   const suppressed=await vlShouldSuppressNotification(data,windows);
   if(suppressed){await vlWriteLog("notification_suppressed",{event:data.event});return;}
   await vlShowCustomNotification(data,activeContact);
  }catch(error){
   await vlWriteLog("notification_error",{event:data.event,error:String(error?.message||error)});
   // The active-contact gate above has already succeeded for contact events.
   // Keep app events out of OneSignal's generic notification path.
   try{await self.registration.showNotification(vlNotificationTitle(data,activeContact?.name||""),{
    body:vlNotificationBody(data,activeContact?.name||""),
    tag:data.event==="contact_request"&&typeof data.invitation_id==="string"?"voicelink-contact-request-"+data.invitation_id:"voicelink-event-"+String(data.event||"unknown")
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
  if(data.event==="new_message"&&(vlIsContactUserId(data.sender_id)||vlIsPairwiseSurrogate(data.sender_id))){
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
 if(event.data?.type==="VL_SET_PUSH_RECEIVER_TEST"){
  const value=event.data.value;
  event.waitUntil((async()=>{
   if(value===null){await vlSetPushReceiverTest(null)}
   else{
    if(!value||typeof value.call_id!=="string"||(value.call_id!=="*"&&!/^[0-9a-f-]{36}$/i.test(value.call_id))||
       !Number.isFinite(value.expires_at)||value.expires_at<Date.now()||value.expires_at>Date.now()+600000)throw new Error("Invalid push receiver test");
    await vlSetPushReceiverTest({call_id:value.call_id,expires_at:value.expires_at});
   }
   event.source?.postMessage({type:"VL_PUSH_RECEIVER_TEST_CONFIGURED",call_id:value?.call_id||null});
  })().catch(error=>event.source?.postMessage({type:"VL_PUSH_RECEIVER_TEST_CONFIG_ERROR",error:String(error?.message||error)})));
  return;
 }
 if(event.data?.type==="VL_GET_SW_STATUS"){
  event.source?.postMessage({type:"VL_SW_STATUS",requestRole:event.data.role||"unknown",workerBuild:"2026-12-17-active-contact-notification-filter-1",scriptURL:self.location.href,scope:self.registration.scope});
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
  await vlWriteLog("install_skip_waiting_requested",{build:"2026-12-17-active-contact-notification-filter-1"});
  await self.skipWaiting();
 })());
});

self.addEventListener("activate",event=>{
 event.waitUntil((async()=>{
  await self.clients.claim();
  await vlWriteLog("worker_activated",{build:"2026-12-17-active-contact-notification-filter-1"});
 })());
});

// Register our handler BEFORE loading OneSignal. Event listeners run in
// registration order, so VoiceLink can stop SDK handling for its own events.
// For all other pushes we leave propagation untouched and OneSignal handles them.
self.addEventListener("push",vlHandlePush);

// OneSignal's worker API does not expose a supported push-listener hook.
// Do not inspect or remove its private listener: intercept app events above.
importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");

void vlWriteLog("worker_loaded",{pushHandlerRegisteredBeforeOneSignal:true});
