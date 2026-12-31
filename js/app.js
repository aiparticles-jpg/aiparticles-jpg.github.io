import { WebRtcAudio } from "./webrtc.js?v=49";
import { sortContactsByActivity } from "./supabase-contact-activity.mjs?v=1";
import { initializeLocalStore, saveMyInvitation, getMyInvitation, clearMyInvitation, getPairwiseContact, getPairwiseCallState, getLocalPairwiseContacts, getPairwiseSequenceState, getPairwiseTransportSequenceState, getPairwiseInboxCursor, listIssuedPairwiseInvitations, deleteIssuedPairwiseInvitation, savePairwiseContact, appendPairwiseInvitationHash, saveIssuedPairwiseInvitation, touchPairwiseContactActivity, deletePairwiseContact, savePairwisePushPermission, listPairwiseConversationEvents, listPairwiseCallHistory, addPairwiseCallHistoryEntry, setPairwiseCallState } from "./local-store.js?v=102";
import { createPairwiseInvitation, hashPairwiseInvitationId, inspectPairwiseInvitation, revokePairwiseInvitation } from "./pairwise-identity-client.mjs?v=28";
import { sendPairwisePushEvent } from "./pairwise-push-client.mjs?v=5";
import { decodePairwiseInvitationInput, encodePairwiseInvitationUrl, resolveRedeemedPairwiseContact, redeemExistingPairwiseInvitation } from "./pairwise-invitation-flow-v2.mjs?v=32";
import { loginOneSignalUser, getOneSignalPushDiagnostics, getOneSignalSubscriptionId, prepareOneSignalPushSubscription, enableOneSignalPush } from "./onesignal.js?v=14";
import { registerOwnSignedEncryptedPushTarget, getCachedOwnSignedEncryptedPushTarget } from "./signed-encrypted-push-target-client.mjs?v=5";
import { getSupabaseIdentity, getSupabaseClient, submitSupabaseDiagnosticSnapshot } from "./supabase-client.js?v=22";
import { collectKeyInventory, fingerprintKeyMaterial } from "./key-diagnostics.mjs?v=4";
import { createPairwiseCallSignalingTransport } from "./pairwise-call-signaling-v2.mjs?v=2";
import { normalizePairwiseContactName, resolvePairwiseContactNameState, hasPairwiseContactNameConflict } from "./pairwise-contact-name-domain.mjs?v=6";
import { acquirePairwiseCallTabLock } from "./pairwise-call-lock-v2.mjs?v=3";
import { createPairwiseOutgoingCallState, isRestorableIncomingCallState } from "./pairwise-call-domain-v2.mjs?v=4";
import { createDiagnosticEventQueue, DIAGNOSTIC_EVENT_QUEUE_LIMIT } from "./diagnostic-event-queue.mjs?v=1";
import { runPairwiseContactImportStep } from "./pairwise-contact-import-diagnostics.mjs?v=2";
import { findDiagnosticContact, summarizeDiagnosticInvitations, countDiagnosticContactRedemptions } from "./diagnostic-contact-summary.mjs?v=1";
import { inspectPostQuantumCapabilities, inspectPqCryptaTls } from "./post-quantum-diagnostics.mjs?v=2";

const $=id=>document.getElementById(id);
const els={
 contactList:$("contacts-list"),appNotice:$("app-notice"),supabaseStatus:$("supabase-status"),renderStatus:$("render-status"),serviceWorkerStatus:$("service-worker-status"),inboxWorkerStatus:$("inbox-worker-status"),webPushStatus:$("web-push-status"),pushPermissionHint:$("push-permission-hint"),profileNotificationsSection:$("profile-notifications-section"),enablePush:$("enable-push"),profileDockButton:$("profile-dock-button"),profileDockLabel:$("profile-dock-label"),profileScreen:$("profile-screen"),profileScreenBack:$("profile-screen-back"),invitationScreen:$("invitation-screen"),invitationScreenBack:$("invitation-screen-back"),invitationScreenStatus:$("invitation-screen-status"),ownInvitationScreen:$("own-invitation-screen"),ownInvitationScreenBack:$("own-invitation-screen-back"),ownInvitationStatusTitle:$("own-invitation-status-title"),ownInvitationStatusDescription:$("own-invitation-status-description"),ownInvitationRevoke:$("own-invitation-revoke"),ownInvitationRevokeConfirmation:$("own-invitation-revoke-confirmation"),ownInvitationRevokeConfirm:$("own-invitation-revoke-confirm"),ownInvitationRevokeCancel:$("own-invitation-revoke-cancel"),ownInvitationActionStatus:$("own-invitation-action-status"),diagnosticDockButton:$("diagnostic-dock-button"),debugMode:$("debug-mode"),diagnosticScreen:$("diagnostic-screen"),diagnosticScreenBack:$("diagnostic-screen-back"),diagnosticUploadStatus:$("diagnostic-upload-status"),addContactFab:$("add-contact-fab"),moreContactsScreen:$("more-contacts-screen"),moreContactsScreenBack:$("more-contacts-screen-back"),moreContactsCreateInvite:$("more-contacts-create-invite"),moreContactsInvitationStatus:$("more-contacts-invitation-status"),moreContactsContactName:$("more-contacts-contact-name"),moreContactsAddByInvitation:$("more-contacts-add-by-invitation"),moreContactsResponseDisplayNameSection:$("more-contacts-response-display-name-section"),moreContactsResponseDisplayName:$("more-contacts-response-display-name"),moreContactsSaveResponseDisplayName:$("more-contacts-save-response-display-name"),moreContactsSaveResponseDisplayNameLabel:$("more-contacts-save-response-display-name-label"),addByInvitationScreen:$("add-by-invitation-screen"),addByInvitationScreenBack:$("add-by-invitation-screen-back"),addContactScreen:$("add-contact-screen"),addContactScreenBack:$("add-contact-screen-back"),firstContactWelcome:$("first-contact-welcome"),contactListItems:$("contacts-list-items"),contactSearch:$("contact-search"),contactSearchClear:$("contact-search-clear"),contactListEmpty:$("contacts-list-empty"),contactsCount:$("contacts-count"),contactScreen:$("contact-screen"),contactScreenBack:$("contact-screen-back"),contactScreenHeader:$("contact-screen-header"),contactScreenHeaderPlaceholder:$("contact-screen-header-placeholder"),callScreen:$("call-screen"),callScreenAvatar:$("call-screen-avatar"),callScreenName:$("call-screen-name"),callScreenStatus:$("call-screen-status"),contactScreenAvatar:$("contact-screen-avatar"),contactScreenName:$("contact-screen-name"),contactScreenCall:$("contact-screen-call"),callError:$("call-error-message"),answerIncoming:$("answer-incoming"),contactScreenMenu:$("contact-screen-menu"),openContactEdit:$("open-contact-edit"),openContactDelete:$("open-contact-delete"),contactEditScreen:$("contact-edit-screen"),contactEditScreenBack:$("contact-edit-screen-back"),contactDeleteScreen:$("contact-delete-screen"),contactDeleteScreenBack:$("contact-delete-screen-back"),contactDeleteName:$("contact-delete-name"),confirmDeleteContact:$("confirm-delete-contact"),cancelDeleteContact:$("cancel-delete-contact"),brandAbout:$("brand-about"),headerMenu:$("header-menu"),openAboutScreen:$("open-about-screen"),openSettingsScreen:$("open-settings-screen"),aboutScreen:$("about-screen"),aboutScreenBack:$("about-screen-back"),settingsScreen:$("settings-screen"),settingsScreenBack:$("settings-screen-back"),peer:$("peer-contact"),connect:$("connect"),dismissIncoming:$("dismiss-incoming"),rejectIncoming:$("reject-incoming"),contactEditTools:$("contact-edit-tools"),editContactName:$("edit-contact-name"),editContactNameStatus:$("edit-contact-name-status"),saveContactName:$("save-contact-name"),saveContactNameStatus:$("save-contact-name-status"),indicator:$("connection-indicator"),
 
 transport:$("transport-label"),tcp:$("tcp-fallback"),hangup:$("hangup"),micToggle:$("mic-toggle"),speakerToggle:$("speaker-toggle"),cameraToggle:$("camera-toggle"),cameraSwitch:$("camera-switch"),
 audio:$("remote-audio"),remoteVideo:$("remote-video"),localVideo:$("local-video"),callVideoStage:$("call-video-stage"),remoteVideoPlaceholder:$("remote-video-placeholder"),pilot:$("diagnostic-pilot"),cameraPilot:$("diagnostic-camera-pilot"),error:$("error-message"),debugLog:$("debug-log"),swDebugLog:$("sw-debug-log"),
 copyDebugLog:$("copy-debug-log"),copySwDebugLog:$("copy-sw-debug-log"),debugLogSearch:$("debug-log-search"),debugLogSearchClear:$("debug-log-search-clear"),swDebugLogSearch:$("sw-debug-log-search"),swDebugLogSearchClear:$("sw-debug-log-search-clear"),debugUrl:$("debug-url"),debugState:$("debug-state"),oneSignalStatus:$("onesignal-status"),cameraDevicesStatus:$("camera-devices-status"),cameraDevicesList:$("camera-devices-list"),microphoneDevicesStatus:$("microphone-devices-status"),microphoneDevicesList:$("microphone-devices-list"),refreshCameraDevices:$("refresh-camera-devices"),diagnosticContactSearch:$("diagnostic-contact-search"),diagnosticContactSearchClear:$("diagnostic-contact-search-clear"),diagnosticContactsStatus:$("diagnostic-contacts-status"),diagnosticContactDetails:$("diagnostic-contact-details"),diagnosticPqcStatus:$("diagnostic-pqc-status"),diagnosticPqcDetails:$("diagnostic-pqc-details"),
  contactTools:$("contact-tools"),contactInvitationEntry:$("contact-invitation-entry"),contactInvitationDetails:$("contact-invitation-details"),contactPackage:$("contact-package"),contactPackageStatus:$("contact-package-status"),pasteContact:$("paste-contact"),contactName:$("contact-name"),contactNameStatus:$("contact-name-status"),responseDisplayName:$("response-display-name"),saveResponseDisplayName:$("save-response-display-name"),saveResponseDisplayNameLabel:$("save-response-display-name-label"),responseDisplayNameSection:$("response-display-name-section"),importContact:$("import-contact"),importContactStatus:$("import-contact-status"),scanQr:$("scan-qr"),qrVideo:$("qr-video"),qrStatus:$("qr-status"),profileDisplayName:$("profile-display-name"),inviteUrl:$("invite-url"),copyInviteInline:$("copy-invite-inline"),inviteQr:$("invite-qr"),shareInvite:$("share-invite"),chatEvents:$("chat-events"),chatComposer:$("chat-composer"),chatMessage:$("chat-message"),sendChatMessage:$("send-chat-message")
};
const contactOverlayScreens=[
 els.profileScreen,els.invitationScreen,els.ownInvitationScreen,els.diagnosticScreen,els.moreContactsScreen,els.addByInvitationScreen,els.addContactScreen,
 els.contactScreen,els.contactEditScreen,els.contactDeleteScreen,
 els.aboutScreen,els.settingsScreen
];
function syncContactScreenOpenClass(){
 const hasOpenScreen=contactOverlayScreens.some(screen=>screen&&!screen.classList.contains("hidden"));
 document.body.classList.toggle("contact-screen-open",hasOpenScreen);
}
// Keep the body state aligned even when an overlay is hidden by a path that
// does not call its dedicated close handler.
if(typeof MutationObserver!=="undefined"){
 const contactOverlayObserver=new MutationObserver(syncContactScreenOpenClass);
 for(const screen of contactOverlayScreens){
  if(screen)contactOverlayObserver.observe(screen,{attributes:true,attributeFilter:["class"]});
 }
}
syncContactScreenOpenClass();
window.voicelinkIsReadingChat=senderId=>
 document.visibilityState==="visible"&&
 !els.contactScreen.classList.contains("hidden")&&
 els.callScreen.classList.contains("hidden")&&
 els.profileScreen.classList.contains("hidden")&&
 els.invitationScreen.classList.contains("hidden")&&
 els.diagnosticScreen.classList.contains("hidden")&&
 els.moreContactsScreen.classList.contains("hidden")&&
 els.addByInvitationScreen.classList.contains("hidden")&&
 els.addContactScreen.classList.contains("hidden")&&
 els.ownInvitationScreen.classList.contains("hidden")&&
 els.aboutScreen.classList.contains("hidden")&&
 els.settingsScreen.classList.contains("hidden")&&
 els.contactEditScreen.classList.contains("hidden")&&
 els.contactDeleteScreen.classList.contains("hidden")&&
 els.peer.value===senderId;
const PROFILE_DISPLAY_NAME_KEY="vl.profileDisplayName.v1";
function getProfileDisplayName(){return String(els.profileDisplayName.value||"").trim().slice(0,40)}
function persistProfileDisplayName(){
 const value=getProfileDisplayName();
 try{if(value)localStorage.setItem(PROFILE_DISPLAY_NAME_KEY,value);else localStorage.removeItem(PROFILE_DISPLAY_NAME_KEY)}
 catch(error){debug("Не удалось сохранить имя профиля: "+(error.message||String(error)))}
 return value;
}
try{els.profileDisplayName.value=localStorage.getItem(PROFILE_DISPLAY_NAME_KEY)||""}catch{els.profileDisplayName.value=""}
let qrStream=null,qrScanActive=false;
let originalEditContactName="";
let editContactNameConflict=false,editContactNameCheckPending=false,editContactNameCheckRevision=0;
const state={secure:null,webrtc:null,supabaseUserId:null,role:null,peerPresent:false,connecting:false,hangingUp:false,disconnectTimer:null,callStarted:false,answeringCall:false,editingName:false,incomingCall:false,incomingTimer:null,callAttemptTimer:null,callAttemptSid:null,callTimer:null,outgoingCall:false,outgoingCallExpiresAt:null,ringingKind:null,ringContext:null,ringPulseTimer:null,ringOscillators:[],ringMasterGain:null,ringAnalyser:null,ringDiagnosticTimers:[],ringDiagnosticDone:false,ringResumePromise:null,callPeer:"",callPeerLabel:"",callReturnFocus:null,pairwiseCall:null,micMuted:false,speakerOutputId:null,audioOutputCount:null,audioOutputCheckPending:false};

const APP_VERSION_CHECK_INTERVAL_MS=24*60*60*1000;
const APP_VERSION_LAST_CHECK_KEY="vl.appVersionLastCheck.v1";
let appVersionCheckRunning=false;
let appVersionReloadPending=false;
let appVersionLastCheckAt=0;
function isVoiceLinkCallActive(){
 return !!(state.connecting||state.hangingUp||state.peerPresent||state.callStarted||
  state.answeringCall||state.outgoingCall||state.incomingCall||
  state.pairwiseCall);
}
function shouldCheckPublishedAppVersion(){
 try{
  const stored=Number(localStorage.getItem(APP_VERSION_LAST_CHECK_KEY)||0);
  const last=Math.max(Number.isFinite(stored)?stored:0,appVersionLastCheckAt);
  return !last||Date.now()-last>=APP_VERSION_CHECK_INTERVAL_MS;
 }catch{return true}
}
async function checkPublishedAppVersion(force=false){
 if(appVersionCheckRunning||(!force&&!shouldCheckPublishedAppVersion()))return;
 appVersionCheckRunning=true;
 appVersionLastCheckAt=Date.now();
 try{localStorage.setItem(APP_VERSION_LAST_CHECK_KEY,String(appVersionLastCheckAt))}catch{}
 try{
  const endpoint=new URL("../version.json",import.meta.url);
  endpoint.searchParams.set("check",String(Date.now()));
  const response=await fetch(endpoint,{cache:"no-store",headers:{"Cache-Control":"no-cache"}});
  if(!response.ok)throw new Error("HTTP "+response.status);
  const published=await response.json();
  if(typeof published.version!=="string"||!published.version.trim())throw new Error("Некорректный version.json");
  const current=(document.getElementById("app-version")?.textContent||"").replace("Версия ","").trim();
  if(!current||published.version===current)return;
  appVersionReloadPending=true;
  debug("Опубликована новая версия VoiceLink "+published.version+" (текущая "+current+").");
  if(!isVoiceLinkCallActive())window.location.reload();
 }catch(error){
  debug("Проверка новой версии пока не удалась: "+(error.message||String(error)));
 }finally{appVersionCheckRunning=false}
}
function handleAppVersionTabActivation(){
 if(document.visibilityState!=="visible")return;
 if(appVersionReloadPending){
  if(!isVoiceLinkCallActive())window.location.reload();
  return;
 }
 /* Push capabilities are exchanged once during invitation redemption / first-message bootstrap. */
 void checkPublishedAppVersion();
}
function startAppVersionWatcher(){
 document.addEventListener("visibilitychange",handleAppVersionTabActivation);
 window.addEventListener("focus",handleAppVersionTabActivation);
 // Every page load checks immediately; returning to an open tab is limited to once per 24 hours.
 void checkPublishedAppVersion(true);
}

let diagnosticReportStartedPerf=null;
const diagnosticLogAutoFollow={main:true,serviceWorker:true};
const MAX_DIAGNOSTIC_LOG_LINES=DIAGNOSTIC_EVENT_QUEUE_LIMIT;
const diagnosticLogSources=new WeakMap();
function getDiagnosticLogQueue(element){
 if(!element)return createDiagnosticEventQueue();
 let queue=diagnosticLogSources.get(element);
 if(!queue){queue=createDiagnosticEventQueue();diagnosticLogSources.set(element,queue);}
 return queue;
}
function getDiagnosticLogEntries(element){
 return getDiagnosticLogQueue(element).toArray();
}
function renderDiagnosticLog(element,searchInput,clearButton){
 if(!element)return;
 const entries=getDiagnosticLogEntries(element);
 const query=String(searchInput?.value||"").trim().toLocaleLowerCase("ru");
 if(clearButton)clearButton.classList.toggle("hidden",!searchInput?.value);
 const lines=query?entries.filter(line=>line.toLocaleLowerCase("ru").includes(query)):entries;
 element.textContent=lines.join("\n")||(query?"Совпадений не найдено.":"");
}
function setDiagnosticLogEntries(element,entries,searchInput,clearButton){
 if(!element)return;
 getDiagnosticLogQueue(element).replace(entries);
 renderDiagnosticLog(element,searchInput,clearButton);
}
function setDiagnosticLogText(element,value,searchInput,clearButton){
 const text=String(value??"");
 const entries=text?text.split("\n"):[];
 setDiagnosticLogEntries(element,entries,searchInput,clearButton);
}
function appendBoundedDiagnosticLine(element,line,placeholders=[],searchInput,clearButton){
 if(!element)return;
 const queue=getDiagnosticLogQueue(element);
 if(placeholders.includes(queue.toString()))queue.clear();
 queue.push(String(line));
 renderDiagnosticLog(element,searchInput,clearButton);
}
function scrollDiagnosticLogToBottom(element){
 if(element)element.scrollTop=element.scrollHeight;
}
function disableDiagnosticLogAutoFollow(){
 diagnosticLogAutoFollow.main=false;
 diagnosticLogAutoFollow.serviceWorker=false;
}
for(const logElement of [els.debugLog,els.swDebugLog]){
 if(!logElement)continue;
 for(const eventName of ["wheel","touchstart","pointerdown","keydown"]){
  logElement.addEventListener(eventName,disableDiagnosticLogAutoFollow,{passive:eventName!=="keydown"});
 }
}
function resetDiagnosticLogAutoFollow(){
 diagnosticLogAutoFollow.main=true;
 diagnosticLogAutoFollow.serviceWorker=true;
 requestAnimationFrame(()=>{
  scrollDiagnosticLogToBottom(els.debugLog);
  scrollDiagnosticLogToBottom(els.swDebugLog);
 });
}
function formatDiagnosticLogTimestamp(date,elapsedMs){
 const time=date.toLocaleTimeString("ru-RU",{hour12:false});
 return "["+time+"."+String(date.getMilliseconds()).padStart(3,"0")+" (+"+(Math.max(0,elapsedMs)/1000).toFixed(3)+"s)]";
}
async function copyDiagnosticLog(element,button){
 const value=(element?getDiagnosticLogEntries(element).join("\n"):null)?.trim();
 if(!value)return;
 const copiedAt=new Date().toLocaleString("ru-RU",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false});
 const elapsedMs=Math.max(0,Math.round(performance.now()));
 const elapsedSeconds=Math.floor(elapsedMs/1000);
 const elapsedSinceStart="+"+String(Math.floor(elapsedSeconds/3600)).padStart(2,"0")+":"+String(Math.floor((elapsedSeconds%3600)/60)).padStart(2,"0")+":"+String(elapsedSeconds%60).padStart(2,"0")+"."+String(elapsedMs%1000).padStart(3,"0");
 const textToCopy="\n"+value+"\n(Скопировано: "+copiedAt+"; с запуска: "+elapsedSinceStart+")\n\n";
 try{
  if(navigator.clipboard?.writeText){
   await navigator.clipboard.writeText(textToCopy);
  }else{
   const temporary=document.createElement("textarea");
   temporary.value=textToCopy;
   temporary.setAttribute("readonly","");
   temporary.style.position="fixed";temporary.style.opacity="0";
   document.body.appendChild(temporary);temporary.select();
   const copied=document.execCommand("copy");temporary.remove();
   if(!copied)throw Error("Копирование не поддерживается браузером.");
  }
  const originalTitle=button.title,originalLabel=button.getAttribute("aria-label");
  button.title="Скопировано";button.setAttribute("aria-label","Скопировано");
  button.disabled=true;
  window.setTimeout(()=>{button.title=originalTitle;button.setAttribute("aria-label",originalLabel||originalTitle);button.disabled=false},1200);
 }catch(error){
  debug("Не удалось скопировать журнал: "+(error.message||String(error)));
 }
}
function notifyServiceWorkerDiagnosticMode(enabled){
 if(!("serviceWorker" in navigator))return;
 const send=worker=>{try{worker?.postMessage({type:"VL_SET_DIAGNOSTIC_MODE",enabled:!!enabled})}catch{}};
 send(navigator.serviceWorker.controller);
 navigator.serviceWorker.getRegistration().then(reg=>{send(reg?.active);send(reg?.waiting);send(reg?.installing)}).catch(()=>{});
}
function getBrowserDiagnosticName(){
 const ua=navigator.userAgent||"";
 if(/EdgA?\//.test(ua))return "Microsoft Edge";
 if(/OPR\//.test(ua)||/Opera/.test(ua))return "Opera";
 if(/SamsungBrowser\//.test(ua))return "Samsung Internet";
 if(/Firefox\//.test(ua)||/FxiOS\//.test(ua))return "Firefox";
 if(/CriOS\//.test(ua))return "Google Chrome (iOS)";
 if(/Chrome\//.test(ua))return "Google Chrome";
 if(/Safari\//.test(ua))return "Safari";
 return "Не определён (UA: "+ua.slice(0,100)+")";
}
function debug(message){
 if(!els.debugMode?.checked)return;
 const now=new Date();
 const perfNow=performance.now();
 if(diagnosticReportStartedPerf===null){
  diagnosticReportStartedPerf=perfNow;
  if(getDiagnosticLogEntries(els.debugLog).join("\n")==="Ожидаем подключения. Здесь появятся события защищённого канала.")setDiagnosticLogText(els.debugLog,"",els.debugLogSearch,els.debugLogSearchClear);
 }
 const timestamp=formatDiagnosticLogTimestamp(now,perfNow-diagnosticReportStartedPerf);
 appendBoundedDiagnosticLine(els.debugLog,timestamp+" "+message,["Ожидаем подключения. Здесь появятся события защищённого канала.","Диагностика выключена. Новые записи не сохраняются."],els.debugLogSearch,els.debugLogSearchClear);
 if(diagnosticLogAutoFollow.main)scrollDiagnosticLogToBottom(els.debugLog);
}

window.addEventListener("voicelink:onesignal-status",event=>{
 if(els.oneSignalStatus&&event.detail?.text)els.oneSignalStatus.textContent=event.detail.text;
 updateWebPushStatus();
});
window.addEventListener("voicelink:onesignal-trace",event=>{
 const detail=event.detail||{};
 const safe={...detail};
 delete safe.at;
 debug("[OneSignal diagnostic] "+String(safe.stage||"event")+" "+JSON.stringify(safe));
});
function setStatus(title,text,kind="idle"){
 els.indicator.className="status-pill status-"+kind;
 els.indicator.textContent=({idle:"Не подключено",wait:"Ожидание",live:"На связи",error:"Проблема"})[kind]||kind;
}
function showError(message){
 const target=els.callScreen&&!els.callScreen.classList.contains("hidden")?els.callError:els.error;
 target.textContent=message;target.classList.remove("hidden");debug("ОШИБКА: "+message);
}
function clearError(){
 for(const target of [els.error,els.callError])if(target){target.textContent="";target.classList.add("hidden")}
}
function clearInlineStatus(element){element.textContent="";element.classList.remove("hint-error")}
function setInlineStatus(element,message,isError=false){
 const screen=element.closest('[role="dialog"]');
 if(screen?.classList.contains("hidden"))return false;
 element.textContent=message;element.classList.toggle("hint-error",isError);return true;
}
let appNoticeTimer=null;
function showAppNotice(message,isError=false){
 if(!els.appNotice)return;
 if(appNoticeTimer!==null)clearTimeout(appNoticeTimer);
 els.appNotice.textContent=message;
 els.appNotice.classList.toggle("hint-error",isError);
 els.appNotice.classList.remove("hidden");
 appNoticeTimer=window.setTimeout(()=>{els.appNotice.classList.add("hidden");els.appNotice.textContent="";appNoticeTimer=null},10000);
}
function setServiceStatus(element,message){if(element)element.textContent=message}
function isIOSDevice(){
 const ua=navigator.userAgent||"";
 return /iPhone|iPad|iPod/i.test(ua)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
}
function isIOSHomeScreenApp(){
 return isIOSDevice()&&(navigator.standalone===true||window.matchMedia?.("(display-mode: standalone)")?.matches===true);
}
function syncProfileNotificationsSection(){
 if(!els.profileNotificationsSection)return;
 const hintHidden=!els.pushPermissionHint||els.pushPermissionHint.classList.contains("hidden");
 const buttonHidden=!els.enablePush||els.enablePush.classList.contains("hidden");
 els.profileNotificationsSection.classList.toggle("hidden",hintHidden&&buttonHidden);
}
function updatePushPermissionHint(){
 if(!els.pushPermissionHint)return;
 if(isIOSDevice()&&!isIOSHomeScreenApp()){
  els.pushPermissionHint.textContent="Чтобы включить push-уведомления на iPhone/iPad, добавьте VoiceLink на экран «Домой»: откройте меню «Поделиться» → «На экран Домой», затем запустите VoiceLink с новой иконки. В обычной вкладке браузера iOS Web Push недоступен.";
  els.pushPermissionHint.classList.remove("hidden");els.enablePush?.classList.add("hidden");syncProfileNotificationsSection();return;
 }
 if(!("Notification" in window)){
  els.pushPermissionHint.textContent="Этот браузер не поддерживает push-уведомления.";
  els.pushPermissionHint.classList.remove("hidden");els.enablePush?.classList.add("hidden");syncProfileNotificationsSection();return;
 }
 const permission=Notification.permission;
 if(permission==="granted"){
  els.pushPermissionHint.classList.add("hidden");els.enablePush?.classList.add("hidden");
 }else if(permission==="denied"){
  els.enablePush?.classList.remove("hidden");
  const label=els.enablePush?.querySelector(".button-label");if(label)label.textContent="Как разрешить уведомления";
  els.pushPermissionHint.textContent="Уведомления для VoiceLink запрещены браузером. Нажмите кнопку, чтобы увидеть, где изменить это разрешение.";
  els.pushPermissionHint.classList.remove("hidden");
 }else{
  const label=els.enablePush?.querySelector(".button-label");if(label)label.textContent="Включить уведомления";
  els.pushPermissionHint.textContent="Push-уведомления необязательны. Нажмите «Включить уведомления», чтобы разрешить их в браузере.";
  els.pushPermissionHint.classList.remove("hidden");els.enablePush?.classList.remove("hidden");
 }
 syncProfileNotificationsSection();
}
let oneSignalIdentityReady=false;
const ownPushTargetPreparationByIdentity=new Map();
async function ensureOwnSignedEncryptedPushTarget(subscriptionId){
 if(!state.supabaseUserId)throw new Error("Supabase Auth identity is not ready; push registration was not started.");
 if(typeof subscriptionId!=="string"||!subscriptionId)return null;
 const userId=state.supabaseUserId;
 const key=userId.toLowerCase()+":"+subscriptionId.toLowerCase();
 if(ownPushTargetPreparationByIdentity.has(key))return ownPushTargetPreparationByIdentity.get(key);
 const operation=(async()=>{
  await initializeLocalStore();
  const cached=await getCachedOwnSignedEncryptedPushTarget(userId,subscriptionId);
  if(cached)return cached;
  return registerOwnSignedEncryptedPushTarget(userId,subscriptionId);
 })();
 ownPushTargetPreparationByIdentity.set(key,operation);
 try{return await operation}
 catch(error){
  if(ownPushTargetPreparationByIdentity.get(key)===operation)ownPushTargetPreparationByIdentity.delete(key);
  throw error;
 }
}
function handleOneSignalSubscriptionReady(subscriptionId){
 if(!state.supabaseUserId||!oneSignalIdentityReady)return;
 void ensureOwnSignedEncryptedPushTarget(subscriptionId).then(target=>{
  if(target)debug("[OneSignal registration] Render encrypted push target ready.");
 }).catch(error=>{
  debug("[OneSignal registration] Render registration failed; "+String(error?.name||"Error")+": "+String(error?.message||error).slice(0,180)+".");
 });
}
let pushPermissionRequestInFlight=null;
async function requestPushPermissionForAction(action){
 if(!("Notification" in window))return null;
 if(pushPermissionRequestInFlight)return pushPermissionRequestInFlight;
 const operation=(async()=>{
  debug("[OneSignal permission] action="+action+"; Supabase identity present="+!!state.supabaseUserId+".");
  try{
   if(isIOSHomeScreenApp()&&!oneSignalIdentityReady){
    showAppNotice("Подождите завершения подготовки уведомлений и нажмите «Включить уведомления» ещё раз.");
    return null;
   }
   if(!oneSignalIdentityReady){
    await loginOneSignalUser(state.supabaseUserId);
    oneSignalIdentityReady=true;
   }
   await enableOneSignalPush();
   if(Notification.permission!=="granted")return null;
   const subscriptionId=await getOneSignalSubscriptionId();
   if(subscriptionId)handleOneSignalSubscriptionReady(subscriptionId);
   return true;
  }catch(error){
   if(Notification.permission==="denied")showAppNotice("Уведомления для VoiceLink запрещены браузером. Откройте настройки этого сайта, найдите разрешение «Уведомления» и выберите «Разрешить», затем вернитесь в VoiceLink.");
   debug("[OneSignal permission/registration] "+action+" did not complete; "+String(error?.name||"Error")+": "+String(error?.message||error).slice(0,180)+".");
   return null;
  }finally{
   updateWebPushStatus();updatePushPermissionHint();
  }
 })();
 pushPermissionRequestInFlight=operation;
 try{return await operation}
 finally{if(pushPermissionRequestInFlight===operation)pushPermissionRequestInFlight=null}
}
function updateWebPushStatus(){
 if(isIOSDevice()&&!isIOSHomeScreenApp()){
  setServiceStatus(els.webPushStatus,"Требуется добавить на экран Домой");
  return;
 }
 const permission="Notification" in window?Notification.permission:"unsupported";
 const label=permission==="granted"?"Разрешены":permission==="denied"?"Запрещены":permission==="default"?"Ожидают разрешения":"Не поддерживается";
 setServiceStatus(els.webPushStatus,label);
}
function wakeRenderBackend(){
 const url="https://signal-backend-9tai.onrender.com/api/health";
 void fetch(url,{method:"GET",mode:"cors",credentials:"omit",cache:"no-store",keepalive:true})
  .catch(error=>debug("[Render wake] health request failed; "+String(error?.name||"Error")+": "+String(error?.message||error).slice(0,140)+"."));
}
async function checkServiceWorkerAvailability(){
 if(!("serviceWorker" in navigator)){setServiceStatus(els.serviceWorkerStatus,"Не поддерживается");return}
 try{
  const registration=await navigator.serviceWorker.getRegistration("/");
  setServiceStatus(els.serviceWorkerStatus,registration?.active?"Активен":registration?"Зарегистрирован, запускается":"Не зарегистрирован");
 }catch(error){setServiceStatus(els.serviceWorkerStatus,"Ошибка проверки")}
}
function updateCallVideoStage(){
 const localActive=!!state.webrtc?.videoEnabled;
 const remoteStream=els.remoteVideo.srcObject;
 const remoteTracks=remoteStream?.getVideoTracks?.()||[];
 const remoteTrack=remoteTracks.find(track=>track.readyState==="live");
 // A negotiated recvonly/sendrecv video m-line creates a remote MediaStreamTrack
 // even when the peer has not enabled its camera. A muted track is only a
 // reserved receiver, not an attempt to connect video.
 const remoteActive=!!remoteTrack&&!remoteTrack.muted&&remoteVideoFramePresented&&els.remoteVideo.videoWidth>0&&els.remoteVideo.videoHeight>0;
 const stageVisible=localActive||remoteActive;
 els.callVideoStage.classList.toggle("hidden",!stageVisible);
 els.remoteVideo.classList.toggle("hidden",!remoteActive);
 els.remoteVideoPlaceholder.classList.toggle("hidden",remoteActive);
 els.localVideo.classList.toggle("hidden",!localActive);
 els.remoteVideoPlaceholder.textContent=localActive?"Ожидаем видео собеседника":"Видео собеседника выключено";
 const transceivers=state.webrtc?.pc?.getTransceivers?.()||[];
 const videoTransceivers=transceivers.filter(item=>item.receiver?.track?.kind==="video"||item.sender?.track?.kind==="video").map(item=>({
  mid:item.mid??"pending",direction:item.direction,currentDirection:item.currentDirection||"pending",
  senderTrack:item.sender?.track?{id:item.sender.track.id,readyState:item.sender.track.readyState,enabled:item.sender.track.enabled}:null,
  receiverTrack:item.receiver?.track?{id:item.receiver.track.id,readyState:item.receiver.track.readyState,muted:item.receiver.track.muted,enabled:item.receiver.track.enabled}:null
 }));
 const localTracks=state.webrtc?.videoStream?.getVideoTracks?.()||[];
 const quality=els.remoteVideo.getVideoPlaybackQuality?.();
 const videoState={
  localVideoEnabled:localActive,
  localTracks:localTracks.map(track=>({id:track.id,readyState:track.readyState,enabled:track.enabled,muted:track.muted})),
  remoteTracks:remoteTracks.map(track=>({id:track.id,readyState:track.readyState,muted:track.muted,enabled:track.enabled})),
  videoTransceiverCount:videoTransceivers.length,videoTransceivers,
  decision:{remoteActive,stageVisible,remoteElementVisible:remoteActive,placeholderVisible:!remoteActive,localElementVisible:localActive},
  element:{readyState:els.remoteVideo.readyState,paused:els.remoteVideo.paused,videoWidth:els.remoteVideo.videoWidth,videoHeight:els.remoteVideo.videoHeight,srcObjectPresent:!!remoteStream}
 };
 const signature=JSON.stringify(videoState);
 if(signature!==lastCallVideoStageDiagnosticSignature){lastCallVideoStageDiagnosticSignature=signature;debug("[video-stage] decision changed: "+signature);}
}
async function refreshAudioOutputCount(){
 if(state.audioOutputCheckPending||state.audioOutputCount!==null)return;
 state.audioOutputCheckPending=true;
 try{
  const devices=await navigator.mediaDevices?.enumerateDevices?.()||[];
  state.audioOutputCount=devices.filter(device=>device.kind==="audiooutput"&&device.deviceId&&device.deviceId!=="default"&&device.deviceId!=="communications").length;
 }catch(error){
  state.audioOutputCount=0;
  debug("Не удалось определить аудиовыходы: "+(error.message||String(error)));
 }finally{
  state.audioOutputCheckPending=false;
  updateCallButtons();
 }
}
function updateCallButtons(){
 const active=!!(state.connecting||state.peerPresent||state.outgoingCall||
  state.callStarted||state.answeringCall);

 els.connect.classList.toggle("hidden",active); els.connect.disabled=active||state.connecting;
 const connectLabel=els.connect.querySelector(".button-label");if(connectLabel)connectLabel.textContent=state.connecting?"Подключаемся…":state.incomingCall?"Ответить":"Подключиться";
 els.hangup.classList.toggle("hidden",!active);
 els.hangup.disabled=!active||state.hangingUp;
 const dialing=!!(state.outgoingCall||(state.connecting&&!state.answeringCall&&!state.peerPresent));
 els.hangup.setAttribute("aria-label",dialing?"Отменить вызов":"Завершить звонок");
 els.hangup.title=dialing?"Отменить вызов":"Завершить звонок";
 els.hangup.dataset.caption=dialing?"Отменить\nвызов":"Завершить\nзвонок";
 els.micToggle.classList.toggle("hidden",!active);
 els.micToggle.disabled=!active||state.hangingUp||!state.webrtc?.localStream;
 const micEnabled=!!state.webrtc?.micEnabled;
 state.micMuted=!micEnabled;
 els.micToggle.setAttribute("aria-pressed",String(!micEnabled));
 els.micToggle.setAttribute("aria-label",micEnabled?"Микрофон включен":"Микрофон выключен");
 els.micToggle.title=micEnabled?"Микрофон включен":"Микрофон выключен";
 els.micToggle.dataset.caption=micEnabled?"Микрофон\nвключен":"Микрофон\nвыключен";
 els.micToggle.dataset.muted=String(!micEnabled);
 if(active&&state.audioOutputCount===null)refreshAudioOutputCount();
 const canSelectOutput=typeof els.audio.setSinkId==="function"&&typeof navigator.mediaDevices?.selectAudioOutput==="function";
 els.speakerToggle.classList.toggle("hidden",!active||!canSelectOutput||state.audioOutputCount===null||state.audioOutputCount<=1);
 const androidUa=navigator.userAgent.toLowerCase();
 const androidChromeOrFirefox=androidUa.includes("android")&&(androidUa.includes("chrome/")||androidUa.includes("firefox/"));
 if(androidChromeOrFirefox){
  els.speakerToggle.disabled=true;
  els.speakerToggle.setAttribute("aria-pressed","true");
  els.speakerToggle.setAttribute("aria-label","Динамик включен");
  els.speakerToggle.title="Динамик включен";
  els.speakerToggle.dataset.enabled="true";
  els.speakerToggle.dataset.caption="Динамик\nвключен";
 }else{
  els.speakerToggle.disabled=!active||state.hangingUp||!canSelectOutput;
  const speakerEnabled=!!state.speakerOutputId;
  els.speakerToggle.setAttribute("aria-pressed",String(speakerEnabled));
  els.speakerToggle.setAttribute("aria-label",speakerEnabled?"Динамик включен":"Динамик выключен");
  els.speakerToggle.title=canSelectOutput?(speakerEnabled?"Динамик включен":"Динамик выключен"):"Переключение аудиовыхода не поддерживается этим браузером";
  els.speakerToggle.dataset.enabled=String(speakerEnabled);
  els.speakerToggle.dataset.caption=speakerEnabled?"Динамик\nвключен":"Динамик\nвыключен";
 }
 const canUseCamera=!!(active&&state.peerPresent&&!state.outgoingCall&&!state.hangingUp&&state.webrtc?.videoSender);
 els.cameraToggle.classList.toggle("hidden",!active);
 els.cameraToggle.disabled=!canUseCamera;
 const cameraEnabled=!!state.webrtc?.videoEnabled;
 els.cameraToggle.setAttribute("aria-pressed",String(cameraEnabled));
 els.cameraToggle.setAttribute("aria-label",cameraEnabled?"Камера включена":"Камера выключена");
 els.cameraToggle.title=cameraEnabled?"Камера включена":"Камера выключена";
 els.cameraToggle.dataset.enabled=String(cameraEnabled);
 els.cameraToggle.dataset.caption=cameraEnabled?"Камера\nвключена":"Камера\nвыключена";
 els.cameraSwitch.dataset.caption="";
 els.cameraSwitch.setAttribute("aria-label","Переключить камеру");
 els.cameraSwitch.title="Переключить камеру";
 els.cameraSwitch.classList.toggle("hidden",!cameraEnabled||!!state.webrtc?.diagnosticCamera);
 els.cameraSwitch.disabled=!canUseCamera;
 updateCallVideoStage();
 els.answerIncoming.disabled=state.connecting;
 els.dismissIncoming.disabled=state.connecting;
 const selectedPeer=isPairwiseUiPeer(els.peer.value);
 const callBlocked=!state.incomingCall&&!selectedPeer;
 els.contactScreenCall.disabled=active||state.connecting||callBlocked;
 els.contactScreenCall.setAttribute("aria-label",state.incomingCall?"Ответить на звонок":callBlocked?"Выберите контакт":"Позвонить");
 els.contactScreenCall.title=state.incomingCall?"Ответить на звонок":active||state.connecting?"Звонок уже устанавливается или идёт":"Позвонить";
 if(els.chatMessage)updateChatComposerState();
 const selectedContact=allContacts.find(contact=>contact.user_id===els.peer.value);
 els.contactEditTools.classList.toggle("hidden",!selectedPeer);
 els.openContactEdit.classList.toggle("hidden",!selectedPeer);
 els.openContactDelete.classList.toggle("hidden",!selectedPeer);
 els.confirmDeleteContact.disabled=!selectedPeer||state.connecting||state.callStarted||state.peerPresent||state.outgoingCall||state.incomingCall;
 els.saveContactName.disabled=!selectedPeer||state.connecting||state.callStarted||state.peerPresent||state.outgoingCall||state.incomingCall||!els.editContactName.value.trim()||editContactNameConflict||editContactNameCheckPending;
 }
function setBusy(value){state.connecting=value;updateCallButtons();els.peer.disabled=value}
function stopRinging({suspend=true}={}){
 const stoppedKind=state.ringingKind;
 state.ringingKind=null;
 if(state.ringPulseTimer){clearTimeout(state.ringPulseTimer);state.ringPulseTimer=null}
 for(const timer of state.ringDiagnosticTimers)clearTimeout(timer);
 state.ringDiagnosticTimers.length=0;
 const activeNodes=state.ringOscillators.splice(0);
 for(const node of activeNodes){
  try{node.oscillator.stop()}catch{}
  try{node.oscillator.disconnect()}catch{}
  try{node.gain.disconnect()}catch{}
 }
 if(state.ringMasterGain){try{state.ringMasterGain.disconnect()}catch{};state.ringMasterGain=null}
 if(state.ringAnalyser){try{state.ringAnalyser.disconnect()}catch{};state.ringAnalyser=null}
 if(suspend&&state.ringContext&&state.ringContext.state==="running"){
  state.ringContext.suspend().catch(error=>debug("[ring] не удалось приостановить AudioContext: "+(error.message||String(error))));
 }
}
function prepareRingOutput(context){
 const master=context.createGain(),analyser=context.createAnalyser();
 master.gain.setValueAtTime(1,context.currentTime);
 analyser.fftSize=2048;analyser.smoothingTimeConstant=0;
 // Анализатор используется только как боковая ветвь измерения.
 // Основной сигнал идёт напрямую в destination, минуя AnalyserNode.
 master.connect(analyser);master.connect(context.destination);
 state.ringMasterGain=master;state.ringAnalyser=analyser;
}
function logRingOutputRms(label){
 const analyser=state.ringAnalyser;if(!analyser)return;
 const samples=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(samples);
 let sum=0,peak=0;
 for(const sample of samples){const value=Math.abs(sample);sum+=sample*sample;if(value>peak)peak=value}
 const rms=Math.sqrt(sum/samples.length);
 debug(`[ring-audio] ${label}: RMS=${rms.toFixed(6)} peak=${peak.toFixed(6)} context=${state.ringContext?.state||"none"}.`);
}
function scheduleRingDiagnostic(label,delay){
 const timer=setTimeout(()=>{
  const index=state.ringDiagnosticTimers.indexOf(timer);if(index!==-1)state.ringDiagnosticTimers.splice(index,1);
  logRingOutputRms(label);
 },delay);
 state.ringDiagnosticTimers.push(timer);
}
function scheduleRingTone(frequency,start,duration,{type="sine",volume=0.035,ramp=0.06}={}){
 const context=state.ringContext;
 const oscillator=context.createOscillator(),gain=context.createGain();
 oscillator.type=type;
 oscillator.frequency.setValueAtTime(frequency,start);
 // В паузе между гудками усиление должно быть ровно нулевым, а не остаточным 0.0001.
 gain.gain.setValueAtTime(0,start);
 gain.gain.linearRampToValueAtTime(volume,start+ramp);
 gain.gain.setValueAtTime(volume,start+duration-0.08);
 gain.gain.linearRampToValueAtTime(0,start+duration);
 oscillator.connect(gain);gain.connect(state.ringMasterGain||context.destination);
 const node={oscillator,gain};
 state.ringOscillators.push(node);
 oscillator.addEventListener("ended",()=>{
  try{oscillator.disconnect()}catch{}
  try{gain.disconnect()}catch{}
  const index=state.ringOscillators.indexOf(node);
  if(index!==-1)state.ringOscillators.splice(index,1);
 },{once:true});
 oscillator.start(start);oscillator.stop(start+duration);
}
function unlockRingingAudio(event){
 try{
  const target=event?.target;
  if(target instanceof Element&&target.closest("#connect, #contact-screen-call, #answer-incoming"))return;
  const AudioContextClass=window.AudioContext||window.webkitAudioContext;
  if(!AudioContextClass)return;
  if(!state.ringContext)state.ringContext=new AudioContextClass();
  const context=state.ringContext;
  if(context.state==="suspended"){
   context.resume().catch(error=>debug("[ring] не удалось разблокировать AudioContext: "+(error.message||String(error))));
  }
 }catch(error){debug("[ring] ошибка подготовки аудио: "+(error.message||String(error)))}
}
async function startRinging(kind){
 stopRinging({suspend:false});state.ringingKind=kind;state.ringDiagnosticDone=false;
 if(kind==="outgoing"){
  try{
   const AudioContextClass=window.AudioContext||window.webkitAudioContext;
   if(!AudioContextClass)throw Error("Web Audio API недоступен");
   if(!state.ringContext)state.ringContext=new AudioContextClass({latencyHint:"interactive"});
   const ringContext=state.ringContext;
   if(!ringContext.__vlStateLogger){
    ringContext.__vlStateLogger=true;
    ringContext.addEventListener("statechange",()=>{
     debug("[ring] AudioContext statechange: "+ringContext.state+".");
     if(ringContext.state!=="suspended"||state.ringContext!==ringContext||!["incoming","outgoing"].includes(state.ringingKind)||state.ringResumePromise)return;
     const ringingKind=state.ringingKind;
     debug("[ring] AudioContext сам перешёл в suspended во время звонка; автоматически восстанавливаем аудиопоток.");
     const resumePromise=ringContext.resume()
      .then(()=>{
       if(state.ringContext===ringContext&&state.ringingKind===ringingKind)debug("[ring] AudioContext автоматически восстановлен: "+ringContext.state+".");
      })
      .catch(error=>debug("[ring] автоматическое восстановление AudioContext не удалось: "+(error.message||String(error))))
      .finally(()=>{if(state.ringResumePromise===resumePromise)state.ringResumePromise=null});
     state.ringResumePromise=resumePromise;
    });
   }
   debug("[ring] start outgoing oscillator; AudioContext="+ringContext.state+"; visibility="+document.visibilityState+".");
   // Вызываем resume до первого await: при исходящем вызове это ещё
   // находится внутри пользовательского click-жеста.
   const resumePromise=ringContext.state==="suspended"?ringContext.resume():Promise.resolve();
   await resumePromise;
   if(state.ringingKind!=="outgoing"){debug("[ring] запуск исходящего осциллятора отменён.");return}
   if(ringContext.state!=="running")throw Error("AudioContext не перешёл в running: "+ringContext.state);
   prepareRingOutput(ringContext);
   const pulse=()=>{
    if(state.ringingKind!=="outgoing")return;
    const now=ringContext.currentTime;
    // Стандартный двухчастотный ringback: 440 + 480 Hz, 2 секунды звук / 4 секунды пауза.
    scheduleRingTone(440,now,2,{type:"sine",volume:0.020,ramp:0.04});
    scheduleRingTone(480,now,2,{type:"sine",volume:0.020,ramp:0.04});
    state.ringPulseTimer=setTimeout(pulse,6000);
    debug("[ring] исходящий ringback: два sine-осциллятора 440/480 Hz; 2s on / 4s off.");
   };
   pulse();
   scheduleRingDiagnostic("outgoing-start",120);
   scheduleRingDiagnostic("outgoing-after-tone",2200);
  }catch(error){
   debug("[ring] не удалось включить исходящий осциллятор: "+(error.message||String(error))+"; AudioContext="+(state.ringContext?.state||"нет")+".");
  }
  return;
 }
 if(kind==="busy"){
  try{
   const AudioContextClass=window.AudioContext||window.webkitAudioContext;
   if(!AudioContextClass)throw Error("Web Audio API недоступен");
   if(!state.ringContext)state.ringContext=new AudioContextClass({latencyHint:"interactive"});
   const ringContext=state.ringContext;
   if(ringContext.state==="suspended")await ringContext.resume();
   if(state.ringingKind!=="busy")return;
   if(ringContext.state!=="running")throw Error("AudioContext не перешёл в running: "+ringContext.state);
   prepareRingOutput(ringContext);
   let pulses=0;
   const pulse=()=>{
    if(state.ringingKind!=="busy")return;
    const now=ringContext.currentTime;
    // Busy cadence: 425 Hz, 0.48 s tone / 0.52 s silence.
    scheduleRingTone(425,now,0.48,{type:"sine",volume:0.05,ramp:0.015});
    pulses++;
    if(pulses>=5){
     state.ringPulseTimer=setTimeout(()=>{
      state.ringPulseTimer=null;
      if(state.ringingKind==="busy"){
       debug("[ring] busy cadence finished; leaving call screen.");
       void hangup({notifyPeer:false,remote:true,reason:"pairwise-busy-feedback-complete"});
      }
     },520);
    }else state.ringPulseTimer=setTimeout(pulse,1000);
   };
   debug("[ring] busy cadence started: 425 Hz; 0.48s on / 0.52s off; five pulses.");
   pulse();
  }catch(error){
   debug("[ring] не удалось включить сигнал занятости: "+(error.message||String(error))+"; AudioContext="+(state.ringContext?.state||"нет")+".");
   void hangup({notifyPeer:false,remote:true,reason:"pairwise-busy-audio-unavailable"});
  }
  return;
 }
 try{
  const AudioContextClass=window.AudioContext||window.webkitAudioContext;
  if(!AudioContextClass)throw Error("Web Audio API недоступен");
  if(!state.ringContext)state.ringContext=new AudioContextClass();
  const ringContext=state.ringContext;
  if(!ringContext.__vlStateLogger){
   ringContext.__vlStateLogger=true;
   ringContext.addEventListener("statechange",()=>{
    debug("[ring] AudioContext statechange: "+ringContext.state+".");
    if(ringContext.state!=="suspended"||state.ringContext!==ringContext||!["incoming","outgoing"].includes(state.ringingKind)||state.ringResumePromise)return;
    const ringingKind=state.ringingKind;
    debug("[ring] AudioContext сам перешёл в suspended во время звонка; автоматически восстанавливаем аудиопоток.");
    const resumePromise=ringContext.resume()
     .then(()=>{
      if(state.ringContext===ringContext&&state.ringingKind===ringingKind)debug("[ring] AudioContext автоматически восстановлен: "+ringContext.state+".");
     })
     .catch(error=>debug("[ring] автоматическое восстановление AudioContext не удалось: "+(error.message||String(error))))
     .finally(()=>{if(state.ringResumePromise===resumePromise)state.ringResumePromise=null});
    state.ringResumePromise=resumePromise;
   });
  }
  debug("[ring] start kind="+kind+"; AudioContext="+state.ringContext.state+"; visibility="+document.visibilityState+"; notificationPermission="+(window.Notification?.permission||"unsupported")+".");
  if(state.ringContext.state==="suspended"){
   debug("[ring] AudioContext suspended: запрашиваем resume; incoming UI уже показан.");
   await state.ringContext.resume();
  }
  if(state.ringingKind!==kind){debug("[ring] запуск отменён: тип звонка уже изменился.");return}
  if(state.ringContext.state!=="running"){debug("[ring] мелодия не запущена: AudioContext="+state.ringContext.state+"; браузер заблокировал воспроизведение.");return}
  debug("[ring] AudioContext running; запускаем мелодию.");
  prepareRingOutput(state.ringContext);
  const pulse=()=>{
   if(state.ringingKind!==kind)return;
   const now=state.ringContext.currentTime;
   // Входящая мелодия остаётся на Web Audio; исходящий гудок воспроизводится отдельным WAV.
   const notes=[880,1175,988,784],step=0.28,noteDuration=0.22;
   notes.forEach((frequency,index)=>{
    scheduleRingTone(frequency,now+index*step,noteDuration,{type:"triangle",volume:0.045});
   });
   state.ringPulseTimer=setTimeout(pulse,3.2*1000);
   debug("[ring] входная мелодия запущена; следующий повтор через 3.2s.");
  };
  pulse();
 }catch(error){debug("[ring] не удалось включить звук звонка: "+(error.message||String(error))+"; AudioContext="+(state.ringContext?.state||"нет")+".");}
}
function clearIncomingUi(){
 if(state.incomingTimer){clearTimeout(state.incomingTimer);state.incomingTimer=null}
 state.incomingCall=false;els.answerIncoming.classList.add("hidden");els.dismissIncoming.classList.add("hidden");els.rejectIncoming.classList.add("hidden");updateCallButtons();
}
function clearIncomingAttemptTimer(sid=null){
 if(sid&&state.callAttemptSid!==sid)return;
 if(state.callAttemptTimer){clearTimeout(state.callAttemptTimer);state.callAttemptTimer=null}
 state.callAttemptSid=null;
}
function setCallPeer(peerId,fallbackLabel=""){
 state.callPeer=isPairwiseUiPeer(peerId)?peerId:"";
 const item=state.callPeer?Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]")).find(node=>node.dataset.peer===state.callPeer):null;
 const label=item?.querySelector(".contact-list-name")?.textContent?.trim()||String(fallbackLabel||"").trim()||"Контакт";
 state.callPeerLabel=label;
 els.callScreenName.textContent=label;
 els.callScreenAvatar.textContent=contactInitials(label);
 els.callScreenAvatar.style.backgroundColor=contactAvatarColor(state.callPeer);
}
function stopOutgoingCall({suspend=true}={}){
 if(state.callTimer){clearTimeout(state.callTimer);state.callTimer=null}
 state.outgoingCall=false;state.outgoingCallExpiresAt=null;stopRinging({suspend});
}
function scheduleOutgoingCallExpiry(){
 if(state.callTimer){clearTimeout(state.callTimer);state.callTimer=null}
 if(!state.outgoingCall||!Number.isFinite(state.outgoingCallExpiresAt))return;
 const remaining=state.outgoingCallExpiresAt-Date.now();
 if(remaining<=0){finishNoAnswer();return}
 state.callTimer=window.setTimeout(()=>{
  state.callTimer=null;
  scheduleOutgoingCallExpiry();
 },remaining);
}
function reconcileOutgoingCallExpiry(){
 if(!state.outgoingCall||!Number.isFinite(state.outgoingCallExpiresAt))return;
 if(Date.now()>=state.outgoingCallExpiresAt){
  debug("После возвращения приложения обнаружено, что срок исходящего вызова истёк.");
  finishNoAnswer();
 }else if(!state.callTimer){
  scheduleOutgoingCallExpiry();
 }
}

async function rejectIncoming(){
 if(!state.incomingCall||state.pairwiseCall?.role!=="incoming")return;
 const call=state.pairwiseCall;
 try{await call.transport?.sendControl("call_reject","user_rejected");}
 catch(error){showError("Не удалось отправить отказ: "+(error.message||String(error)));return;}
 try{await finalizePairwiseCallState(call.contact.contact_surrogate,call.callId,"ended","user_rejected");}
 catch(error){debug("[pairwise call] Не удалось сохранить локальный отказ: "+(error.message||String(error)));}
 clearIncomingAttemptTimer();clearIncomingUi();stopRinging();await releasePairwiseCallOwnership();
 setStatus("Вызов отклонён","Отказ отправлен через защищённый pairwise Inbox.","idle");closeCallScreen();
}
async function dismissIncoming(timedOut=false){
 if(!state.incomingCall||state.pairwiseCall?.role!=="incoming")return;
 const call=state.pairwiseCall;
 try{await finalizePairwiseCallState(call.contact.contact_surrogate,call.callId,timedOut?"expired":"ended",timedOut?"incoming_offer_expired":"incoming_dismissed");}
 catch(error){debug("[pairwise call] Не удалось сохранить завершение входящего вызова: "+(error.message||String(error)));}
 clearIncomingAttemptTimer();clearIncomingUi();stopRinging();await releasePairwiseCallOwnership();
 setStatus(timedOut?"Вызов пропущен":"Вызов скрыт",timedOut?"Время ожидания истекло.":"Вызов скрыт без уведомления вызывающего.","idle");
 closeCallScreen();
}
async function finishNoAnswer(){
 if(!state.outgoingCall||!state.pairwiseCall)return;
 const call=state.pairwiseCall;
 try{await finalizePairwiseCallState(call.contact.contact_surrogate,call.callId,"expired","outgoing_offer_expired");}
 catch(error){debug("[pairwise call] Не удалось сохранить истечение исходящего вызова: "+(error.message||String(error)));}
 await hangup({notifyPeer:false,reason:"pairwise-no-answer"});
 setStatus("Нет ответа","Время ожидания pairwise-вызова истекло.","idle");
}
let remoteAudioDiagnosticTimer=null;
let lastCallVideoStageDiagnosticSignature=null;
let remoteVideoFrameWatchStream=null;
let remoteVideoFrameLastSize=null;
let remoteVideoFrameWatchStartedAt=0;
let remoteVideoFramePresented=false;
let remoteVideoFrameWatchTimer=null;
const REMOTE_VIDEO_FRAME_STALE_MS=2500;
function setRemoteVideoFramePresented(value,stream=remoteVideoFrameWatchStream){if(stream!==remoteVideoFrameWatchStream)return;const next=!!value;if(remoteVideoFramePresented===next)return;remoteVideoFramePresented=next;updateCallVideoStage()}
function scheduleRemoteVideoFrameStaleCheck(stream){if(remoteVideoFrameWatchTimer!==null)clearTimeout(remoteVideoFrameWatchTimer);remoteVideoFrameWatchTimer=setTimeout(()=>{remoteVideoFrameWatchTimer=null;if(remoteVideoFrameWatchStream!==stream||els.remoteVideo.srcObject!==stream)return;debug("[video-frame] no frame for "+REMOTE_VIDEO_FRAME_STALE_MS+"ms; hiding remote stage.");setRemoteVideoFramePresented(false,stream)},REMOTE_VIDEO_FRAME_STALE_MS)}
const remoteVideoDiagnosticTracks=new WeakSet();
function stopRemoteAudioDiagnostics(){
 if(remoteAudioDiagnosticTimer!==null){clearInterval(remoteAudioDiagnosticTimer);remoteAudioDiagnosticTimer=null}
}
function logRemoteAudioPlayback(){
 const audio=els.audio;
 if(!audio.srcObject){stopRemoteAudioDiagnostics();return}
 const track=audio.srcObject.getAudioTracks?.()[0];
 debug("Audio playback: readyState="+audio.readyState+
  "; paused="+audio.paused+
  "; currentTime="+audio.currentTime.toFixed(2)+"s"+
  "; playbackRate="+audio.playbackRate+
  "; visibility="+document.visibilityState+
  "; track="+(track?("readyState="+track.readyState+",enabled="+track.enabled+",muted="+track.muted):"none")+
  "; error="+(audio.error?.code||"none"));}
function watchRemoteVideoFrames(stream){
 if(remoteVideoFrameWatchStream===stream&&remoteVideoFrameWatchStartedAt)return;
 if(remoteVideoFrameWatchTimer!==null)clearTimeout(remoteVideoFrameWatchTimer);
 remoteVideoFrameWatchTimer=null;remoteVideoFrameWatchStream=stream;remoteVideoFrameLastSize=null;
 remoteVideoFrameWatchStartedAt=performance.now();remoteVideoFramePresented=false;
 const video=els.remoteVideo;
 if(typeof video.requestVideoFrameCallback!=="function"){debug("[video-frame] requestVideoFrameCallback unavailable; remote video remains hidden until decoded-frame fallback.");return}
 const observeFrame=(now,metadata)=>{
  if(remoteVideoFrameWatchStream!==stream||video.srcObject!==stream)return;
  const width=Number(metadata?.width||video.videoWidth||0),height=Number(metadata?.height||video.videoHeight||0),size=width+"x"+height;
  if(width>0&&height>0){setRemoteVideoFramePresented(true,stream);scheduleRemoteVideoFrameStaleCheck(stream)}
  if(remoteVideoFrameLastSize!==size){debug("[video-frame] "+(remoteVideoFrameLastSize===null?"first presented frame":"frame dimensions changed")+"; size="+size+"; mediaTime="+(Number.isFinite(metadata?.mediaTime)?metadata.mediaTime.toFixed(3):"n/a")+"; presentedFrames="+(Number.isFinite(metadata?.presentedFrames)?metadata.presentedFrames:"n/a")+"; elapsed="+Math.round(now-remoteVideoFrameWatchStartedAt)+"ms.");remoteVideoFrameLastSize=size}
  video.requestVideoFrameCallback(observeFrame);
 };
 video.requestVideoFrameCallback(observeFrame);
}
function logRemoteVideoElementEvent(eventName){
 const video=els.remoteVideo,quality=video.getVideoPlaybackQuality?.();
 debug("[video-element] event="+eventName+"; readyState="+video.readyState+"; paused="+video.paused+
  "; dimensions="+video.videoWidth+"x"+video.videoHeight+"; currentTime="+Number(video.currentTime.toFixed(2))+
  "; totalVideoFrames="+(Number.isFinite(quality?.totalVideoFrames)?quality.totalVideoFrames:"n/a")+
  "; droppedVideoFrames="+(Number.isFinite(quality?.droppedVideoFrames)?quality.droppedVideoFrames:"n/a")+
  "; streamTracks="+(video.srcObject?.getVideoTracks?.().length||0));
 if(!("requestVideoFrameCallback" in video)&&
   (eventName==="loadeddata"||eventName==="playing"||eventName==="resize")&&
   video.videoWidth>0&&video.videoHeight>0&&Number(quality?.totalVideoFrames)>0){
  const stream=video.srcObject;
  setRemoteVideoFramePresented(true,stream);
  scheduleRemoteVideoFrameStaleCheck(stream);
 }
 if(typeof video.requestVideoFrameCallback!=="function"&&
   (eventName==="loadeddata"||eventName==="playing"||eventName==="resize")&&
   video.videoWidth>0&&video.videoHeight>0&&Number(quality?.totalVideoFrames)>0){
  const stream=video.srcObject;
  setRemoteVideoFramePresented(true,stream);
  scheduleRemoteVideoFrameStaleCheck(stream);
 }
}
for(const eventName of ["loadedmetadata","loadeddata","playing","waiting","stalled","pause","emptied","resize","error"]){
 els.remoteVideo.addEventListener(eventName,()=>logRemoteVideoElementEvent(eventName));
}
function createWebRtcInstance(diagnosticPilot=els.pilot.checked,diagnosticCamera=els.cameraPilot.checked){
 lastCallVideoStageDiagnosticSignature=null;
 const audioDiagnostics=els.debugMode.checked||diagnosticPilot||diagnosticCamera;
 return new WebRtcAudio({
  diagnosticPilot,
  diagnosticCamera,
  audioDiagnostics,
  initiator:state.pairwiseCall?.role==="outgoing",
  onRemoteHangup:()=>handleRemoteHangup(),
  sendSignal:payload=>{if(!state.pairwiseCall?.transport)throw new Error("Pairwise call transport is not active.");return state.pairwiseCall.transport.sendSignal(payload)},
  onLocalVideoStream:stream=>{
   els.localVideo.srcObject=stream;
   els.localVideo.classList.toggle("is-front-camera",state.webrtc?.cameraFacingMode==="user");
   if(stream){const playResult=els.localVideo.play();if(playResult?.catch)playResult.catch(error=>debug("Не удалось показать локальное видео: "+error.message));}
   updateCallButtons();
   updateCallVideoStage();
  },
  onRemoteStream:stream=>{
   stopRemoteAudioDiagnostics();
   els.audio.srcObject=stream;
   els.remoteVideo.srcObject=stream;
   for(const videoTrack of stream.getVideoTracks?.()||[]){
    if(remoteVideoDiagnosticTracks.has(videoTrack))continue;
    remoteVideoDiagnosticTracks.add(videoTrack);
    videoTrack.addEventListener("mute",()=>{debug("[video-track] mute; id="+videoTrack.id+"; readyState="+videoTrack.readyState+"; enabled="+videoTrack.enabled);updateCallVideoStage()});
    videoTrack.addEventListener("unmute",()=>{debug("[video-track] unmute; id="+videoTrack.id+"; readyState="+videoTrack.readyState+"; enabled="+videoTrack.enabled);updateCallVideoStage()});
    videoTrack.addEventListener("ended",()=>{debug("[video-track] ended; id="+videoTrack.id+"; readyState="+videoTrack.readyState);updateCallVideoStage()});
   }
   watchRemoteVideoFrames(stream);
   const videoPlay=els.remoteVideo.play();if(videoPlay?.catch)videoPlay.catch(error=>{
    debug("Не удалось включить удалённое видео: "+error.name+": "+error.message);
   });
   updateCallVideoStage();
   const track=stream.getAudioTracks?.()[0];
   if(track){
    track.addEventListener("mute",()=>debug("Remote audio track event: mute"));
    track.addEventListener("unmute",()=>debug("Remote audio track event: unmute"));
    track.addEventListener("ended",()=>debug("Remote audio track event: ended"));
   }
   const playResult=els.audio.play();
   if(playResult&&typeof playResult.then==="function"){
    playResult.then(()=>{
     debug("Audio playback started: readyState="+els.audio.readyState+
      "; paused="+els.audio.paused+
      "; sampleTime="+els.audio.currentTime.toFixed(2)+"s"+
      "; visibility="+document.visibilityState);
     if(audioDiagnostics){
      logRemoteAudioPlayback();
      remoteAudioDiagnosticTimer=window.setInterval(logRemoteAudioPlayback,10000);
     }
    }).catch(e=>debug("Не удалось включить удалённый звук: "+e.message));
   }else if(audioDiagnostics){
    logRemoteAudioPlayback();
    remoteAudioDiagnosticTimer=window.setInterval(logRemoteAudioPlayback,10000);
   }
  },
  onError:error=>showError(error.message||String(error)),
  onState:value=>{
   debug("WebRTC: "+value);
   // Normalize diagnostic prefixes such as PC[id] connection-connected.
   const event=String(value).match(/(?:^|\s)(connection-[a-z]+|ice-[a-z]+)\.?$/)?.[1]||value;
   if(event==="local-audio-ready"||event==="Симуляция камеры включена: передаётся тестовое изображение."||event==="Камера выключена."||event==="Камера остановлена устройством.")updateCallButtons();
   else if(event==="connection-connected"){
    clearIncomingAttemptTimer();
    if(state.disconnectTimer){clearTimeout(state.disconnectTimer);state.disconnectTimer=null}
    updateCallButtons();if(els.callScreenStatus)els.callScreenStatus.textContent="На связи";if(els.transport)els.transport.textContent="Прямой WebRTC / P2P";setStatus("WebRTC соединение установлено","Проверяем передачу аудио между устройствами.","live")
   }
   else if(event==="connection-failed"||event==="ice-failed"){
    if(state.disconnectTimer){clearTimeout(state.disconnectTimer);state.disconnectTimer=null}
    if(els.transport)els.transport.textContent="WebRTC: соединение не установлено";setStatus("P2P не получилось","Сигнализация работает, но прямой аудиоканал не установился. TURN-сервер пока не настроен.","error");
    if(state.peerPresent&&!state.hangingUp)hangup({notifyPeer:false,failure:true,reason:"ice-failed"})
   }
   else if(event==="connection-connecting"||event==="ice-checking"||event==="ice-connected"||event==="ice-completed"){
    if((event==="ice-connected"||event==="ice-completed")&&state.disconnectTimer){clearTimeout(state.disconnectTimer);state.disconnectTimer=null}
    setStatus("Устанавливаем аудиосоединение","Проверяем сетевые маршруты между устройствами.","wait")
   }
   else if(event==="connection-disconnected"||event==="ice-disconnected"){
    setStatus("Связь прервалась","Даём WebRTC время восстановить соединение (15 секунд).","wait");
    if(!state.disconnectTimer)state.disconnectTimer=setTimeout(()=>{
     state.disconnectTimer=null;
     if(state.webrtc?.pc?.connectionState==="disconnected"&&!state.hangingUp)hangup({notifyPeer:false,failure:true,reason:"connection-disconnected-timeout"});
    },15000)
   }
   else if(event==="control-open"){debug("P2P управляющий канал готов (RTCDataChannel).")}
   else if(event==="control-closed"){debug("P2P управляющий канал закрыт.")}
  }
 });
}
async function ensureWebRtc(){
 if(!state.webrtc)state.webrtc=createWebRtcInstance();
}
if("serviceWorker" in navigator){
 function requestServiceWorkerLog(target=navigator.serviceWorker.controller){
  if(!els.debugMode.checked)return;
  target?.postMessage({type:"VL_GET_SW_LOG"});
 }
 let swLogStartedAt=null;
 function appendServiceWorkerLog(stage,details={}){
  if(!els.debugMode.checked||!els.swDebugLog)return;
  const now=new Date();
  if(swLogStartedAt===null)swLogStartedAt=now.getTime();
  const line=formatDiagnosticLogTimestamp(now,now.getTime()-swLogStartedAt)+" "+stage+" "+JSON.stringify(details);
  appendBoundedDiagnosticLine(els.swDebugLog,line,["Ожидаем событий Service Worker.","Записей пока нет.","Диагностика выключена. Новые записи не сохраняются."],els.swDebugLogSearch,els.swDebugLogSearchClear);
  if(diagnosticLogAutoFollow.serviceWorker)scrollDiagnosticLogToBottom(els.swDebugLog);
 }
 function renderServiceWorkerLog(logs){
  if(!els.debugMode.checked||!els.swDebugLog)return;
  const entries=Array.isArray(logs)?logs.slice(-MAX_DIAGNOSTIC_LOG_LINES):[];
  const firstTime=entries.length?Number(entries[0].time):NaN;
  swLogStartedAt=Number.isFinite(firstTime)?firstTime:null;
  setDiagnosticLogText(els.swDebugLog,entries.map(item=>{
   const timestamp=Number(item.time)||Date.now();
   const time=new Date(timestamp);
   const elapsed=swLogStartedAt===null?0:timestamp-swLogStartedAt;
   return formatDiagnosticLogTimestamp(time,elapsed)+" "+item.stage+" "+JSON.stringify(item.details||{});
  }).join("\n")||"Записей пока нет.",els.swDebugLogSearch,els.swDebugLogSearchClear);
  if(diagnosticLogAutoFollow.serviceWorker)scrollDiagnosticLogToBottom(els.swDebugLog);
 }
 function requestServiceWorkerStatus(reg){
  if(!els.debugMode.checked||!reg)return;
  const send=(worker,role)=>{
   if(!worker)return;
   appendServiceWorkerLog("registration_worker",{role,state:worker.state||"unknown",scriptURL:worker.scriptURL||null});
   worker.postMessage({type:"VL_GET_SW_STATUS",role});
  };
  send(reg.active,"active");
  send(reg.waiting,"waiting");
  send(reg.installing,"installing");
 }
 navigator.serviceWorker.addEventListener("controllerchange",()=>{
  notifyServiceWorkerDiagnosticMode(els.debugMode.checked);
  if(els.debugMode.checked){requestServiceWorkerLog();navigator.serviceWorker.getRegistration().then(requestServiceWorkerStatus)}
 });
 navigator.serviceWorker.ready.then(reg=>{
  notifyServiceWorkerDiagnosticMode(els.debugMode.checked);
  if(els.debugMode.checked){requestServiceWorkerLog(reg.active);requestServiceWorkerStatus(reg)}
 });
 navigator.serviceWorker.getRegistration().then(reg=>{if(els.debugMode.checked)requestServiceWorkerStatus(reg)});
 navigator.serviceWorker.addEventListener("message",event=>{
  if(event.data?.type==="VL_NOTIFICATION_CLICKED"){
   debug("Получено сообщение VL_NOTIFICATION_CLICKED: "+JSON.stringify({event:event.data.data?.event||null,senderId:event.data.data?.sender_id||null,sourceClientId:event.source?.id||null,visibilityState:document.visibilityState,hasFocus:document.hasFocus(),url:location.href}));
   const notificationEvent=event.data.data?.event;
   if(["incoming_call","call_answered","call_cancelled","call_ignored","call_ended"].includes(notificationEvent)){
    debug("[push] пользователь открыл уведомление о событии звонка ("+notificationEvent+"); сверяем состояние звонка без чтения Inbox.");
   }
   if(notificationEvent==="incoming_call"&&document.visibilityState==="visible"){
    void reconcileIncomingPairwiseCall("notification-click").catch(error=>debug("[pairwise call] Не удалось восстановить входящий вызов после клика по уведомлению: "+(error.message||String(error))));
   }
   if(event.data.data?.event==="new_message"){
    openChatFromNotification(event.data.data.sender_id).catch(error=>debug("Не удалось открыть переписку из уведомления: "+(error.message||String(error))));
   }
   return;
  }
  if(event.data?.type==="VL_SW_STATUS"){
   appendServiceWorkerLog("worker_status",{role:event.data.requestRole,build:event.data.workerBuild,scriptURL:event.data.scriptURL,scope:event.data.scope});
   return;
  }
  if(event.data?.type==="VL_SW_LOG"||event.data?.type==="VL_SW_LOG_UPDATED"){
   if(event.data.type==="VL_SW_LOG")renderServiceWorkerLog(event.data.logs);
   else requestServiceWorkerLog();
   return;
  }
  if(event.data?.type==="VL_SW_LOG_WRITE_ERROR"){
   appendServiceWorkerLog("journal_write_error",{stage:event.data.stage||null,error:event.data.error||"Unknown error"});
   return;
  }
  if(event.data?.type==="VL_PUSH_PREPARE_NOTIFICATION"){
   const senderId=event.data.data?.sender_id||"";
   event.ports?.[0]?.postMessage({suppress:!!window.voicelinkIsReadingChat?.(senderId)});
   return;
  }
  if(event.data?.type==="VL_PUSH_EVENTS"){
   const pending=Array.isArray(event.data.events)?event.data.events:[];
   debug("VoiceLink получил из Service Worker "+pending.length+" сохранённых push-событий; Inbox не перечитываем — пропущенные сообщения будут считаны из Inbox после следующего SUBSCRIBED.");
   event.source?.postMessage({type:"VL_CLEAR_PUSH_EVENTS"});
   return;
  }
  if(event.data?.type!=="VL_PUSH_RECEIVED")return;
  appendServiceWorkerLog("push_event_received",{source:"service_worker_message"});
  debug("Service Worker получил фоновый push. Inbox будет считан после следующего SUBSCRIBED.");
 });
}
async function connect(){
 if(!state.pairwiseCall){
  try{
   const contact=await resolvePairwiseUiContact(els.peer.value);
   if(!contact)throw new Error("Выберите pairwise v2 контакт. Для старой записи попросите собеседника отправить новое приглашение.");
   await startPairwiseCall(contact,els.peer.value,false);
  }catch(error){
   showAppNotice("Не удалось начать pairwise-вызов: "+(error.message||String(error)),true);
  }
  return;
 }
 const call=state.pairwiseCall;
 setBusy(true);
 try{
  await startPairwiseCall(call.contact,call.peerId,state.incomingCall);
  els.hangup.disabled=false;
 }catch(error){
  await releasePairwiseCallOwnership();
  state.incomingCall=false;clearIncomingUi();stopRinging();
  showAppNotice(error.message||String(error),true);closeCallScreen();
 }finally{
  setBusy(false);els.pilot.disabled=!!state.webrtc;
 }
}
async function hangup({notifyPeer=true,remote=false,failure=false,reason="unknown"}={}){
 const pairwiseCall=state.pairwiseCall;
 const pairwiseHadPeer=state.peerPresent,pairwiseWasOutgoing=state.outgoingCall,pairwiseWasIncoming=state.incomingCall;
 if(pairwiseCall&&(notifyPeer||failure)&&!remote){
  const type=pairwiseCall.role==="outgoing"&&!state.peerPresent?"call_cancel":pairwiseCall.role==="incoming"&&!state.peerPresent?"call_reject":"call_hangup";
  try{await pairwiseCall.transport?.sendControl(type,reason==="unknown"?"user_ended":reason);}
  catch(error){debug("[pairwise call] Не удалось отправить "+type+": "+(error.message||String(error)));}
 }
 if(pairwiseCall){
  const terminalStatus=reason==="pairwise-no-answer"?"expired":"ended";
  try{await finalizePairwiseCallState(pairwiseCall.contact.contact_surrogate,pairwiseCall.callId,terminalStatus,reason);}
  catch(error){debug("[pairwise call] Не удалось сохранить терминальное состояние: "+(error.message||String(error)));}
 }
 debug("[call-end] source="+reason+"; notifyPeer="+notifyPeer+"; remote="+remote+"; failure="+failure+"; peerPresent="+state.peerPresent+"; pcState="+(state.webrtc?.pc?.connectionState||"none")+"; accepted="+(!state.hangingUp)); if(state.hangingUp)return;
 clearIncomingAttemptTimer();
 state.hangingUp=true;updateCallButtons();
 if(notifyPeer&&state.peerPresent){
  let acknowledged=false;
  if(state.webrtc?.isControlOpen()){
   setStatus("Завершаем звонок","Отправляем собеседнику P2P-уведомление и ждём подтверждение.","wait");
   acknowledged=await state.webrtc.sendHangup(1200);
   debug(acknowledged?"P2P HANGUP подтверждён собеседником.":"P2P HANGUP не подтверждён; call_hangup уже отправлен через pairwise Inbox.");
  }else debug("P2P DataChannel не открыт; call_hangup уже отправлен через pairwise Inbox.");
 }
 stopOutgoingCall();stopRemoteAudioDiagnostics();clearIncomingUi();stopRinging();
 if(state.disconnectTimer){clearTimeout(state.disconnectTimer);state.disconnectTimer=null}
 if(state.webrtc){await state.webrtc.close({stopTracks:true});state.webrtc=null}
 els.audio.srcObject=null;els.remoteVideo.srcObject=null;if(remoteVideoFrameWatchTimer!==null)clearTimeout(remoteVideoFrameWatchTimer);remoteVideoFrameWatchTimer=null;remoteVideoFrameWatchStream=null;remoteVideoFrameLastSize=null;remoteVideoFrameWatchStartedAt=0;remoteVideoFramePresented=false;els.localVideo.srcObject=null;updateCallVideoStage();try{if(typeof els.audio.setSinkId==="function")await els.audio.setSinkId("");}catch(error){debug("Не удалось вернуть аудиовыход по умолчанию: "+error.message)}state.speakerOutputId=null;els.pilot.disabled=false;if(els.transport)els.transport.textContent="Не выбран";
 state.callStarted=false;state.peerPresent=false;state.answeringCall=false;state.hangingUp=false;
 if(pairwiseCall){
  const outcome=failure?"Неудачный звонок":(!pairwiseHadPeer&&pairwiseWasOutgoing?"Нет ответа":(!pairwiseHadPeer&&pairwiseWasIncoming?"Отклонённый вызов":"Звонок завершён"));
  try{await addPairwiseCallHistoryEntry({contact_surrogate:pairwiseCall.contact.contact_surrogate,contact_name:pairwiseCall.contact.display_name||state.callPeerLabel,outcome,created_at:new Date().toISOString()});}
  catch(error){debug("[pairwise call] Не удалось сохранить историю: "+(error.message||String(error)));}
  await releasePairwiseCallOwnership();
  renderConversation(pairwiseCall.peerId).catch(error=>debug("[pairwise call] Не удалось обновить историю: "+(error.message||String(error))));
 }
 updateCallButtons();
 if(remote)setStatus("Собеседник завершил звонок","Удалённая сторона отправила P2P-сообщение HANGUP; звонок завершён.","idle");
 else if(failure)setStatus("Соединение потеряно","WebRTC не восстановил связь за отведённое время. Звонок завершён.","error");
 else setStatus("Звонок завершён","Подписка на ваше имя остаётся активной. Чтобы позвонить снова, нажмите кнопку звонка в карточке контакта.","idle");
 closeCallScreen();
 if(appVersionReloadPending&&document.visibilityState==="visible")window.location.reload();

}
function handleRemoteHangup(){
 if(state.hangingUp)return;
 debug("Собеседник завершил звонок: получено HANGUP по RTCDataChannel.");
 hangup({notifyPeer:false,remote:true,reason:"remote-p2p-hangup"});
}

function contactInitials(name){
 const words=String(name||"").trim().split(/\s+/u).filter(Boolean);
 return words.slice(0,2).map(word=>Array.from(word)[0]?.toLocaleUpperCase("ru-RU")||"").join("")||"?";
}
function contactAvatarColor(userId){
 let hash=2166136261;
 for(const char of String(userId||"")){hash^=char.charCodeAt(0);hash=Math.imul(hash,16777619)}
 return "hsl("+((hash>>>0)%360)+" 58% 48%)";
}
function formatLastInteraction(value){
 if(!value)return "Нет звонков";
 const timestamp=Date.parse(value);
 if(!Number.isFinite(timestamp))return "Нет звонков";
 const elapsed=Math.max(0,Date.now()-timestamp);
 if(elapsed<60000)return "сейчас";
 if(elapsed<3600000)return Math.floor(elapsed/60000)+" мин";
 if(elapsed<86400000)return Math.floor(elapsed/3600000)+" ч";
 const days=Math.floor(elapsed/86400000);
 if(days===1)return "вчера";
 if(days<7)return days+" дн.";
 return new Date(timestamp).toLocaleDateString("ru-RU",{day:"numeric",month:"short"});
}
let contactsLoaded=false;
let allContacts=[];

// Coordinated pull gesture: keep one continuous drag across the search strip and contact list.
(()=>{
 const list=els.contactList;
 const search=document.querySelector(".contacts-search-strip");
 if(!list||!search)return;
 let reveal=0,lastY=null,activeTouchId=null,mouseDragging=false,lastMoveAt=0,velocity=0,momentumFrame=0;
 const searchHeight=()=>search.getBoundingClientRect().height||54;
 const setReveal=value=>{
  reveal=Math.max(0,Math.min(searchHeight(),value));
  document.documentElement.style.setProperty("--vl-search-reveal",reveal+"px");
 };
 const moveBy=delta=>{
  if(!delta)return;
  const max=Math.max(0,list.scrollHeight-list.clientHeight);
  if(delta>0){
   const fromList=Math.min(max,list.scrollTop+delta);
   list.scrollTop=fromList;
   setReveal(reveal-delta);
  }else{
   list.scrollTop=Math.max(0,list.scrollTop+delta);
   setReveal(reveal-delta);
  }
 };
 const stopMomentum=()=>{if(momentumFrame){cancelAnimationFrame(momentumFrame);momentumFrame=0;}};
 const begin=y=>{stopMomentum();lastY=y;lastMoveAt=performance.now();velocity=0;};
 const move=y=>{
  if(lastY===null)return;
  const delta=lastY-y,now=performance.now(),elapsed=Math.max(1,now-lastMoveAt);
  if(Math.abs(delta)>0.05){
   moveBy(delta);
   const instant=delta/elapsed;
   velocity=velocity*0.65+instant*0.35;
  }
  lastY=y;lastMoveAt=now;
 };
 const finish=(withMomentum=false)=>{
  lastY=null;activeTouchId=null;mouseDragging=false;
  if(!withMomentum||Math.abs(velocity)<0.12){velocity=0;return;}
  let speed=velocity,previous=performance.now();
  const tick=now=>{
   const elapsed=Math.min(32,now-previous);previous=now;
   moveBy(speed*elapsed);
   speed*=Math.pow(0.92,elapsed/16.67);
   if(Math.abs(speed)>0.015)momentumFrame=requestAnimationFrame(tick);
   else{momentumFrame=0;velocity=0;}
  };
  momentumFrame=requestAnimationFrame(tick);
 };
 // Touch Events are tracked on window so moving across child elements or layer boundaries
 // cannot lose the drag. preventDefault keeps the browser from cancelling it for page scroll.
 list.addEventListener("touchstart",event=>{
  if(event.touches.length!==1)return;
  const touch=event.changedTouches[0];
  activeTouchId=touch.identifier;
  begin(touch.clientY);
 },{passive:true});
 window.addEventListener("touchmove",event=>{
  if(activeTouchId===null)return;
  const touch=Array.from(event.touches).find(item=>item.identifier===activeTouchId);
  if(!touch)return;
  if(event.cancelable)event.preventDefault();
  move(touch.clientY);
 },{passive:false,capture:true});
 window.addEventListener("touchend",event=>{
  if(activeTouchId===null)return;
  if(Array.from(event.changedTouches).some(item=>item.identifier===activeTouchId))finish(true);
 },{capture:true});
 window.addEventListener("touchcancel",()=>finish(false),{capture:true});
 // Mouse/pen support without setPointerCapture or lostpointercapture.
 list.addEventListener("pointerdown",event=>{
  if(event.pointerType==="touch"||event.button!==0)return;
  mouseDragging=true;begin(event.clientY);
 });
 window.addEventListener("pointermove",event=>{
  if(!mouseDragging||event.pointerType==="touch")return;
  if(event.cancelable)event.preventDefault();
  move(event.clientY);
 },{passive:false});
 window.addEventListener("pointerup",event=>{
  if(mouseDragging&&event.pointerType!=="touch")finish(false);
 });
 window.addEventListener("pointercancel",event=>{
  if(mouseDragging&&event.pointerType!=="touch")finish(false);
 });
 list.addEventListener("wheel",event=>{
  if(Math.abs(event.deltaY)<0.1)return;
  event.preventDefault();
  moveBy(event.deltaY);
 },{passive:false});
 window.addEventListener("resize",()=>setReveal(reveal));
 setReveal(0);
 list.scrollTop=0;
})();
function renderContactList(contacts){
 allContacts=contacts;
 const query=els.contactSearch.value.trim().toLowerCase();
 els.contactSearchClear.classList.toggle("hidden",!els.contactSearch.value);
 const visibleContacts=allContacts.filter(contact=>String(contact.name||"").toLowerCase().includes(query));
 els.contactListItems.replaceChildren();
 els.contactsCount.textContent=String(visibleContacts.length);
 els.contactListEmpty.textContent=query?"По вашему запросу ничего не найдено.":"Пока нет контактов. Нажмите «+», чтобы добавить собеседника, или отправьте ему приглашение из своего профиля, чтобы он мог добавить вас в контакты.";
 els.contactListEmpty.classList.toggle("hidden",!contactsLoaded||visibleContacts.length>0);
 for(const contact of visibleContacts){
  const item=document.createElement("button");
  item.type="button";item.className="contact-list-item";item.dataset.peer=contact.user_id;item.setAttribute("role","listitem");
  item.setAttribute("aria-pressed",String(els.peer.value===contact.user_id));
  const avatar=document.createElement("span");
  avatar.className="contact-avatar";avatar.textContent=contactInitials(contact.name);
  avatar.style.backgroundColor=contactAvatarColor(contact.pairwise?contact.contact_surrogate:contact.user_id);
  const details=document.createElement("span");details.className="contact-list-details";
  const name=document.createElement("span");name.className="contact-list-name";name.textContent=contact.name;
  const status=document.createElement("span");status.className="contact-list-status";
  status.textContent="Защищённый контакт · v2";
  status.dataset.statusType="normal";
  details.append(name,status);
  const last=document.createElement("span");last.className="contact-list-last";last.textContent=formatLastInteraction(contact.last_interaction_at);
  item.append(avatar,details,last);
  els.contactListItems.append(item);
 }
}
async function refreshContactOptions(selectUserId=""){
 const pairwiseContacts=await getLocalPairwiseContacts();
 let contacts=pairwiseContacts.filter(contact=>typeof contact.current_outgoing_secret==="string"&&typeof contact.local_is_canonical_a==="boolean").map(contact=>({user_id:pairwiseUiPeerId(contact.contact_surrogate),name:contact.display_name||"Контакт",pairwise:true,contact_surrogate:contact.contact_surrogate,last_interaction_at:contact.last_interaction_at||contact.updated_at||contact.created_at||null}));
 const callOverlayOpen=!els.callScreen.classList.contains("hidden");
 const previousPeer=els.peer.value;
 const previousEditName=els.editContactName.value;
 const previousOriginalEditName=originalEditContactName;
 contacts=sortContactsByActivity(contacts);
 els.peer.replaceChildren(new Option("Выберите контакт",""));
 for(const contact of contacts)els.peer.add(new Option(contact.name,contact.user_id));
 els.peer.disabled=contacts.length===0;
 if(callOverlayOpen){
  if(previousPeer&&contacts.some(contact=>contact.user_id===previousPeer))els.peer.value=previousPeer;
 }else if(selectUserId&&contacts.some(contact=>contact.user_id===selectUserId)){
  els.peer.value=selectUserId;
 }
 contactsLoaded=true;
 renderContactList(contacts);
 if(callOverlayOpen){
  els.editContactName.value=previousEditName;
  originalEditContactName=previousOriginalEditName;
 }else{
  els.editContactName.value=els.peer.selectedOptions[0]?.textContent||"";
  originalEditContactName=els.editContactName.value.trim();
 }
 
 updateCallButtons();
}

els.contactSearch.addEventListener("input",()=>renderContactList(allContacts));
els.contactSearchClear.addEventListener("click",()=>{
 els.contactSearch.value="";
 renderContactList(allContacts);
 els.contactSearch.focus();
});


async function ensureQrCodeLibrary(){
 if(window.QRCode)return;
 await new Promise((resolve,reject)=>{
  const script=document.createElement("script");
  script.src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js";
  script.onload=resolve;
  script.onerror=()=>reject(new Error("Не удалось загрузить библиотеку QR-кодов."));
  document.head.append(script);
 });
 if(!window.QRCode)throw new Error("Библиотека QR-кодов не инициализировалась.");
}
let invitationCreationQueue=Promise.resolve();
function createContactInvitation(){
 const promise=invitationCreationQueue.then(()=>createContactInvitationNow());
 invitationCreationQueue=promise.catch(()=>false);
 return promise;
}
async function createContactInvitationNow(){
 const profileNameAtStart=getProfileDisplayName();
 const responseName=String(els.moreContactsResponseDisplayName.value||"").trim().slice(0,40);
 const displayName=profileNameAtStart||responseName;
 const inviteContactName=String(els.moreContactsContactName.value||"").trim().slice(0,40);
 const createButton=els.moreContactsCreateInvite;
 const statusElement=els.moreContactsInvitationStatus;
 const isCurrentInput=()=>profileNameAtStart===getProfileDisplayName()&&
  responseName===String(els.moreContactsResponseDisplayName.value||"").trim().slice(0,40)&&
  inviteContactName===String(els.moreContactsContactName.value||"").trim().slice(0,40);
 createButton.disabled=true;createButton.setAttribute("aria-busy","true");
 els.moreContactsContactName.disabled=true;els.moreContactsResponseDisplayName.disabled=true;els.moreContactsSaveResponseDisplayName.disabled=true;
 setInlineStatus(statusElement,"Создаём приглашение…");clearError();
 try{
  const subscriptionId=("Notification" in window&&Notification.permission==="granted")?await getOneSignalSubscriptionId():null;
  const ownSignedEncryptedPushTarget=subscriptionId?await getCachedOwnSignedEncryptedPushTarget(state.supabaseUserId,subscriptionId):null;
  if(!ownSignedEncryptedPushTarget&&("Notification" in window)&&Notification.permission==="granted"){
   debug("Render encrypted push target is not cached yet; creating invitation without push bootstrap.");
  }
  const invitationPackage=await createPairwiseInvitation(getSupabaseClient(),{display_name:displayName||undefined,signed_encrypted_push_target:ownSignedEncryptedPushTarget});
  await saveIssuedPairwiseInvitation(invitationPackage.invitation_id,inviteContactName||undefined,invitationPackage.creator_key_material);
  const url=encodePairwiseInvitationUrl(window.location.origin+window.location.pathname,invitationPackage);
  if(!isCurrentInput())return false;
  await saveMyInvitation(url);
  els.inviteUrl.textContent=url;updateInviteCopyButton();els.inviteQr.replaceChildren();
  try{
   await ensureQrCodeLibrary();if(!isCurrentInput())return false;
   new window.QRCode(els.inviteQr,{text:url,width:220,height:220,colorDark:"#101827",colorLight:"#ffffff",correctLevel:window.QRCode.CorrectLevel.M});
   setInlineStatus(statusElement,"");
  }catch(qrError){setInlineStatus(els.invitationScreenStatus,"Ссылка создана. QR-код пока недоступен: "+(qrError.message||String(qrError)),true)}
  if(responseName&&els.moreContactsSaveResponseDisplayName.checked&&!profileNameAtStart){els.profileDisplayName.value=responseName;persistProfileDisplayName();updateMoreContactsResponseDisplayNameSection();}
  debug("Создано одноразовое pairwise v2 приглашение; ожидается погашение получателем.");return true;
 }catch(error){setInlineStatus(statusElement,"Приглашение не создано. "+(error.message||String(error)),true);return false}
 finally{
  createButton.disabled=false;createButton.removeAttribute("aria-busy");
  els.moreContactsContactName.disabled=false;els.moreContactsResponseDisplayName.disabled=false;els.moreContactsSaveResponseDisplayName.disabled=!els.moreContactsResponseDisplayName.value.trim();
 }
}
function updateInviteCopyButton(){
 els.copyInviteInline.disabled=!els.inviteUrl.textContent.trim();
}
function copyInviteFallback(value){
 const field=document.createElement("textarea");
 field.value=value;
 field.setAttribute("readonly","");
 field.style.position="fixed";
 field.style.opacity="0";
 field.style.pointerEvents="none";
 document.body.append(field);
 field.select();
 field.setSelectionRange(0,field.value.length);
 let copied=false;
 try{copied=document.execCommand("copy")}catch{}
 field.remove();
 return copied;
}
function copyContactInvitation(event){
 event?.preventDefault();
 event?.stopPropagation();
 const value=els.inviteUrl.textContent.trim();
 if(!value){currentInvitationShareContent="";els.shareInvite.disabled=true;return;}
 const copied=()=>setInlineStatus(els.invitationScreenStatus,"Ссылка скопирована.");
 const failed=()=>{
  if(copyInviteFallback(value)){copied();return;}
  setInlineStatus(els.invitationScreenStatus,"Не удалось скопировать автоматически. Попробуйте ещё раз или выделите ссылку вручную.",true);
 };
 try{
  if(navigator.clipboard?.writeText)navigator.clipboard.writeText(value).then(copied,failed);
  else failed();
 }catch{failed()}
}

async function pasteContactInvitation(event){
 event?.preventDefault();event?.stopPropagation();
 if(els.contactPackage.value.length){
  contactInvitationLookupRevision++;
  els.contactPackage.value="";
  els.contactName.value="";
  els.responseDisplayName.value="";
  els.saveResponseDisplayName.checked=false;
  els.contactInvitationEntry.classList.remove("hidden");
  els.contactInvitationDetails.classList.add("hidden");
  els.firstContactWelcome.classList.add("hidden");
  clearInlineStatus(els.qrStatus);
  els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
  updateResponseDisplayNameSection();
  els.contactPackage.focus();
  return;
 }
 try{
  if(!navigator.clipboard?.readText)throw Error("Чтение буфера обмена не поддерживается этим браузером.");
  const value=await navigator.clipboard.readText();
  if(!value.trim()){setInlineStatus(els.qrStatus,"Буфер обмена пуст.",true);return}
  els.contactPackage.value=value.trim();
  els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
  await validateContactInvitation(els.contactPackage.value,"Вставленная ссылка");
 }catch(error){
  setInlineStatus(els.qrStatus,"Не удалось прочитать буфер обмена. Разрешите доступ браузеру или вставьте ссылку в поле вручную.",true);
  debug("Не удалось вставить приглашение из буфера обмена: "+(error.message||String(error)));
 }}


let sharedInboxTransportActive=false;
let sharedInboxWorker=null;
let sharedInboxWorkerKind=null;
let sharedInboxPort=null;
let sharedInboxAuthSubscription=null;
let sharedInboxDecryptRequestCounter=0;
const sharedInboxPublishRequests=new Map();
let pairwiseOutboxNotificationQueue=Promise.resolve();
async function startSupabaseInbox(){
 if(!state.supabaseUserId){setServiceStatus(els.supabaseStatus,"Нет идентичности");return}
 if(sharedInboxPort)return;
 setServiceStatus(els.supabaseStatus,"Подключаемся…");
 try{
   // Auth remains page-owned. The worker receives only the current access token;
   // refresh tokens stay in the existing Supabase localStorage session.
   // Keep page-side recovery active until preflight has completed and a Worker
   // port is being initialized; a failed preflight must not leave a false owner.
   // Pairwise Inbox quarantine is managed by the SharedWorker v2 processor.
   const authClient=getSupabaseClient();
   const {data,error}=await authClient.auth.getSession();
   if(error||!data?.session||data.session.user?.id?.toLowerCase()!==state.supabaseUserId.toLowerCase()){
    throw new Error("Не удалось передать текущую Auth-сессию в общий Inbox worker.");
   }
   const forceDedicatedInboxWorker=new URLSearchParams(window.location.search).get("worker")==="dedicated";
   if(forceDedicatedInboxWorker){
    debug("[Inbox Worker] DedicatedWorker принудительно выбран параметром ?worker=dedicated.");
   }
   if(!forceDedicatedInboxWorker&&typeof SharedWorker==="function"){
    sharedInboxWorkerKind="shared";
    sharedInboxWorker=new SharedWorker("./js/sharedworker-inbox-entry.js?v=14",{
     name:"voicelink-pairwise-inbox-v2",type:"module"
    });
    sharedInboxPort=sharedInboxWorker.port;
   }else if(typeof Worker==="function"){
    sharedInboxWorkerKind="dedicated";
    sharedInboxWorker=new Worker("./js/dedicatedworker-inbox-runtime.js?v=13",{type:"module"});
    sharedInboxPort=sharedInboxWorker;
   }else{
    throw new Error("Этот браузер не поддерживает Worker. Старый UUID-транспорт отключён.");
   }
   sharedInboxTransportActive=true;
   sharedInboxPort.addEventListener("message",async event=>{
    const message=event.data||{};
    if(message.type==="PAIRWISE_PUSH_TARGET_REQUEST"){
     debug("[Pairwise push bootstrap] SharedWorker requested target; permission="+(("Notification" in window)?Notification.permission:"unsupported")+".");
     void (async()=>{
      let signedEncryptedPushTarget=null;
      try{
       if(("Notification" in window)&&Notification.permission==="granted"){
        const subscriptionId=await getOneSignalSubscriptionId();
        if(subscriptionId)signedEncryptedPushTarget=await getCachedOwnSignedEncryptedPushTarget(state.supabaseUserId,subscriptionId);
       }
      }catch(error){debug("[Pairwise push bootstrap] Не удалось прочитать локальный target: "+(error.message||String(error)));}
      sharedInboxPort?.postMessage({
       type:"PAIRWISE_PUSH_TARGET_RESULT",requestId:message.requestId,
       signedEncryptedPushTarget
      });
      debug("[Pairwise push bootstrap] target response sent; present="+!!signedEncryptedPushTarget+".");
     })();
    }else if(message.type==="PAIRWISE_OUTBOX_SENT"){
     pairwiseOutboxNotificationQueue=pairwiseOutboxNotificationQueue.then(async()=>{
      const contact=await getPairwiseContact(message.contactSurrogate);
      if(contact){
       if(message.callId&&message.messageType==="call_offer"){
        void queuePairwiseCallPush(contact,"incoming_call",message.callId,Date.now()+45_000);
       }else if(message.callId&&message.messageType==="call_cancel"){
        void queuePairwiseCallPush(contact,"call_cancelled",message.callId,Date.now()+120_000);
       }else if(message.messageId&&message.messageType==="text"){
        void sendPairwisePush(contact,"new_message",message.pushCallId,Date.now()+24*60*60*1000)
         .catch(error=>debug("[pairwise push] Не удалось отправить push сообщения: "+(error.message||String(error))));
       }
      }
     }).catch(error=>debug("[pairwise push] Не удалось обработать подтверждение Outbox: "+(error.message||String(error))));
    }else if(message.type==="PAIRWISE_CALL_STATE_RESULT"||message.type==="PAIRWISE_OUTBOUND_MESSAGE_RESULT"||message.type==="PAIRWISE_CONTACT_DELETE_RESULT"||
       message.type==="PAIRWISE_CONTACT_DELETE_PHASE_RESULT"){
     const pending=sharedInboxPublishRequests.get(message.requestId);
     if(pending){
      clearTimeout(pending.timeout);sharedInboxPublishRequests.delete(message.requestId);
      if(message.ok)pending.resolve(message.result);
      else pending.reject(Object.assign(new Error(message.error?.message||"Inbox Worker pairwise outbound publish failed."),{name:message.error?.name||"Error"}));
     }
    }else if(message.type==="PAIRWISE_CONTACT_DELETED"){
     const wasSelected=els.peer.value==="pairwise:"+message.contactSurrogate;
     void refreshContactOptions().then(()=>{if(wasSelected){closeContactScreen();clearError();}})
      .catch(error=>debug("[pairwise] Не удалось обновить вкладку после удаления контакта: "+(error.message||String(error))));
    }else if(message.type==="PAIRWISE_CALL_EVENT"){
     handlePairwiseCallEvent(message).catch(error=>{debug("[pairwise call] Event error: "+(error.message||String(error)));showAppNotice(error.message||String(error),true)});
    }else if(message.type==="PAIRWISE_CONVERSATION_UPDATED"){
     touchPairwiseContactActivity(message.contactSurrogate).then(()=>refreshContactOptions(els.peer.value)).catch(error=>debug("[pairwise] Не удалось обновить активность контакта: "+(error.message||String(error))));
     const peer=els.peer.value;
     if(peer){
      resolvePairwiseUiContact(peer).then(contact=>{
       if(contact?.contact_surrogate===message.contactSurrogate&&els.peer.value===peer)
        renderConversation(peer).catch(error=>debug("[pairwise chat] Не удалось обновить историю: "+(error.message||String(error))));
      }).catch(error=>debug("[pairwise chat] Не удалось обработать обновление истории: "+(error.message||String(error))));
     }
    }else if(message.type==="READY"){
     setServiceStatus(els.inboxWorkerStatus,sharedInboxWorkerKind==="shared"?"SharedWorker":"DedicatedWorker");
     debug("[Inbox Worker] runtime ready.");
    }else if(message.type==="CONNECTED"){
     debug("[Inbox Worker] pairwise v2 общий транспорт подключён; instance="+message.instanceId+"; cursor="+String(message.cursor||"0")+".");
     void reconcileIncomingPairwiseCall("worker-connected").catch(error=>debug("[pairwise call] Не удалось восстановить входящий вызов после подключения worker: "+(error.message||String(error))));
    }else if(message.type==="SESSION_UPDATE_RESULT"){
     debug("[SharedWorker Auth] обновление JWT "+(message.ok?"принято":"не принято")+"; realtime="+String(message.realtimeStatus||"unknown")+(message.reason?"; причина="+String(message.reason):"")+".");
    }else if(message.type==="PAIRWISE_CONTACT_LINKED"){
     debug("[pairwise contact link] received decrypted link event; contact="+String(message.contactSurrogate||"unknown")+".");
     void refreshContactOptions(els.peer.value).catch(error=>
      debug("[pairwise invitations] не удалось обновить адресную книгу после сообщения о связывании: "+(error.message||String(error))+".")
     );
    }else if(message.type==="REALTIME_STATUS"){
     debug("[Inbox Worker] Realtime status="+message.status+".");
     if(message.status==="SUBSCRIBED")setServiceStatus(els.supabaseStatus,"Подписка активна");
     else if(message.status==="CHANNEL_ERROR")setServiceStatus(els.supabaseStatus,"Ошибка подписки");
     else if(message.status==="TIMED_OUT")setServiceStatus(els.supabaseStatus,"Тайм-аут");
     else if(message.status==="CLOSED")setServiceStatus(els.supabaseStatus,"Отключено");
     }else if(message.type==="WORKER_DEBUG"){
     debug(String(message.message||""));
    }else if(message.type==="WORKER_ERROR"){
     setServiceStatus(els.inboxWorkerStatus,"Ошибка работы");
     debug("[Inbox Worker] "+String(message.message||"ошибка worker"));
     setServiceStatus(els.supabaseStatus,"Ошибка Inbox");
    }else if(message.type==="STATUS"){
     debug("[Inbox Worker] status="+JSON.stringify(message.snapshot||{}));
    }
   });
   sharedInboxPort.start?.();
   sharedInboxPort.postMessage({type:"CONNECT",userId:state.supabaseUserId,accessToken:data.session.access_token});
   sharedInboxAuthSubscription=authClient.auth.onAuthStateChange((eventName,session)=>{
    if(session?.user?.id?.toLowerCase()===state.supabaseUserId.toLowerCase()&&session.access_token){
     sharedInboxPort?.postMessage({type:"SESSION_UPDATE",accessToken:session.access_token});
    }else if(eventName==="SIGNED_OUT"){
     sharedInboxPort?.postMessage({type:"AUTH_UNAVAILABLE"});
    }
   }).data?.subscription||null;
   window.addEventListener("pagehide",()=>{
    try{sharedInboxPort?.postMessage({type:"DISCONNECT"});sharedInboxPort?.close?.()}catch{}
    try{sharedInboxAuthSubscription?.unsubscribe()}catch{}
    if(sharedInboxWorkerKind==="dedicated")sharedInboxWorker?.terminate?.();
   },{once:true});
   debug("[Inbox Worker] "+(sharedInboxWorkerKind==="shared"?"общий":"выделенный")+" владелец Realtime и durable recovery запущен.");
   return;
 }catch(error){
  sharedInboxTransportActive=false;
  setServiceStatus(els.inboxWorkerStatus,"Ошибка запуска");
  try{sharedInboxPort?.close?.()}catch{}
  if(sharedInboxWorkerKind==="dedicated")sharedInboxWorker?.terminate?.();
  sharedInboxPort=null;sharedInboxWorker=null;sharedInboxWorkerKind=null;
  throw new Error("Не удалось запустить Inbox Worker v2: "+(error.message||String(error)));
 }
}
function formatInvitationAge(timestamp){
 const elapsed=Math.max(0,Date.now()-Number(timestamp));
 if(elapsed<30000)return "только что";
 const rtf=new Intl.RelativeTimeFormat("ru",{numeric:"always"});
 const minutes=elapsed/60000;
 if(minutes<60)return rtf.format(-Math.max(1,Math.round(minutes)),"minute");
 const hours=elapsed/3600000;
 if(hours<24)return rtf.format(-Math.max(1,Math.round(hours)),"hour");
 const days=elapsed/86400000;
 if(days<30)return rtf.format(-Math.max(1,Math.round(days)),"day");
 const months=days/30.4375;
 if(months<12)return rtf.format(-Math.max(1,Math.round(months)),"month");
 return rtf.format(-Math.max(1,Math.round(days/365.25)),"year");
}
async function saveSelectedContactName(){
 const peer=els.peer.value,name=els.editContactName.value.trim();
 if(!isPairwiseUiPeer(peer)){setEditContactNameStatus("Не удалось сохранить. Контакт не найден.",true,"button");return}
 if(!name){setEditContactNameStatus("Не удалось сохранить. Укажите имя контакта.",true,"button");els.editContactName.focus();return}
 if(state.connecting||state.callStarted||state.peerPresent||state.outgoingCall||state.incomingCall){setEditContactNameStatus("Завершите текущий вызов, чтобы изменить имя контакта.",true,"button");return}
 els.saveContactName.disabled=true;setEditContactNameStatus("");await refreshEditContactNameConflict();
 if(editContactNameConflict||editContactNameCheckPending){updateCallButtons();return}
 try{
  const contact=await getPairwiseContact(peer.slice("pairwise:".length));if(!contact)throw Error("Pairwise-контакт не найден в локальной адресной книге.");
  await savePairwiseContact({contact_surrogate:contact.contact_surrogate,display_name:name,permission_ciphertext:contact.permission_ciphertext,current_outgoing_secret:contact.current_outgoing_secret,local_is_canonical_a:contact.local_is_canonical_a});
  await refreshContactOptions(peer);els.contactScreenName.textContent=name;
  const item=Array.from(els.contactList.querySelectorAll(".contact-list-item")).find(x=>x.dataset.peer===peer);
  if(item){const avatar=item.querySelector(".contact-avatar");if(avatar){els.contactScreenAvatar.textContent=avatar.textContent;els.contactScreenAvatar.style.backgroundColor=avatar.style.backgroundColor||"var(--accent)"}}
  clearError();setStatus("Имя контакта сохранено","Новое имя хранится только на этом устройстве.","idle");
  debug("Локальное имя контакта изменено на: "+name+".");closeContactEditScreen();
 }catch(error){
  if(error?.message==="pairwise_contact_name_conflict"){editContactNameConflict=true;setEditContactNameStatus("Не удалось сохранить. Контакт с таким именем уже существует.",true,"button");}
  else setEditContactNameStatus("Не удалось сохранить имя контакта: "+(error.message||String(error)),true,"button");
 }finally{updateCallButtons()}
}

async function deleteSelectedContact(){
 const peer=els.peer.value;
 if(!isPairwiseUiPeer(peer)){
  showError("Сначала выберите сохранённый контакт.");
  return;
 }
 if(state.connecting||state.callStarted||state.peerPresent||state.outgoingCall||state.incomingCall){
  showError("Сначала завершите текущий вызов, чтобы удалить контакт.");
  return;
 }
 const contactSurrogate=peer.slice("pairwise:".length);
 els.confirmDeleteContact.disabled=true;
 let workerBlocked=false;
 let localDeleted=false;
 let ownInvitationUrlToClear=null;
 try{
  const contact=await getPairwiseContact(contactSurrogate);
  if(Array.isArray(contact?.invitation_hashes)&&contact.invitation_hashes.length){
   try{
    const ownInvitationUrl=await getMyInvitation();
    if(ownInvitationUrl){
     const ownInvitationId=decodePairwiseInvitationInput(ownInvitationUrl).invitation_id;
     if(contact.invitation_hashes.includes(await hashPairwiseInvitationId(ownInvitationId)))ownInvitationUrlToClear=ownInvitationUrl;
    }
   }catch{}
  }
  if(sharedInboxTransportActive&&sharedInboxPort){
   workerBlocked=true;
   await setPairwiseContactDeletionPhase("BEGIN_DELETE_PAIRWISE_CONTACT",contactSurrogate);
  }
  await deletePairwiseContactInWorker(contactSurrogate,ownInvitationUrlToClear);
  localDeleted=true;
  workerBlocked=false;
  await refreshContactOptions();
  closeContactScreen();
  clearError();
  setStatus("Контакт удалён","Локальные данные удалены. Серверное удаление будет выполнено при подключении.","idle");
 }catch(error){
  if(workerBlocked&&!localDeleted){
   await setPairwiseContactDeletionPhase("ABORT_DELETE_PAIRWISE_CONTACT",contactSurrogate).catch(abortError=>
    debug("[pairwise deletion] Не удалось снять временную блокировку: "+(abortError.message||String(abortError))));
   workerBlocked=false;
  }
  showError((localDeleted?"Контакт удалён локально, но не удалось обновить интерфейс: ":"Не удалось удалить контакт: ")+(error.message||String(error)));
  closeContactDeleteScreen();
 }finally{updateCallButtons()}
}

let importingContact=false;
let contactScreenReturnTarget="main";
let currentPairwiseInvitation=null;
let matchingPairwiseContact=null;
let invitationHashAlreadyKnown=false;
let pairwiseNameConflict=false;
let pendingRedeemedPairwiseContact=null;
let contactNameLookupRevision=0;
let contactInvitationLookupError=null;

const normalizeContactName=normalizePairwiseContactName;
function setContactNameStatus(message="",isWarning=false){
 els.contactNameStatus.textContent=message;
 els.contactNameStatus.classList.toggle("hidden",!message);
 els.contactNameStatus.classList.toggle("hint-error",!!message&&isWarning);
}
function updateImportContactButton(){
 const hasInvitation=!!els.contactPackage.value.trim();
 els.importContact.disabled=importingContact||!hasInvitation||pairwiseNameConflict;
 const updating=!!matchingPairwiseContact&&!invitationHashAlreadyKnown;
 const label=els.importContact.querySelector("span");
 if(label)label.textContent=updating?"Обновить":"Добавить";
 const heading=$("add-contact-screen-title");
 if(heading)heading.textContent=updating?"Обновить контакт":"Добавить контакт";
}
async function refreshContactNameState(){
 const revision=++contactNameLookupRevision;
 contactInvitationLookupError=null;
 const invitation=currentPairwiseInvitation;
 const name=els.contactName.value.trim();
 if(!invitation){
  matchingPairwiseContact=null;invitationHashAlreadyKnown=false;pairwiseNameConflict=false;
  setContactNameStatus("");updateImportContactButton();return null;
 }
 try{
  const contacts=await getLocalPairwiseContacts();
  const invitationHash=await hashPairwiseInvitationId(invitation.invitation_id);
  const localInvitationMatches=contacts.filter(contact=>
   Array.isArray(contact?.invitation_hashes)&&contact.invitation_hashes.includes(invitationHash));
  if(localInvitationMatches.length>1)throw Error("duplicate_local_pairwise_contact");
  const targetSurrogate=localInvitationMatches[0]?.contact_surrogate||
   await inspectPairwiseInvitation(getSupabaseClient(),invitation);
  const matches=targetSurrogate?contacts.filter(contact=>contact?.contact_surrogate===targetSurrogate):[];
  if(matches.length>1)throw Error("duplicate_local_pairwise_contact");
  const state=resolvePairwiseContactNameState({invitation,invitationHash,contacts,name,targetSurrogate});
  if(revision!==contactNameLookupRevision||invitation!==currentPairwiseInvitation)return null;
  const existingLocalContact=matches[0]||state.existingContact||null;
  const pairAlreadyExists=!!targetSurrogate||!!state.existingContact||!!existingLocalContact;
  invitationHashAlreadyKnown=!!localInvitationMatches[0];
  const matchMethod=invitationHashAlreadyKnown?"invitation_hash":targetSurrogate?"server_surrogate":"none";
  debug("[contact invitation] local match lookup; contacts="+contacts.length+
   "; invitation_hash_matches="+localInvitationMatches.length+
   "; server_preview="+(targetSurrogate?"matched":"none")+
   "; match="+matchMethod+".");
  matchingPairwiseContact=existingLocalContact&&!invitationHashAlreadyKnown?existingLocalContact:null;
  pairwiseNameConflict=!existingLocalContact&&!!state.nameConflict;
  if(!existingLocalContact&&pairAlreadyExists&&state.nameConflict){
   setContactNameStatus("Контакт с таким именем уже существует.",true);
  }else if(!existingLocalContact&&pairAlreadyExists){
   setContactNameStatus("Связь уже существует на сервере. Нажмите «Добавить», чтобы восстановить контакт.",false);
  }else if(existingLocalContact&&!invitationHashAlreadyKnown){
   setContactNameStatus("Этот контакт уже существует: "+(existingLocalContact.display_name||"Без имени"),false);
  }else if(!pairAlreadyExists&&state.nameConflict){
   setContactNameStatus("Контакт с таким именем уже существует.",true);
  }else{
   setContactNameStatus("");
  }
  updateImportContactButton();
  return existingLocalContact;
 }catch(error){
  if(revision!==contactNameLookupRevision)return null;
  contactInvitationLookupError=error;
  matchingPairwiseContact=null;invitationHashAlreadyKnown=false;pairwiseNameConflict=true;
  setContactNameStatus(error?.message==="cannot_redeem_own_invitation"?"Это ваше приглашение. Его может принять другой пользователь.":"Не удалось проверить имя контакта. Повторите проверку.",true);
  updateImportContactButton();
  debug("Не удалось проверить совпадение имени контакта: "+(error.message||String(error)));
  return null;
 }
}
async function openExistingPairwiseContact(contact,expectedRevision=null,expectedInvitation=null){
 if(!contact||typeof contact.contact_surrogate!=="string")throw Error("invalid_existing_pairwise_contact");
 const peerId=pairwiseUiPeerId(contact.contact_surrogate);
 await refreshContactOptions(peerId);
 if(expectedRevision!==null&&
    (contactInvitationLookupRevision!==expectedRevision||currentPairwiseInvitation!==expectedInvitation))return false;
 const item=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]")).find(node=>node.dataset.peer===peerId);
 if(!item)throw Error("pairwise_existing_contact_local_state_missing");
 closeAddContactScreen();
 openContactScreen(item,false,{returnTo:"main"});
 clearError();
 debug("Открыта карточка уже существующего Pairwise v2 контакта: "+contact.contact_surrogate.slice(0,12)+"…");
 return true;
}
async function saveImportedPairwiseContact(contact,displayName,invitationId,responseDisplayName=""){
 const invitationHash=await runPairwiseContactImportStep("hash_invitation_fingerprint",()=>hashPairwiseInvitationId(invitationId),debug);
 if(Array.isArray(contact.invitation_hashes)&&!contact.invitation_hashes.includes(invitationHash))throw Error("pairwise_invitation_fingerprint_mismatch");
 const record={contact_surrogate:contact.contact_surrogate,display_name:displayName,invitation_hashes:[invitationHash]};
 for(const key of ["permission_ciphertext","current_outgoing_secret","local_is_canonical_a","peer_proposed_keys","own_rsa_public_key","own_rsa_private_key","own_rsa_private_keys","peer_rsa_public_key","pending_rotation_secret","pending_rotation_header","pending_outgoing_secret","pending_outgoing_rsa_public_key","pending_outgoing_rsa_private_key","outgoing_rotation_required","invitation_hashes"]){
  if(Object.prototype.hasOwnProperty.call(contact,key))record[key]=contact[key];
 }
 debug("[pairwise contact link] saving local contact; surrogate="+contact.contact_surrogate+"; displayNamePresent="+!!displayName+"; displayNameLength="+String(displayName||"").length+".");
 const savedContact=await runPairwiseContactImportStep("save_local_contact",()=>savePairwiseContact(record,{generateDisplayNameIfEmpty:true}),debug);
 if(els.saveResponseDisplayName.checked&&responseDisplayName){
  els.profileDisplayName.value=responseDisplayName;
  await runPairwiseContactImportStep("save_profile_display_name",async()=>persistProfileDisplayName(),debug);
 }
 debug("[pairwise contact link] local save verified; displayNamePresent="+(typeof savedContact.display_name==="string"&&!!savedContact.display_name.trim())+"; displayNameLength="+String(savedContact.display_name||"").length+"; matchesRequested="+(savedContact.display_name===displayName)+".");
 const linkBody={invitation_id:invitationId};if(responseDisplayName)linkBody.display_name=responseDisplayName;
 const linkResult=await runPairwiseContactImportStep("enqueue_pairwise_contact_linked",()=>publishPairwiseTypedMessageInWorker(savedContact,"PAIRWISE_CONTACT_LINKED",linkBody,"pairwise-contact-linked:"+invitationId),debug);
 debug("[pairwise contact link] encrypted link message acknowledged; surrogate="+contact.contact_surrogate+"; resultPresent="+!!linkResult+".");
 const peerId=pairwiseUiPeerId(contact.contact_surrogate);
 await runPairwiseContactImportStep("refresh_contact_options",()=>refreshContactOptions(peerId),debug);
 els.contactPackage.value="";updatePasteContactButton();els.contactName.value="";
 currentPairwiseInvitation=null;matchingPairwiseContact=null;pairwiseNameConflict=false;pendingRedeemedPairwiseContact=null;
 setContactNameStatus("");closeAddContactScreen();clearError();
 debug("Pairwise v2 контакт добавлен: "+savedContact.display_name+"; contact_surrogate="+contact.contact_surrogate.slice(0,12)+"…");
 const item=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]")).find(node=>node.dataset.peer===peerId);
 if(item)openContactScreen(item,false,{returnTo:"main"});else debug("Pairwise-контакт сохранён, но карточку не удалось открыть автоматически.");
}
async function importContactFromInput(){
 if(importingContact)return;
 clearInlineStatus(els.importContactStatus);importingContact=true;updateImportContactButton();
 try{
  const invitation=await runPairwiseContactImportStep("read_invitation_input",async()=>currentPairwiseInvitation||extractPairwiseInvitationFromText(els.contactPackage.value),debug);
  if(!invitation)throw Error("invitation_link_not_found");
  const name=els.contactName.value.trim();
  if(!matchingPairwiseContact&&!invitationHashAlreadyKnown)void requestPushPermissionForAction("add_contact");
  const contacts=await runPairwiseContactImportStep("load_local_contacts",()=>getLocalPairwiseContacts(),debug);
  const invitationHash=await runPairwiseContactImportStep("hash_invitation",()=>hashPairwiseInvitationId(invitation.invitation_id),debug);
  const existingByInvitation=contacts.find(contact=>Array.isArray(contact?.invitation_hashes)&&contact.invitation_hashes.includes(invitationHash))||null;
  if(existingByInvitation){await runPairwiseContactImportStep("open_existing_contact",()=>openExistingPairwiseContact(existingByInvitation),debug);return;}
  const previewSurrogate=await runPairwiseContactImportStep("preview_invitation",()=>inspectPairwiseInvitation(getSupabaseClient(),invitation),debug);
  if(previewSurrogate!==null){
   if(!/^[0-9a-f]{16}$/.test(previewSurrogate))throw Error("invalid_pairwise_invitation_preview");
   const existingByPair=contacts.find(contact=>contact?.contact_surrogate===previewSurrogate)||null;
   if(existingByPair){
    await runPairwiseContactImportStep("redeem_existing_invitation",()=>redeemExistingPairwiseInvitation(getSupabaseClient(),invitation,existingByPair),debug);
    const refreshed=await runPairwiseContactImportStep("append_invitation_fingerprint",()=>appendPairwiseInvitationHash(existingByPair.contact_surrogate,invitationHash),debug);
    await runPairwiseContactImportStep("open_existing_contact",()=>openExistingPairwiseContact(refreshed||existingByPair),debug);return;
   }
   debug("Server pair already exists but local contact is absent; recovering local contact from this invitation.");
  }
  let contact=pendingRedeemedPairwiseContact;
  if(!contact){
   contact=await runPairwiseContactImportStep("redeem_new_invitation",()=>resolveRedeemedPairwiseContact(getSupabaseClient(),invitation,name,contacts,previewSurrogate),debug);
   pendingRedeemedPairwiseContact=contact;
   if(contact.pair_created!==false)await runPairwiseContactImportStep("save_issued_invitation",()=>saveIssuedPairwiseInvitation(invitation.invitation_id),debug);
  }
  const latestContacts=await runPairwiseContactImportStep("reload_local_contacts",()=>getLocalPairwiseContacts(),debug);
  const localMatches=latestContacts.filter(item=>item?.contact_surrogate===contact.contact_surrogate);
  if(localMatches.length>1)throw Error("duplicate_local_pairwise_contact");
  const latestExisting=localMatches[0]||null;
  if(latestExisting){
   if(contact.pair_created===false&&typeof contact.invitation_hash==="string"){
    const refreshed=await runPairwiseContactImportStep("append_invitation_fingerprint",()=>appendPairwiseInvitationHash(latestExisting.contact_surrogate,contact.invitation_hash),debug);
    await runPairwiseContactImportStep("open_existing_contact",()=>openExistingPairwiseContact(refreshed||latestExisting),debug);
   }else await runPairwiseContactImportStep("open_existing_contact",()=>openExistingPairwiseContact(latestExisting),debug);
   return;
  }
  await runPairwiseContactImportStep("validate_redeemed_contact",()=>{if(typeof contact.current_outgoing_secret!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(contact.current_outgoing_secret))throw Error("existing_pairwise_contact_not_found_locally");return true;},debug);
  if(hasPairwiseContactNameConflict(latestContacts,name,contact.contact_surrogate)){
   pairwiseNameConflict=true;matchingPairwiseContact=null;setContactNameStatus("Контакт с таким именем уже существует.",true);updateImportContactButton();return;
  }
  const responseDisplayName=String(els.responseDisplayName.value||getProfileDisplayName()||"").trim().slice(0,40);
  await saveImportedPairwiseContact(contact,name,invitation.invitation_id,responseDisplayName);
 }catch(error){
  const raw=String(error?.message||error);
  debug("[contact import] terminal failure; phase="+String(error?.contactImportPhase||"before_or_between_steps")+"; name="+String(error?.name||"Error")+"; message="+raw.slice(0,240)+".");
  if(raw==="cannot_redeem_own_invitation"&&currentPairwiseInvitation){showOwnInvitationScreen();return;}
  const invitationErrors=new Set(["invitation_link_not_found","invitation_invalid_or_already_used","cannot_redeem_own_invitation","invalid_invitation_link","invalid_invitation_payload","invitation_requires_https","pairwise_invitation_preview_changed","pairwise_existing_contact_local_state_missing"]);
  if(invitationErrors.has(raw)){
   els.contactInvitationEntry.classList.remove("hidden");els.contactInvitationDetails.classList.add("hidden");els.firstContactWelcome.classList.add("hidden");
   setInlineStatus(els.contactPackageStatus,raw==="invitation_link_not_found"?"Введённый текст не содержит ссылки-приглашения.":formatPairwiseContactError(error,"Приглашение недействительно."),true);els.contactPackage.focus();
  }else if(raw==="duplicate_local_pairwise_contact"||raw==="pairwise_contact_deletion_pending"){
   setContactNameStatus(formatPairwiseContactError(error,"Не удалось проверить контакт."),true);
  }else setInlineStatus(els.importContactStatus,formatPairwiseContactError(error,"Не удалось добавить контакт. Повторите попытку."),true);
 }finally{importingContact=false;updateImportContactButton();}
}
function updateScanQrButton(active){
 const label=els.scanQr.querySelector(".button-label");
 const scanIcon=els.scanQr.querySelector(".scan-qr-icon");
 const stopIcon=els.scanQr.querySelector(".scan-qr-stop-icon");
 if(label)label.textContent=active?"Остановить сканирование":"Сканировать QR-код";
 if(scanIcon)scanIcon.classList.toggle("hidden",active);
 if(stopIcon)stopIcon.classList.toggle("hidden",!active);
}
async function stopQrScan(){
 qrScanActive=false;
 if(qrStream){for(const track of qrStream.getTracks())track.stop();qrStream=null}
 els.qrVideo.srcObject=null;
 els.qrVideo.classList.add("hidden");
 updateScanQrButton(false);
}
let qrJsDecoderPromise=null;
async function getQrJsDecoder(){
 if(!qrJsDecoderPromise){
  qrJsDecoderPromise=import("https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm").then(module=>{
   const decoder=module.default||module.jsQR||module;
   if(typeof decoder!=="function")throw Error("Библиотека QR-сканирования загружена некорректно.");
   return decoder;
  }).catch(error=>{
   qrJsDecoderPromise=null;
   throw error;
  });
 }
 return qrJsDecoderPromise;
}
async function configureQrScannerButton(){
 // Кнопка доступна и в браузерах без BarcodeDetector: для них используется jsQR.
 els.scanQr.classList.remove("hidden");
}
configureQrScannerButton();
async function startQrScan(){
 if(qrScanActive){await stopQrScan();return}
 clearInlineStatus(els.qrStatus);clearError();
 try{
  if(!navigator.mediaDevices?.getUserMedia)throw Error("Этот браузер не предоставляет доступ к камере. Откройте VoiceLink по HTTPS и разрешите доступ к камере.");
  let detector=null,jsQR=null;
  if("BarcodeDetector" in window){
   try{
    if(typeof BarcodeDetector.getSupportedFormats!=="function"||
       (await BarcodeDetector.getSupportedFormats()).includes("qr_code")){
     detector=new BarcodeDetector({formats:["qr_code"]});
    }
   }catch(error){debug("Встроенный QR-сканер недоступен, включаем резервный: "+(error.message||String(error)))}
  }
  if(!detector){
   setInlineStatus(els.qrStatus,"Подключаем сканер QR-кодов…");
   jsQR=await getQrJsDecoder();
  }
  qrStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
  els.qrVideo.srcObject=qrStream;
  els.qrVideo.classList.remove("hidden");
  await els.qrVideo.play();
  const canvas=document.createElement("canvas");
  const context=canvas.getContext("2d",{willReadFrequently:true});
  if(!context)throw Error("Не удалось подготовить изображение с камеры.");
  qrScanActive=true;
  updateScanQrButton(true);
  setInlineStatus(els.qrStatus,"Наведите камеру на QR-код контакта.");
  const scan=async()=>{
   if(!qrScanActive)return;
   try{
    let value="";
    if(els.qrVideo.readyState>=HTMLMediaElement.HAVE_CURRENT_DATA&&els.qrVideo.videoWidth){
     if(detector){
      const codes=await detector.detect(els.qrVideo);
      value=codes.find(code=>code.rawValue)?.rawValue||"";
     }else{
      canvas.width=els.qrVideo.videoWidth;
      canvas.height=els.qrVideo.videoHeight;
      context.drawImage(els.qrVideo,0,0,canvas.width,canvas.height);
      const frame=context.getImageData(0,0,canvas.width,canvas.height);
      const code=jsQR(frame.data,frame.width,frame.height,{inversionAttempts:"dontInvert"});
      value=code?.data||"";
     }
    }
    if(value){
     els.contactPackage.value=value;
     els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
     await stopQrScan();
     await validateContactInvitation(value,"QR-код");
     return;
    }
   }catch(error){debug("Ошибка чтения QR: "+(error.message||String(error)))}
   if(qrScanActive)setTimeout(scan,detector?250:180);
  };
  scan();
 }catch(error){
  await stopQrScan();
  showError("Не удалось запустить сканирование QR-кода: "+(error.message||String(error)));
 }
}
let contactInvitationLookupRevision=0;
let lastValidatedContactInvitationId=null;
function formatPairwiseContactError(error,fallback){
 const raw=String(error?.message??error??"").trim();
 const messages={
  empty_invitation:"Вставьте ссылку-приглашение или отсканируйте QR-код.",
  invitation_requires_https:"Ссылка-приглашение должна начинаться с https://.",
  invitation_invalid_or_already_used:"Приглашение уже недействительно.",
  cannot_redeem_own_invitation:"Это ваше приглашение. Его может принять другой пользователь.",
  invalid_invitation_link:"Ссылка-приглашение имеет неверный формат. Проверьте её или попросите собеседника отправить новую.",
  invalid_invitation_payload:"Не удалось прочитать данные приглашения. Попросите собеседника отправить ссылку заново.",
  duplicate_local_pairwise_contact:"Этот контакт уже сохранён несколько раз. Обновите страницу и повторите попытку.",
  pairwise_existing_contact_local_state_missing:"Приглашение уже использовано, но локальные данные контакта отсутствуют. Попросите собеседника создать новую ссылку.",
  existing_pairwise_contact_credentials_mismatch:"Не удалось подтвердить ключи уже сохранённого контакта.",
  pairwise_invitation_preview_changed:"Состояние приглашения изменилось. Проверьте ссылку и повторите попытку.",
  invalid_resolved_pairwise_contact:"Не удалось подтвердить данные контакта. Попросите собеседника отправить новую ссылку.",
  pairwise_contact_deletion_pending:"Удаление этого контакта ещё завершается. Повторите попытку позже."
 };
 if(messages[raw])return messages[raw];
 if(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/i.test(raw)||/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(raw)||/^[A-Z]{2,}\d{2,}$/i.test(raw)||/^\d{5}$/.test(raw))return fallback;
 return raw||fallback;
}
let ownInvitationRevocationPending=false;
function showOwnInvitationScreen(){
 els.contactInvitationEntry.classList.add("hidden");
 els.contactInvitationDetails.classList.add("hidden");
 els.addContactScreen.classList.add("hidden");
 els.moreContactsScreen.classList.add("hidden");
 els.addByInvitationScreen.classList.add("hidden");
 els.ownInvitationScreen.classList.remove("hidden");
 els.ownInvitationStatusTitle.textContent="Ожидает принятия";
 els.ownInvitationStatusDescription.textContent="Это ваше собственное приглашение, и оно ещё действует. Его может принять только другой пользователь.";
 els.ownInvitationRevoke.classList.remove("hidden");
 els.ownInvitationRevokeConfirmation.classList.add("hidden");
 els.ownInvitationRevoke.disabled=false;
 els.ownInvitationRevokeConfirm.disabled=false;
 clearInlineStatus(els.ownInvitationActionStatus);
 ownInvitationRevocationPending=false;
 syncContactScreenOpenClass();
 els.ownInvitationScreenBack.focus();
}
function openOwnInvitationRevokeConfirmation(){
 if(ownInvitationRevocationPending)return;
 els.ownInvitationRevoke.classList.add("hidden");
 els.ownInvitationRevokeConfirmation.classList.remove("hidden");
 clearInlineStatus(els.ownInvitationActionStatus);
 els.ownInvitationRevokeCancel.focus();
}
function cancelOwnInvitationRevokeConfirmation(){
 if(ownInvitationRevocationPending)return;
 els.ownInvitationRevokeConfirmation.classList.add("hidden");
 els.ownInvitationRevoke.classList.remove("hidden");
 clearInlineStatus(els.ownInvitationActionStatus);
 els.ownInvitationRevoke.focus();
}
async function confirmOwnInvitationRevocation(){
 if(ownInvitationRevocationPending||!currentPairwiseInvitation)return;
 ownInvitationRevocationPending=true;
 els.ownInvitationRevokeConfirm.disabled=true;
 els.ownInvitationRevokeCancel.disabled=true;
 clearInlineStatus(els.ownInvitationActionStatus);
 try{
  await revokePairwiseInvitation(getSupabaseClient(),currentPairwiseInvitation);
  try{await deleteIssuedPairwiseInvitation(currentPairwiseInvitation.invitation_id)}catch(error){debug("Не удалось удалить локальный ключ аннулированного приглашения: "+(error.message||String(error)))}
  els.ownInvitationStatusTitle.textContent="Приглашение аннулировано";
  els.ownInvitationStatusDescription.textContent="Ссылка больше не работает. Для нового подключения потребуется создать другое приглашение.";
  els.ownInvitationRevokeConfirmation.classList.add("hidden");
  els.ownInvitationRevoke.classList.add("hidden");
  setInlineStatus(els.contactPackageStatus,"Приглашение аннулировано. Для подключения создайте новую ссылку.",false);
 }catch(error){
  const raw=String(error?.message||error);
  if(raw==="invitation_invalid_or_already_used"){
   els.ownInvitationStatusTitle.textContent="Приглашение больше недействительно";
   els.ownInvitationStatusDescription.textContent="Возможно, его уже приняли или аннулировали. Эта ссылка больше не работает.";
   els.ownInvitationRevokeConfirmation.classList.add("hidden");
   els.ownInvitationRevoke.classList.add("hidden");
  }else{
   setInlineStatus(els.ownInvitationActionStatus,formatPairwiseContactError(error,"Не удалось аннулировать приглашение. Проверьте подключение и повторите попытку."),true);
  }
 }finally{
  ownInvitationRevocationPending=false;
  els.ownInvitationRevokeConfirm.disabled=false;
  els.ownInvitationRevokeCancel.disabled=false;
 }
}
function extractPairwiseInvitationFromText(value){
 const text=String(value??"");
 if(!text.trim())return null;
 const candidates=[];
 if(text.trim().startsWith("#"))candidates.push(text.trim());
 const urlPattern=/https?:\/\/[^\s<>"'`]+/gi;
 for(const match of text.matchAll(urlPattern)){
    const candidate=match[0].replace(/[),.!?;:}\]»]+$/g,"");
  if(candidate)candidates.push(candidate);
 }
 for(const candidate of candidates){
  try{return decodePairwiseInvitationInput(candidate)}catch{}
 }
 return null;
}
async function validateContactInvitation(value,source="Ссылка-приглашение"){
 const revision=++contactInvitationLookupRevision,invitation=String(value??"");
 els.ownInvitationScreen.classList.add("hidden");
 els.contactInvitationEntry.classList.remove("hidden");els.contactInvitationDetails.classList.add("hidden");els.firstContactWelcome.classList.add("hidden");els.addContactScreen.classList.add("hidden");els.moreContactsScreen.classList.add("hidden");els.addByInvitationScreen.classList.remove("hidden");clearInlineStatus(els.contactPackageStatus);clearInlineStatus(els.contactNameStatus);clearInlineStatus(els.importContactStatus);clearInlineStatus(els.qrStatus);
 currentPairwiseInvitation=null;matchingPairwiseContact=null;pairwiseNameConflict=false;pendingRedeemedPairwiseContact=null;setContactNameStatus("");updateImportContactButton();
 if(!invitation){lastValidatedContactInvitationId=null;els.contactName.value="";els.contactInvitationEntry.classList.remove("hidden");clearInlineStatus(els.contactPackageStatus);return false}
 try{
  const contact=extractPairwiseInvitationFromText(invitation);
  if(!contact)throw Error("invitation_link_not_found");
  if(revision!==contactInvitationLookupRevision||invitation!==els.contactPackage.value)return false;
  currentPairwiseInvitation=contact;
  if(lastValidatedContactInvitationId!==contact.invitation_id){
   els.contactName.value=contact.display_name||"";
   lastValidatedContactInvitationId=contact.invitation_id;
  }
  if(revision!==contactInvitationLookupRevision||invitation!==els.contactPackage.value)return false;
  updateResponseDisplayNameSection();const existingLocalContact=await refreshContactNameState();
  if(contactInvitationLookupError)throw contactInvitationLookupError;
  if(revision!==contactInvitationLookupRevision||invitation!==els.contactPackage.value)return false;
  debug("[contact invitation] validation complete; localExisting="+!!existingLocalContact+"; fingerprintKnown="+invitationHashAlreadyKnown+"; next="+(invitationHashAlreadyKnown?"open_existing_card":"show_name_entry")+".");
  if(existingLocalContact){
   const opened=await openExistingPairwiseContact(existingLocalContact,revision,contact);
   if(!opened)return false;
   return true;
  }
  els.contactInvitationEntry.classList.add("hidden");
  els.contactInvitationDetails.classList.remove("hidden");
  els.firstContactWelcome.classList.toggle("hidden",allContacts.length!==0);
  showAddContactNameScreen();
  clearInlineStatus(els.qrStatus);els.contactName.focus();return true;
 }catch(error){
  if(revision!==contactInvitationLookupRevision)return false;
  if(error?.message==="cannot_redeem_own_invitation"&&currentPairwiseInvitation){showOwnInvitationScreen();return true;}
  els.contactInvitationEntry.classList.remove("hidden");
  els.contactInvitationDetails.classList.add("hidden");
  els.firstContactWelcome.classList.add("hidden");
  els.addContactScreen.classList.add("hidden");els.addByInvitationScreen.classList.remove("hidden");syncContactScreenOpenClass();
  clearInlineStatus(els.contactNameStatus);
  setInlineStatus(els.contactPackageStatus,error?.message==="invitation_link_not_found"?"Введённый текст не содержит ссылки-приглашения.":formatPairwiseContactError(error,"Не удалось проверить приглашение. Проверьте ссылку и попросите собеседника отправить её заново."),true);return false;
 }
}
function updatePasteContactButton(){
 const hasValue=els.contactPackage.value.length>0;
 const label=els.pasteContact.querySelector(".button-label");
 const pasteIcon=els.pasteContact.querySelector(".paste-contact-icon");
 const clearIcon=els.pasteContact.querySelector(".paste-contact-clear-icon");
 if(label)label.textContent=hasValue?"Очистить":"Вставить";
 if(pasteIcon)pasteIcon.classList.toggle("hidden",hasValue);
 if(clearIcon)clearIcon.classList.toggle("hidden",!hasValue);
 els.pasteContact.disabled=false;
}
els.contactPackage.addEventListener("input",()=>{
 contactInvitationLookupRevision++;
 updateImportContactButton();updatePasteContactButton();
 void validateContactInvitation(els.contactPackage.value,"Ручной ввод");
});
els.contactPackage.addEventListener("paste",()=>{setTimeout(()=>validateContactInvitation(els.contactPackage.value,"Вставленная ссылка"),0);});
els.pasteContact.addEventListener("click",pasteContactInvitation);
updatePasteContactButton();
els.contactName.addEventListener("input",()=>{void refreshContactNameState()});
let responseDisplayNameWasPresent=false;
function updateSaveResponseDisplayNameOption(){const hasName=!!els.responseDisplayName.value.trim();els.saveResponseDisplayNameLabel.classList.toggle("hidden",!hasName);els.saveResponseDisplayName.disabled=!hasName;if(hasName&&!responseDisplayNameWasPresent)els.saveResponseDisplayName.checked=true;if(!hasName)els.saveResponseDisplayName.checked=false;responseDisplayNameWasPresent=hasName;}
 els.responseDisplayName.addEventListener("input",updateSaveResponseDisplayNameOption);
 updateSaveResponseDisplayNameOption();
let moreContactsResponseDisplayNameWasPresent=false;
function updateMoreContactsSaveResponseDisplayNameOption(){
 const hasName=!!els.moreContactsResponseDisplayName.value.trim();
 els.moreContactsSaveResponseDisplayNameLabel.classList.toggle("hidden",!hasName);
 els.moreContactsSaveResponseDisplayName.disabled=!hasName;
 if(hasName&&!moreContactsResponseDisplayNameWasPresent)els.moreContactsSaveResponseDisplayName.checked=true;
 if(!hasName)els.moreContactsSaveResponseDisplayName.checked=false;
 moreContactsResponseDisplayNameWasPresent=hasName;
}
function updateMoreContactsResponseDisplayNameSection(){
 const profileName=getProfileDisplayName();
 els.moreContactsResponseDisplayNameSection.classList.toggle("hidden",!!profileName);
 if(profileName){
  els.moreContactsResponseDisplayName.value="";
  els.moreContactsSaveResponseDisplayName.checked=false;
  updateMoreContactsSaveResponseDisplayNameOption();
 }
}
els.moreContactsResponseDisplayName.addEventListener("input",updateMoreContactsSaveResponseDisplayNameOption);
els.importContact.addEventListener("click",()=>{void importContactFromInput()});
updateImportContactButton();
let currentInvitationShareContent="";
let currentInvitationShareImage=null;
async function createInvitationShareImage(){
 const canvas=document.createElement("canvas");
 canvas.width=1200;canvas.height=630;
 const context=canvas.getContext("2d");
 if(!context)throw new Error("Canvas недоступен");
 const gradient=context.createLinearGradient(0,0,1200,630);
 gradient.addColorStop(0,"#10233d");gradient.addColorStop(1,"#1b4770");
 context.fillStyle=gradient;context.fillRect(0,0,1200,630);
 context.fillStyle="rgba(255,255,255,.08)";
 context.beginPath();context.arc(1060,90,260,0,Math.PI*2);context.fill();
 context.beginPath();context.arc(120,620,260,0,Math.PI*2);context.fill();
 context.lineCap="round";context.lineJoin="round";
 context.fillStyle="#ffffff";
 context.font="600 74px system-ui, sans-serif";
 context.fillText("VoiceLink",88,142);
 context.fillStyle="#dcecff";
 context.font="500 48px system-ui, sans-serif";
 context.fillText("Давай общаться",88,230);
 context.font="400 31px system-ui, sans-serif";
 context.fillStyle="#b9d4f1";
 context.fillText("Быстро и конфиденциально",88,286);
 // Simple conversation illustration: two chat bubbles and a sound wave.
 context.fillStyle="#ffffff";
 context.beginPath();context.roundRect(720,190,310,190,42);context.fill();
 context.beginPath();context.moveTo(790,365);context.lineTo(760,425);context.lineTo(855,380);context.fill();
 context.fillStyle="#4e8dcc";
 context.beginPath();context.roundRect(850,300,260,160,38);context.fill();
 context.beginPath();context.moveTo(1030,445);context.lineTo(1080,500);context.lineTo(1080,440);context.fill();
 context.strokeStyle="#ffffff";context.lineWidth=15;
 context.beginPath();context.moveTo(800,280);context.lineTo(800,305);context.moveTo(850,250);context.lineTo(850,335);context.moveTo(900,270);context.lineTo(900,315);context.stroke();
 context.fillStyle="#ffffff";
 context.font="500 25px system-ui, sans-serif";
 context.fillText("ПРИСОЕДИНЯЙСЯ",88,535);
 const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
 if(!blob)throw new Error("Не удалось подготовить картинку");
 return new File([blob],"voicelink-invite.png",{type:"image/png"});
}
async function handleCreateInvitationClick(){
 currentInvitationShareContent="";currentInvitationShareImage=null;els.shareInvite.disabled=true;
 await requestPushPermissionForAction("create_invitation");
 clearInlineStatus(els.moreContactsInvitationStatus);clearInlineStatus(els.invitationScreenStatus);
 const created=await createContactInvitation();
 if(!created)return;
 els.moreContactsScreen.classList.add("hidden");
 els.invitationScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
 els.invitationScreenBack.focus();
 const value=els.inviteUrl.textContent.trim();
 if(!value)return;
 const shareText="Ссылка для связи со мной через VoiceLink:";
 currentInvitationShareContent=shareText+"\n"+value;
 try{currentInvitationShareImage=await createInvitationShareImage();}
 catch(error){debug("[Share image] "+String(error?.message||error));}
 const qrNote=els.inviteQr.childElementCount?"":" QR-код пока недоступен.";
 let copied=false;
 try{
  copied=navigator.clipboard?.writeText
   ?await navigator.clipboard.writeText(currentInvitationShareContent).then(()=>true,()=>copyInviteFallback(currentInvitationShareContent))
   :copyInviteFallback(currentInvitationShareContent);
 }catch{copied=copyInviteFallback(currentInvitationShareContent)}
 els.shareInvite.disabled=!value||!currentInvitationShareContent||typeof navigator.share!=="function";
 const message=copied
  ?"Ссылка скопирована, картинка готова к отправке."
  :"Не удалось скопировать автоматически. Используйте кнопку копирования или выделите ссылку вручную.";
 setInlineStatus(els.invitationScreenStatus,message+qrNote,!copied||!!qrNote);
}
async function handleShareInvitationClick(){
 const shareContent=currentInvitationShareContent;
 if(!shareContent||!els.inviteUrl.textContent.trim()||typeof navigator.share!=="function"){els.shareInvite.disabled=true;return;}
 if(typeof navigator.share!=="function"){
  setInlineStatus(els.invitationScreenStatus,"Системное меню «Поделиться» не поддерживается этим браузером. Используйте ссылку или QR-код.");
  return;
 }
 const shareData={title:"Связь через VoiceLink",text:shareContent};
 if(currentInvitationShareImage)shareData.files=[currentInvitationShareImage];
 if(navigator.canShare&&!navigator.canShare(shareData)){
  setInlineStatus(els.invitationScreenStatus,"Системное меню не поддерживает это содержимое.",true);
  return;
 }
 // Invoke synchronously in this click handler, before any await, to preserve
 // the browser's transient user activation required by Web Share.
 let sharePromise;
 try{sharePromise=navigator.share(shareData)}
 catch(error){
  setInlineStatus(els.invitationScreenStatus,error?.name==="NotAllowedError"
   ?"Браузер не разрешил открыть меню. Нажмите «Поделиться» ещё раз."
   :"Не удалось открыть меню «Поделиться».",true);
  return;
 }
 try{
  await sharePromise;
  setInlineStatus(els.invitationScreenStatus,"Меню «Поделиться» закрыто.");
 }catch(error){
  const cancelled=error?.name==="AbortError";
  setInlineStatus(els.invitationScreenStatus,cancelled?"Отправка отменена.":"Не удалось открыть меню «Поделиться».",!cancelled);
 }
}
els.moreContactsCreateInvite.addEventListener("click",handleCreateInvitationClick);
async function handleEnablePushClick(){
 if(!els.enablePush)return;
 if(("Notification" in window)&&Notification.permission==="denied"){
  els.pushPermissionHint.textContent="Разрешение заблокировано браузером. Чтобы включить уведомления, откройте меню значка слева от адреса сайта → Разрешения сайта → Уведомления → Разрешить. В Firefox Android это меню защиты/замка сайта; в Chrome — значок настроек сайта. После изменения вернитесь сюда: статус обновится автоматически.";
  els.pushPermissionHint.classList.remove("hidden");
  return;
 }
 els.enablePush.disabled=true;
 try{
  const pushEnabled=await requestPushPermissionForAction("explicit_enable_push");
  if(!pushEnabled)throw new Error("OneSignal не подтвердил Web Push Subscription для текущей Supabase identity.");
  updateWebPushStatus();updatePushPermissionHint();
  showAppNotice("Push-уведомления включены.");
 }catch(error){
  debug("[OneSignal permission] enable failed; "+String(error?.name||"Error")+": "+String(error?.message||error).slice(0,180)+".");
  updateWebPushStatus();updatePushPermissionHint();
  showAppNotice(error.message||"Не удалось включить push-уведомления.",true);
 }finally{els.enablePush.disabled=false;}
}
els.enablePush?.addEventListener("click",handleEnablePushClick);
els.shareInvite.addEventListener("click",handleShareInvitationClick);
function openProfileScreen(){
 clearError();
 updatePushPermissionHint();updateWebPushStatus();
 els.profileScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
 els.profileScreenBack.focus();
}
function closeProfileScreen(){
 els.profileScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.profileDockButton.focus();
}
async function closeInvitationScreen(){
 const issuedUrl=els.inviteUrl.textContent.trim();
 currentInvitationShareContent="";els.shareInvite.disabled=true;
 els.invitationScreen.classList.add("hidden");
 els.moreContactsScreen.classList.remove("hidden");
 els.inviteUrl.textContent="";
 els.inviteQr.replaceChildren();
 clearInlineStatus(els.invitationScreenStatus);
 updateInviteCopyButton();
 syncContactScreenOpenClass();
 els.moreContactsCreateInvite.focus();
 if(issuedUrl){
  try{await clearMyInvitation(issuedUrl)}catch(error){debug("Не удалось очистить указатель приглашения: "+(error.message||String(error)))}
 } 
}
let diagnosticReturnFocus=null;
let diagnosticPostQuantumSnapshot=[];
let diagnosticPostQuantumCheckPromise=null;
let diagnosticPqCryptaTlsPromise=null;
async function refreshPostQuantumDiagnostics(){
 const status=els.diagnosticPqcStatus,details=els.diagnosticPqcDetails;
 if(status)status.textContent="Проверяем возможности WebCrypto этого браузера…";
 if(details)details.replaceChildren();
 const renderRows=rows=>{
  if(details){
   const fragment=document.createDocumentFragment();
   for(const item of rows){
    const row=document.createElement("div");row.className="diagnostic-contact-stat";
    const label=document.createElement("span");label.textContent=item.label;
    const value=document.createElement("strong");
    value.textContent=item.status==="supported"?"Поддерживается":item.status==="unsupported"?"Не поддерживается":item.status==="error"?"Ошибка проверки":item.status==="checking"?"Идёт проверка…":"Не определяется";
    value.title=item.detail;
    row.append(label,value);fragment.append(row);
    const note=document.createElement("p");note.className="debug-meta";note.textContent=item.detail;fragment.append(note);
   }
   details.replaceChildren(fragment);
  }
  if(status){
   const supported=rows.filter(item=>item.status==="supported"&&item.id!=="tls-pq").length;
   status.textContent="Проверено пунктов: "+rows.length+"; поддерживается браузером: "+supported+". Проверка TLS выполняется отдельно и не задерживает остальные пункты.";
  }
 };
 try{
  if(!diagnosticPostQuantumCheckPromise)diagnosticPostQuantumCheckPromise=inspectPostQuantumCapabilities();
  const rows=await diagnosticPostQuantumCheckPromise;
  diagnosticPostQuantumSnapshot=rows;
  renderRows(rows);
  // Start only after local checks have rendered; never await the network probe here.
  if(!diagnosticPqCryptaTlsPromise){
   diagnosticPqCryptaTlsPromise=inspectPqCryptaTls();
   void diagnosticPqCryptaTlsPromise.then(result=>{
    diagnosticPostQuantumSnapshot=diagnosticPostQuantumSnapshot.map(item=>
     item.id==="tls-pq"?{...item,...result}:item
    );
    renderRows(diagnosticPostQuantumSnapshot);
    debug("[PQC TLS] "+result.status+": "+result.detail);
    if(!els.diagnosticScreen.classList.contains("hidden"))void uploadAccumulatedDiagnostics();
   }).finally(()=>{diagnosticPqCryptaTlsPromise=null});
  }
  return rows;
 }catch(error){
  diagnosticPostQuantumCheckPromise=null;
  if(status)status.textContent="Не удалось проверить возможности браузера: "+String(error?.message||error);
  return [];
 }
}
let diagnosticContactsSnapshot={contacts:[],createdInvitations:[],inboxCursor:"-1"};
let diagnosticContactRenderRevision=0;
let diagnosticContactsLoadRevision=0;
function diagnosticSequenceValue(value){return value===null||value===undefined?"—":String(value)}
function diagnosticRotationTime(value){if(!Number.isSafeInteger(value)||value<0)return "ещё не выполнялась";return new Date(value).toLocaleString("ru-RU",{dateStyle:"medium",timeStyle:"medium"})}
function renderDiagnosticContactDetails(){
 const revision=++diagnosticContactRenderRevision;
 const query=String(els.diagnosticContactSearch?.value||"").trim();
 const contacts=diagnosticContactsSnapshot.contacts;
 const contact=findDiagnosticContact(contacts,query);
 if(els.diagnosticContactSearchClear)els.diagnosticContactSearchClear.classList.toggle("hidden",!els.diagnosticContactSearch?.value);
 const invitationSummary=summarizeDiagnosticInvitations(contacts,diagnosticContactsSnapshot.createdInvitations);
 const invitationStatus="Создано приглашений на этом устройстве: "+invitationSummary.created+"; из них погашено: "+invitationSummary.redeemed+".";
 if(!contact){
  els.diagnosticContactDetails.replaceChildren();
  els.diagnosticContactsStatus.textContent="Контактов: "+contacts.length+". "+invitationStatus+(query?" По запросу «"+query+"» ничего не найдено.":" Пока нет сохранённых контактов.");
  return;
 }
 const contactName=String(contact.display_name||"Без имени"),surrogate=String(contact.contact_surrogate||"");
 els.diagnosticContactsStatus.textContent="Контактов: "+contacts.length+". "+invitationStatus;
 els.diagnosticContactDetails.replaceChildren();
 const loading=document.createElement("p");loading.className="debug-meta";loading.textContent="Загружаем последовательности…";els.diagnosticContactDetails.append(loading);
 void (async()=>{
  try{
   const [transport,inner]=await Promise.all([getPairwiseTransportSequenceState(surrogate),getPairwiseSequenceState(surrogate)]);
   if(revision!==diagnosticContactRenderRevision)return;
   const outgoingFingerprint=await fingerprintKeyMaterial(contact.current_outgoing_secret,"pairwise-outgoing-symmetric");
   const incomingSecrets=Array.isArray(contact.peer_proposed_keys)?contact.peer_proposed_keys:[];
   const incomingFingerprints=(await Promise.all(incomingSecrets.map(secret=>
    fingerprintKeyMaterial(secret,"pairwise-incoming-symmetric")
   ))).join(", ")||"—";
   if(revision!==diagnosticContactRenderRevision)return;
   const linkedHashes=Array.isArray(contact.invitation_hashes)?contact.invitation_hashes:[];
   const redeemedHere=countDiagnosticContactRedemptions(contact,diagnosticContactsSnapshot.createdInvitations);
   const card=document.createElement("div");card.className="diagnostic-contact-card";
   const heading=document.createElement("h3");heading.className="diagnostic-contact-name";heading.textContent=contactName;card.append(heading);
   const rows=[
    ["Отправка · транспортный sender_seq",diagnosticSequenceValue(transport.outgoing_sender_seq)],
    ["Отправка · внутренний sequence",diagnosticSequenceValue(inner.outgoing)],
    ["Получение · транспортный sender_seq",diagnosticSequenceValue(transport.incoming_sender_seq)],
    ["Получение · внутренний sequence",diagnosticSequenceValue(inner.incoming)],
    ["Общий Inbox sequence на устройстве",diagnosticSequenceValue(diagnosticContactsSnapshot.inboxCursor)],
    ["Последняя исходящая ротация ключа",diagnosticRotationTime(contact.outgoing_key_created_at)],
    ["Отпечаток исходящего симметричного ключа",outgoingFingerprint],
    ["Отпечатки входящих симметричных ключей",incomingFingerprints],
    ["Разрешение браузера на push",!("Notification" in window)?"не поддерживается":Notification.permission==="granted"?"разрешено":Notification.permission==="denied"?"запрещено":"не запрошено"],
    ["Push-разрешение для собеседника отправлено",diagnosticRotationTime(contact.push_bootstrap_sent_at?Date.parse(contact.push_bootstrap_sent_at):null)],
    ["Push-разрешение от собеседника получено",typeof contact.permission_ciphertext==="string"&&contact.permission_ciphertext?"да":"нет"],
    ["Погашено созданных здесь приглашений для контакта",String(redeemedHere)],
    ["Всего отпечатков приглашений у контакта",String(linkedHashes.length)]
   ];
   for(const [label,value] of rows){
    const row=document.createElement("div");row.className="diagnostic-contact-stat";
    const name=document.createElement("span");name.textContent=label;
    const number=document.createElement("strong");number.textContent=value;row.append(name,number);card.append(row);
   }
   els.diagnosticContactDetails.replaceChildren(card);
  }catch(error){
   if(revision!==diagnosticContactRenderRevision)return;
   const failed=document.createElement("p");failed.className="debug-meta";failed.textContent="Не удалось прочитать последовательности контакта: "+String(error?.message||error);els.diagnosticContactDetails.replaceChildren(failed);
  }
 })();
}
async function refreshDiagnosticContacts(){
 const revision=++diagnosticContactsLoadRevision;
 els.diagnosticContactsStatus.textContent="Загружаем контакты и приглашения…";
 try{
  const [contacts,allInvitations,inboxCursor]=await Promise.all([getLocalPairwiseContacts(),listIssuedPairwiseInvitations(),getPairwiseInboxCursor()]);
  const createdInvitations=allInvitations.filter(item=>typeof item?.invitation_id==="string"&&item.creator_private_key&&item.creator_public_key);
  const hashes=await Promise.all(createdInvitations.map(item=>hashPairwiseInvitationId(item.invitation_id)));
  if(revision!==diagnosticContactsLoadRevision)return;
  const normalizedCreated=createdInvitations.map((item,index)=>({invitation_id:item.invitation_id,invitation_hash:hashes[index]}));
  diagnosticContactsSnapshot={contacts,createdInvitations:normalizedCreated,inboxCursor};
  const summary=summarizeDiagnosticInvitations(contacts,normalizedCreated);
  els.diagnosticContactsStatus.textContent="Контактов: "+contacts.length+". Создано на этом устройстве: "+summary.created+"; погашено: "+summary.redeemed+".";
  renderDiagnosticContactDetails();
 }catch(error){
  if(revision!==diagnosticContactsLoadRevision)return;
  els.diagnosticContactsStatus.textContent="Не удалось загрузить данные контактов: "+String(error?.message||error);
  els.diagnosticContactDetails.replaceChildren();
 }
}
async function refreshCameraDevices(){
 const button=els.refreshCameraDevices;
 button.disabled=true;
 els.cameraDevicesStatus.textContent="Проверяем…";
 els.microphoneDevicesStatus.textContent="Проверяем…";
 els.cameraDevicesList.replaceChildren();
 els.microphoneDevicesList.replaceChildren();
 try{
  if(!navigator.mediaDevices?.enumerateDevices)throw new Error("Браузер не поддерживает список устройств.");
  const devices=await navigator.mediaDevices.enumerateDevices();
  const renderDevices=(items,list,label)=>{
   if(!items.length){
    const empty=document.createElement("li");empty.textContent=`${label} не обнаружены.`;list.append(empty);
    return {count:0,hidden:false};
   }
   items.forEach((device,index)=>{
    const item=document.createElement("li");
    item.textContent=device.label?.trim()||`${label.slice(0,-1)} ${index+1} — название скрыто браузером`;
    list.append(item);
   });
   return {count:items.length,hidden:items.some(device=>!device.label?.trim())};
  };
  const cameras=renderDevices(devices.filter(device=>device.kind==="videoinput"),els.cameraDevicesList,"Камеры");
  const microphones=renderDevices(devices.filter(device=>device.kind==="audioinput"),els.microphoneDevicesList,"Микрофоны");
  els.cameraDevicesStatus.textContent=`Обнаружено камер: ${cameras.count}.`+(cameras.hidden?" Названия появятся после разрешения доступа к камере.":"");
  els.microphoneDevicesStatus.textContent=`Обнаружено микрофонов: ${microphones.count}.`+(microphones.hidden?" Названия появятся после разрешения доступа к микрофону.":"");
 }catch(error){
  const message="Не удалось получить список: "+(error.message||String(error));
  els.cameraDevicesStatus.textContent=message;
  els.microphoneDevicesStatus.textContent=message;
 }finally{
  button.disabled=false;
 }
}
async function uploadAccumulatedDiagnostics(){
 const status=els.diagnosticUploadStatus;
 if(status)status.textContent="Отправляем накопленные диагностические журналы в Supabase…";
 const capturedAt=new Date().toISOString();
 const redactDiagnosticEntries=entries=>entries.map(line=>String(line).replace(/\b[A-Za-z0-9_-]{43}\b/g,"[redacted-invitation-token]"));
 const appLogEntries=redactDiagnosticEntries(getDiagnosticLogEntries(els.debugLog));
 const serviceWorkerLogEntries=redactDiagnosticEntries(getDiagnosticLogEntries(els.swDebugLog));
 const appLog=appLogEntries.join("\n");
 const serviceWorkerLog=serviceWorkerLogEntries.join("\n");
 const appVersion=document.getElementById("app-version")?.textContent?.trim()||null;
 const metadata={
  post_quantum_capabilities:diagnosticPostQuantumSnapshot,
  browser:getBrowserDiagnosticName(),
  user_agent:String(navigator.userAgent||"").slice(0,500),
  platform:String(navigator.platform||"").slice(0,100),
  language:String(navigator.language||"").slice(0,40),
  timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||null,
  online:navigator.onLine,
  visibility_state:document.visibilityState,
  viewport:{width:window.innerWidth,height:window.innerHeight,device_pixel_ratio:window.devicePixelRatio||1},
  screen:{width:screen.width,height:screen.height},
  page_path:location.pathname
 };
 try{
  const result=await submitSupabaseDiagnosticSnapshot({
   captured_at:capturedAt,app_version:appVersion,metadata,app_log_entries:appLogEntries,service_worker_log_entries:serviceWorkerLogEntries
  });
  if(status)status.textContent="Диагностика отправлена в Supabase: "+result.chunk_count+" чанков; записи "+result.ids.join(", ")+ ".";
  debug("Диагностика отправлена в Supabase; chunks="+result.chunk_count+"; records="+result.ids.join(", ")+"; app_log="+appLog.length+" символов; service_worker_log="+serviceWorkerLog.length+" символов.");
 }catch(error){
  const message=String(error?.message||error);
  if(status)status.textContent="Не удалось отправить диагностику в Supabase: "+message;
  console.error("VoiceLink diagnostic upload failed:",error);
  debug("ОШИБКА отправки диагностики в Supabase: "+message);
 }
}
async function recordTypographyDiagnostics(){
 try{
  await Promise.all([
   document.fonts.load('400 14px "DM Sans"'),
   document.fonts.load('700 16px "DM Sans"'),
   document.fonts.load('700 20px "Manrope"')
  ]);
  await document.fonts.ready;
  const selectors=["body",".brand",".contact-edit-screen-title",".button","#import-contact","#contact-name",".contact-list-name"];
  const elements=selectors.map(selector=>{
   const el=document.querySelector(selector);
   if(!el)return {selector,missing:true};
   const style=getComputedStyle(el),rect=el.getBoundingClientRect();
   const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
   ctx.font=style.font;
   const text=(el.innerText||el.textContent||"").trim().slice(0,48);
   return {
    selector,text,fontFamily:style.fontFamily,font:style.font,fontSize:style.fontSize,
    fontWeight:style.fontWeight,lineHeight:style.lineHeight,letterSpacing:style.letterSpacing,
    width:+rect.width.toFixed(2),height:+rect.height.toFixed(2),
    textWidth:+ctx.measureText(text).width.toFixed(2)
   };
  });
  const faces=Array.from(document.fonts).map(face=>({family:face.family,weight:face.weight,status:face.status}));
  const vv=window.visualViewport;
  const rootStyle=getComputedStyle(document.documentElement);
  const bodyStyle=getComputedStyle(document.body);
  const screenMetrics={
   width:screen.width,height:screen.height,availWidth:screen.availWidth,availHeight:screen.availHeight,
   orientation:screen.orientation?.type||null,colorDepth:screen.colorDepth
  };
  const viewportMetrics={
   innerWidth,innerHeight,outerWidth,outerHeight,
   documentClientWidth:document.documentElement.clientWidth,
   documentClientHeight:document.documentElement.clientHeight,
   devicePixelRatio,
   screenWidth:screen.width,screenHeight:screen.height,
   visualViewport:vv?{
    width:+vv.width.toFixed(3),height:+vv.height.toFixed(3),scale:+vv.scale.toFixed(4),
    offsetLeft:+vv.offsetLeft.toFixed(2),offsetTop:+vv.offsetTop.toFixed(2),
    pageLeft:+vv.pageLeft.toFixed(2),pageTop:+vv.pageTop.toFixed(2)
   }:null,
   estimatedPhysicalViewport:{width:+(innerWidth*devicePixelRatio).toFixed(2),height:+(innerHeight*devicePixelRatio).toFixed(2)},
   estimatedPhysicalScreen:{width:+(screen.width*devicePixelRatio).toFixed(2),height:+(screen.height*devicePixelRatio).toFixed(2)}
  };
  const typographyEnvironment={
   rootFontSize:rootStyle.fontSize,bodyFontSize:bodyStyle.fontSize,
   rootZoom:rootStyle.zoom,bodyZoom:bodyStyle.zoom,
   textSizeAdjust:bodyStyle.textSizeAdjust,webkitTextSizeAdjust:bodyStyle.webkitTextSizeAdjust,
   visualViewportScale:vv?.scale??null,
   resolutionDppx:matchMedia("(resolution: "+devicePixelRatio+"dppx)").matches,
   preferredFontScale:matchMedia("(prefers-reduced-motion: reduce)").matches?"reduced-motion":"normal-motion"
  };
  debug("[typography] "+JSON.stringify({
   browser:getBrowserDiagnosticName(),userAgent:navigator.userAgent,
   viewport:viewportMetrics,screen:screenMetrics,typographyEnvironment,
   fonts:{status:document.fonts.status,dmSans400:document.fonts.check('400 14px "DM Sans"'),dmSans700:document.fonts.check('700 16px "DM Sans"'),manrope700:document.fonts.check('700 20px "Manrope"'),faces},
   elements
  }));
 }catch(error){debug("[typography] measurement failed: "+String(error?.message||error));}
}
function openDiagnosticScreen(){diagnosticReturnFocus=document.activeElement;els.diagnosticScreen.classList.remove("hidden");document.body.classList.add("contact-screen-open");resetDiagnosticLogAutoFollow();els.diagnosticScreenBack.focus();void refreshDiagnosticContacts();refreshCameraDevices();void Promise.all([recordTypographyDiagnostics(),refreshPostQuantumDiagnostics()]).finally(()=>uploadAccumulatedDiagnostics());}
function closeDiagnosticScreen(){els.diagnosticScreen.classList.add("hidden");syncContactScreenOpenClass();if(diagnosticReturnFocus?.isConnected&&!diagnosticReturnFocus.classList.contains("hidden"))diagnosticReturnFocus.focus();else els.brandAbout.focus();diagnosticReturnFocus=null;}
els.profileDockButton.addEventListener("click",openProfileScreen);
els.diagnosticDockButton.addEventListener("click",openDiagnosticScreen);
els.profileScreenBack.addEventListener("click",closeProfileScreen);
els.invitationScreenBack.addEventListener("click",closeInvitationScreen);
els.ownInvitationScreenBack.addEventListener("click",returnToAddByInvitationScreen);
els.ownInvitationRevoke.addEventListener("click",openOwnInvitationRevokeConfirmation);
els.ownInvitationRevokeCancel.addEventListener("click",cancelOwnInvitationRevokeConfirmation);
els.ownInvitationRevokeConfirm?.addEventListener("click",()=>{void confirmOwnInvitationRevocation()});
els.profileDisplayName.addEventListener("input",persistProfileDisplayName);
els.diagnosticScreenBack.addEventListener("click",closeDiagnosticScreen);
els.refreshCameraDevices.addEventListener("click",refreshCameraDevices);
els.copyDebugLog.addEventListener("click",()=>copyDiagnosticLog(els.debugLog,els.copyDebugLog));
els.copySwDebugLog.addEventListener("click",()=>copyDiagnosticLog(els.swDebugLog,els.copySwDebugLog));
 els.debugLogSearch.addEventListener("input",()=>renderDiagnosticLog(els.debugLog,els.debugLogSearch,els.debugLogSearchClear));
 els.swDebugLogSearch.addEventListener("input",()=>renderDiagnosticLog(els.swDebugLog,els.swDebugLogSearch,els.swDebugLogSearchClear));
  els.diagnosticContactSearch.addEventListener("input",renderDiagnosticContactDetails);
  els.diagnosticContactSearchClear.addEventListener("click",()=>{els.diagnosticContactSearch.value="";renderDiagnosticContactDetails();els.diagnosticContactSearch.focus()});
 els.debugLogSearchClear.addEventListener("click",()=>{els.debugLogSearch.value="";renderDiagnosticLog(els.debugLog,els.debugLogSearch,els.debugLogSearchClear);els.debugLogSearch.focus()});
 els.swDebugLogSearchClear.addEventListener("click",()=>{els.swDebugLogSearch.value="";renderDiagnosticLog(els.swDebugLog,els.swDebugLogSearch,els.swDebugLogSearchClear);els.swDebugLogSearch.focus()});

els.copyInviteInline.addEventListener("click",copyContactInvitation);
els.scanQr.addEventListener("click",startQrScan);
window.addEventListener("pagehide",()=>{if(qrStream)for(const track of qrStream.getTracks())track.stop()});
els.connect.addEventListener("click",connect);
els.answerIncoming.addEventListener("click",connect);
els.dismissIncoming.addEventListener("click",()=>dismissIncoming(false));
els.rejectIncoming.addEventListener("click",rejectIncoming);
document.addEventListener("pointerdown",unlockRingingAudio,{passive:true});
document.addEventListener("keydown",unlockRingingAudio);
function applyDebugMode(){
 const enabled=els.debugMode.checked;
 notifyServiceWorkerDiagnosticMode(enabled);
  els.diagnosticDockButton.classList.remove("hidden");
 }
try{
 const savedDebugMode=localStorage.getItem("vl.debugMode.v1");
 els.debugMode.checked=savedDebugMode===null||savedDebugMode==="1";
 if(savedDebugMode===null)localStorage.setItem("vl.debugMode.v1","1");
}catch{els.debugMode.checked=true}
applyDebugMode();
els.debugMode.addEventListener("change",()=>{
  try{localStorage.setItem("vl.debugMode.v1",els.debugMode.checked?"1":"0")}catch{}
  applyDebugMode();
  if(els.debugMode.checked){
   diagnosticReportStartedPerf=null;
   els.debugLogSearch.value="";els.swDebugLogSearch.value="";
   setDiagnosticLogText(els.debugLog,"",els.debugLogSearch,els.debugLogSearchClear);
   setDiagnosticLogText(els.swDebugLog,"Записей пока нет.",els.swDebugLogSearch,els.swDebugLogSearchClear);
   requestAnimationFrame(()=>{
    const requestLog=worker=>{try{worker?.postMessage({type:"VL_GET_SW_LOG"})}catch{}};
    requestLog(navigator.serviceWorker?.controller);
    navigator.serviceWorker?.getRegistration().then(reg=>requestLog(reg?.active)).catch(()=>{});
   });
   debug("Режим диагностики включён.");
  }else{
   setDiagnosticLogText(els.debugLog,"Диагностика выключена. Новые записи не сохраняются.",els.debugLogSearch,els.debugLogSearchClear);
   setDiagnosticLogText(els.swDebugLog,"Диагностика выключена. Новые записи не сохраняются.",els.swDebugLogSearch,els.swDebugLogSearchClear);
  }
});
els.pilot.addEventListener("change",()=>{
 try{localStorage.setItem("vl.simulateMicrophone.v1",els.pilot.checked?"1":"0")}catch(error){debug("Не удалось сохранить настройку симуляции микрофона: "+error.message)}
 debug("Симуляция микрофона "+(els.pilot.checked?"включена":"выключена")+". Настройка применяется при следующем подключении.");
});

function openAboutScreen(){
 els.headerMenu.open=false;
 els.aboutScreen.classList.remove("hidden");
 document.body.classList.add("contact-screen-open");
 els.aboutScreenBack.focus();
}
function closeAboutScreen(){
 els.aboutScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.brandAbout.focus();
}
function openSettingsScreen(){
 els.headerMenu.open=false;
 updatePushPermissionHint();
 els.settingsScreen.classList.remove("hidden");
 document.body.classList.add("contact-screen-open");
 els.settingsScreenBack.focus();
}
function closeSettingsScreen(){
 els.settingsScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.headerMenu.querySelector("summary").focus();
}
els.brandAbout.addEventListener("click",openAboutScreen);
els.openAboutScreen.addEventListener("click",openAboutScreen);
els.openSettingsScreen.addEventListener("click",openSettingsScreen);
els.aboutScreenBack.addEventListener("click",closeAboutScreen);
els.settingsScreenBack.addEventListener("click",closeSettingsScreen);
window.addEventListener("focus",()=>{if(!els.profileScreen.classList.contains("hidden")){updatePushPermissionHint();updateWebPushStatus();}});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&!els.profileScreen.classList.contains("hidden")){updatePushPermissionHint();updateWebPushStatus();}});
const contextMenus=[els.headerMenu,els.contactScreenMenu].filter(Boolean);
function closeContextMenus(except=null){
 for(const menu of contextMenus)if(menu!==except&&menu.open)menu.open=false;
}
document.addEventListener("pointerdown",event=>{
 for(const menu of contextMenus){
  if(menu.open&&!menu.contains(event.target))menu.open=false;
 }
});
document.addEventListener("keydown",event=>{
 if(event.key!=="Escape"||!els.callScreen.classList.contains("hidden"))return;
 const openMenu=contextMenus.find(menu=>menu.open);
 if(!openMenu)return;
 closeContextMenus();
 openMenu.querySelector("summary")?.focus();
});
function updateResponseDisplayNameSection(){
 const profileName=getProfileDisplayName();
 els.responseDisplayNameSection.classList.toggle("hidden",!!profileName);
 updateSaveResponseDisplayNameOption();
 if(profileName){
  els.responseDisplayName.value="";
  els.saveResponseDisplayName.checked=false;
  updateSaveResponseDisplayNameOption();
 }
}
function openMoreContactsScreen(){
 clearError();
 updateMoreContactsResponseDisplayNameSection();
 els.addByInvitationScreen.classList.add("hidden");
 els.addContactScreen.classList.add("hidden");
 els.moreContactsScreen.classList.remove("hidden");
 document.body.classList.add("contact-screen-open");
}
function openAddByInvitationScreen({preserveInput=false,fromInvitation=false,pasteFromClipboard=false}={}){
 clearInlineStatus(els.qrStatus);clearError();
 els.contactInvitationEntry.classList.remove("hidden");
 els.contactInvitationDetails.classList.add("hidden");els.firstContactWelcome.classList.add("hidden");
 els.addContactScreen.classList.add("hidden");
 els.moreContactsScreen.classList.add("hidden");
 if(!preserveInput){
  els.contactPackage.value="";els.contactName.value="";els.responseDisplayName.value="";els.saveResponseDisplayName.checked=false;
  els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
 }
 updateResponseDisplayNameSection();
 els.addByInvitationScreen.classList.remove("hidden");document.body.classList.add("contact-screen-open");els.contactTools.open=true;
 if(fromInvitation){validateContactInvitation(els.contactPackage.value,"Ссылка-приглашение")}
 else if(pasteFromClipboard)pasteContactInvitation();else els.contactPackage.focus();
}
function showAddContactNameScreen(){
 els.addByInvitationScreen.classList.add("hidden");
 els.addContactScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
}
function returnToAddByInvitationScreen(){
 els.ownInvitationScreen.classList.add("hidden");
 els.ownInvitationRevokeConfirmation.classList.add("hidden");
 els.addContactScreen.classList.add("hidden");
 els.contactInvitationEntry.classList.remove("hidden");
 els.contactInvitationDetails.classList.add("hidden");
 els.addByInvitationScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
 els.contactPackage.focus();
}
function closeAddContactScreen(){
 if(qrScanActive)stopQrScan();
 els.contactPackage.value="";
 els.contactName.value="";
 els.responseDisplayName.value="";
 els.saveResponseDisplayName.checked=false;
 els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
 clearInlineStatus(els.qrStatus);
 els.addContactScreen.classList.add("hidden");
 els.ownInvitationScreen.classList.add("hidden");
 els.addByInvitationScreen.classList.add("hidden");
 els.moreContactsScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.addContactFab.focus();
}

function conversationEventLabel(event){
 if(event.type==="text")return "";
 if(event.type==="hello"||event.type==="request")return event.direction==="outgoing"?"Исходящий звонок":"Входящий звонок";
 if(event.type==="answer")return event.direction==="outgoing"?"Вы ответили на звонок":"Собеседник ответил на звонок";
 if(event.type==="reject")return event.direction==="outgoing"?"Вы отклонили вызов":"Собеседник отклонил вызов";
 return "Событие";
}function pairwiseUiPeerId(contactSurrogate){return "pairwise:"+contactSurrogate;}
function isPairwiseUiPeer(peerId){return typeof peerId==="string"&&/^pairwise:[0-9a-f]{16}$/.test(peerId);}
async function resolvePairwiseUiContact(peerKey){
 if(!isPairwiseUiPeer(peerKey))return null;
 const contact=await getPairwiseContact(peerKey.slice("pairwise:".length));
 if(!contact||typeof contact.current_outgoing_secret!=="string"||typeof contact.local_is_canonical_a!=="boolean")return null;
 return contact;
}
const pairwiseCallPushQueues=new Map();
function queuePairwiseCallPush(contact,event,callId,expiresAt){
 const key=contact.contact_surrogate;
 const previous=pairwiseCallPushQueues.get(key)||Promise.resolve();
 const next=previous.catch(()=>{}).then(()=>sendPairwisePush(contact,event,callId,expiresAt));
 pairwiseCallPushQueues.set(key,next);
 void next.catch(error=>debug("[pairwise push] Не удалось отправить "+event+": "+(error.message||String(error))))
  .finally(()=>{if(pairwiseCallPushQueues.get(key)===next)pairwiseCallPushQueues.delete(key)});
 return next;
}
async function sendPairwisePush(contact,event,callId,expiresAt){
 if(!contact?.contact_surrogate||!state.supabaseUserId)return false;
 const latest=await getPairwiseContact(contact.contact_surrogate);
 const permission=latest?.permission_ciphertext||contact.permission_ciphertext;
 if(typeof permission!=="string"||!permission){
  debug("[pairwise push] Нет направленного разрешения для "+contact.contact_surrogate.slice(0,12)+"…; push не отправлен.");
  return false;
 }
 const result=await sendPairwisePushEvent({
  userId:state.supabaseUserId,permissionCiphertext:permission,event,callId,expiresAt,
  senderName:getProfileDisplayName()
 });
 debug("[pairwise push] Render принял "+event+" для "+contact.contact_surrogate.slice(0,12)+"…; call_id="+result.call_id+".");
 return true;
}
async function publishPairwiseMessageInWorker(contact,text){
 return publishPairwiseTypedMessageInWorker(contact,"text",{text});
}

async function setPairwiseContactDeletionPhase(type,contactSurrogate){
 if(!sharedInboxTransportActive||!sharedInboxPort)return false;
 const requestId="pairwise-delete-phase-"+(++sharedInboxDecryptRequestCounter);
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не подтвердил фазу удаления контакта."));},30000);
  sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
  try{sharedInboxPort.postMessage({type,requestId,contactSurrogate,localUserId:state.supabaseUserId});}
  catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
 });
}
async function deletePairwiseContactInWorker(contactSurrogate,ownInvitationUrlToClear=null){
 if(!sharedInboxTransportActive||!sharedInboxPort){
  const deleted=await deletePairwiseContact(contactSurrogate,ownInvitationUrlToClear);
  void startSupabaseInbox().catch(error=>debug("[pairwise deletion] Не удалось запустить синхронизацию Outbox: "+(error.message||String(error))));
  return deleted;
 }
 const requestId="pairwise-delete-"+(++sharedInboxDecryptRequestCounter);
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не подтвердил удаление контакта."));},30000);
  sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
  try{sharedInboxPort.postMessage({type:"DELETE_PAIRWISE_CONTACT",requestId,contactSurrogate,ownInvitationUrlToClear,localUserId:state.supabaseUserId});}
  catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
 });
}
async function publishPairwiseTypedMessageInWorker(contact,messageType,body,dedupeKey=null){
 if(!sharedInboxTransportActive||!sharedInboxPort)await startSupabaseInbox();
 if(!sharedInboxTransportActive||!sharedInboxPort)throw new Error("Inbox Worker pairwise transport is not ready; message was not sent.");
 const requestId="pairwise-publish-"+(++sharedInboxDecryptRequestCounter);
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не ответил на отправку pairwise-сообщения."));},30000);
  sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
  try{
   sharedInboxPort.postMessage({type:"PUBLISH_PAIRWISE_OUTBOUND_MESSAGE",requestId,contactSurrogate:contact.contact_surrogate,localUserId:state.supabaseUserId,messageType,body,dedupeKey});
  }catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
 });
}
async function finalizePairwiseCallState(contactSurrogate,callId,status,reason=""){
 if(!contactSurrogate||!callId||!["ended","expired"].includes(status))return null;
 if(sharedInboxTransportActive&&sharedInboxPort){
  const requestId="pairwise-call-finalize-"+(++sharedInboxDecryptRequestCounter);
  return new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не подтвердил завершение состояния звонка."));},8000);
   sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
   try{sharedInboxPort.postMessage({type:"FINALIZE_PAIRWISE_CALL_STATE",requestId,contactSurrogate,callId,status,reason,localUserId:state.supabaseUserId});}
   catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
  });
 }
 const current=await getPairwiseCallState(contactSurrogate);
 if(!current||current.call_id!==callId||["ended","expired"].includes(current.status))return {contactSurrogate,callId,state:current,changed:false};
 const now=Date.now();
 const next=Object.freeze({...current,status,updated_at:now,
  ...(status==="expired"?{expired_at:now}:{ended_at:now,end_reason:String(reason||"local_end").slice(0,120)})});
 await setPairwiseCallState(contactSurrogate,next);
 return {contactSurrogate,callId,state:next,changed:true};
}
async function requestPairwiseCallStateFromWorker(contactSurrogate){
 if(!sharedInboxTransportActive||!sharedInboxPort)return null;
 const requestId="pairwise-call-state-"+(++sharedInboxDecryptRequestCounter);
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не ответил на запрос состояния звонка."));},8000);
  sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
  try{sharedInboxPort.postMessage({type:"GET_PAIRWISE_CALL_STATE",requestId,contactSurrogate,localUserId:state.supabaseUserId});}
  catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
 });
}
async function findPairwiseUiPeerForSurrogate(contactSurrogate){
 const contact=await getPairwiseContact(contactSurrogate);
 return contact?.current_outgoing_secret&&typeof contact.local_is_canonical_a==="boolean"?pairwiseUiPeerId(contactSurrogate):"";
}
async function releasePairwiseCallOwnership(){
 const call=state.pairwiseCall;
 if(!call)return;
 try{call.transport?.close()}catch{}
 try{call.lock?.release()}catch{}
 state.pairwiseCall=null;
}
async function handlePairwiseCallEvent(message){
 if(message?.protocolVersion!==2||!message.contactSurrogate||!message.callId)return;
 debug("[pairwise call event] action="+message.action+"; event_call_id="+message.callId+"; active_call_id="+String(state.pairwiseCall?.callId||"none")+"; active_role="+String(state.pairwiseCall?.role||"none")+"; status="+String(state.pairwiseCall?.callState?.status||"none")+".");
 if(message.action==="ring"&&!isRestorableIncomingCallState(message.state,Date.now()))return;
 if(["ring","answer","reject","cancel","hangup"].includes(message.action)){
  await touchPairwiseContactActivity(message.contactSurrogate);
  await refreshContactOptions(els.peer.value);
 }
 const peerId=await findPairwiseUiPeerForSurrogate(message.contactSurrogate);
 if(!peerId)return;
 const contact=await resolvePairwiseUiContact(peerId);
 if(!contact||contact.contact_surrogate!==message.contactSurrogate)return;
 const current=state.pairwiseCall;
 if(message.action==="ring"){
  if(document.visibilityState!=="visible"||state.connecting||state.callStarted||state.incomingCall||state.outgoingCall||state.peerPresent)return;
  const lock=await acquirePairwiseCallTabLock(contact.contact_surrogate);
  if(!lock)return;
  if(state.pairwiseCall||state.incomingCall||state.peerPresent){lock.release();return}
  state.pairwiseCall={contact,peerId,callId:message.callId,role:"incoming",callState:message.state,lock,transport:null,appliedIce:new Set()};
  state.pairwiseCall.transport=createPairwiseCallSignalingTransport({
   callId:message.callId,video:!!message.state?.video,
   publish:(type,body)=>publishPairwiseTypedMessageInWorker(contact,type,body)
  });
  setCallPeer(peerId,contact.display_name||"Контакт");
  state.incomingCall=true;
  els.answerIncoming.classList.remove("hidden");els.dismissIncoming.classList.remove("hidden");els.rejectIncoming.classList.remove("hidden");
  openCallScreen();updateCallButtons();els.callScreenStatus.textContent="Входящий вызов";
  setStatus("Входящий вызов","Вам звонит "+state.callPeerLabel+". Нажмите «Ответить» или «Отклонить».","wait");
  startRinging("incoming");
  const remaining=Math.max(0,Number(message.state?.expires_at||Date.now())-Date.now());
  state.callAttemptSid=message.callId;
  state.callAttemptTimer=setTimeout(()=>{if(state.pairwiseCall?.callId===message.callId&&state.incomingCall)dismissIncoming(true)},remaining);
  debug("[pairwise call] Входящий вызов; surrogate="+message.contactSurrogate.slice(0,12)+"…");
  return;
 }
 if(!current||current.callId!==message.callId||current.contact.contact_surrogate!==message.contactSurrogate)return;
 current.callState=message.state||current.callState;
 if(message.action==="answer"){
  stopOutgoingCall();clearIncomingAttemptTimer();state.peerPresent=true;
  els.callScreenStatus.textContent="Соединяемся…";updateCallButtons();
  await ensureWebRtc();
  if(state.pairwiseCall!==current||!state.webrtc)return;
  const fresh=(message.state.ice_candidates||[]).filter(item=>!current.appliedIce.has(item.candidate));
  await state.webrtc.handleSignal({description:message.state.remote_description,candidates:fresh});
  for(const item of fresh)current.appliedIce.add(item.candidate);
 }else if(message.action==="ice"){
  const fresh=(message.state?.ice_candidates||[]).filter(item=>!current.appliedIce.has(item.candidate));
  if(!fresh.length||!state.webrtc)return;
  for(const item of fresh)current.appliedIce.add(item.candidate);
  await state.webrtc.handleSignal({candidates:fresh});
 }else if(["reject","cancel","hangup"].includes(message.action)){
  const busy=message.action==="reject"&&message.state?.end_reason==="busy";
  if(busy){
   if(state.callTimer){clearTimeout(state.callTimer);state.callTimer=null}
   state.outgoingCallExpiresAt=null;
   if(els.callScreenStatus)els.callScreenStatus.textContent="Занято";
   debug("[pairwise call] busy rejection: показываем статус в существующем экране звонка и проигрываем сигнал.");
   startRinging("busy");
  }else{
   await hangup({notifyPeer:false,remote:true,reason:"pairwise-remote-"+message.action});
  }
 }
}
let incomingCallReconciliation=null;
async function reconcileIncomingPairwiseCall(reason){
 if(document.visibilityState!=="visible"||!sharedInboxTransportActive||!sharedInboxPort||
    state.connecting||state.callStarted||state.incomingCall||state.outgoingCall||state.peerPresent||state.pairwiseCall)return;
 if(incomingCallReconciliation)return incomingCallReconciliation;
 incomingCallReconciliation=(async()=>{
  const contacts=await getLocalPairwiseContacts();
  for(const contact of contacts){
   if(document.visibilityState!=="visible"||state.connecting||state.callStarted||state.incomingCall||state.outgoingCall||state.peerPresent||state.pairwiseCall)return;
   let callStateResult;
   try{callStateResult=await requestPairwiseCallStateFromWorker(contact.contact_surrogate);}
   catch(error){debug("[pairwise call] Не удалось прочитать состояние контакта "+contact.contact_surrogate.slice(0,12)+"…: "+(error.message||String(error)));continue;}
   const callState=callStateResult?.state||null;
   debug("[pairwise call] Состояние из SharedWorker; contact="+contact.contact_surrogate.slice(0,12)+"…; status="+String(callState?.status||"none")+"; direction="+String(callState?.direction||"none")+"; call_id="+String(callState?.call_id||"none")+".");
   if(!isRestorableIncomingCallState(callState,Date.now()))continue;
   debug("[pairwise call] Восстанавливаем актуальный входящий вызов после "+reason+"; call_id="+callState.call_id+".");
   await handlePairwiseCallEvent({
    protocolVersion:2,contactSurrogate:contact.contact_surrogate,
    action:"ring",callId:callState.call_id,state:callState,restored:true
   });
   if(state.pairwiseCall?.callId===callState.call_id)return;
  }
 })();
 try{return await incomingCallReconciliation;}
 finally{incomingCallReconciliation=null;}
}
async function startPairwiseCall(contact,peerId,answering=false){
 if(!contact||!peerId)throw new Error("Не удалось определить pairwise-контакт.");
 let call=state.pairwiseCall;
 if(answering){
  if(!call||call.role!=="incoming")throw new Error("Входящий pairwise-вызов уже недоступен.");
 }else{
  if(call)throw new Error("Вкладка уже обслуживает другой pairwise-вызов.");
  const lock=await acquirePairwiseCallTabLock(contact.contact_surrogate);
  if(!lock)throw new Error("Звонок с этим контактом уже обслуживается другой вкладкой или эта вкладка неактивна.");
  call={contact,peerId,callId:crypto.randomUUID(),role:"outgoing",callState:null,lock,transport:null,appliedIce:new Set()};
  state.pairwiseCall=call;
 }
 call.transport=createPairwiseCallSignalingTransport({
  callId:call.callId,video:false,
  publish:async(type,body)=>{
   if(type==="call_offer"){
    call.callState=createPairwiseOutgoingCallState({callId:call.callId,description:body.description,video:body.video,now:Date.now()});
    await setPairwiseCallState(contact.contact_surrogate,call.callState);
   }else if(type==="call_answer"&&call.callState?.call_id===call.callId){
    call.callState=Object.freeze({...call.callState,status:"connecting",expires_at:body.expires_at,
     local_description:body.description,updated_at:Date.now()});
    await setPairwiseCallState(contact.contact_surrogate,call.callState);
   }
   return publishPairwiseTypedMessageInWorker(contact,type,body);
  }
 });
 setCallPeer(peerId,contact.display_name||"Контакт");
 openCallScreen();state.answeringCall=answering;
 if(answering){clearIncomingAttemptTimer();clearIncomingUi();stopRinging();els.callScreenStatus.textContent="Соединяемся…";state.callStarted=true;}
 else{state.callStarted=true;state.peerPresent=false;state.outgoingCall=true;state.outgoingCallExpiresAt=Date.now()+45_000;els.callScreenStatus.textContent="Вызываем…";startRinging("outgoing");setStatus("Вызываем "+state.callPeerLabel,"Ожидаем ответа. Вызов завершится автоматически через 45 секунд.","wait");updateCallButtons();scheduleOutgoingCallExpiry();}
 if(state.webrtc){await state.webrtc.close({stopTracks:true});state.webrtc=null;}
 await ensureWebRtc();
 if(state.pairwiseCall!==call||!state.webrtc)throw new Error("Pairwise call was interrupted.");
 const webrtc=state.webrtc;webrtc.setMicEnabled(!!answering);
 if(answering)await webrtc.ensureMedia();
 webrtc.setCallAccepted(!!answering);
 if(answering){
  const callState=call.callState;
  if(!callState?.remote_description)throw new Error("Входящий вызов не содержит SDP offer.");
  await webrtc.handleSignal({description:callState.remote_description,candidates:callState.ice_candidates||[]});
  for(const item of callState.ice_candidates||[])call.appliedIce.add(item.candidate);
  state.peerPresent=true;state.incomingCall=false;state.answeringCall=false;els.callScreenStatus.textContent="Соединяемся…";updateCallButtons();
 }else await webrtc.createOffer();
}

async function renderConversation(contactUserId){
 if(!els.chatEvents||!isPairwiseUiPeer(contactUserId))return;
 const pairwiseContact=await resolvePairwiseUiContact(contactUserId);
 let events=pairwiseContact?await listPairwiseConversationEvents(pairwiseContact.contact_surrogate):[];
 if(pairwiseContact){
  const callHistory=(await listPairwiseCallHistory())
   .filter(item=>item.contact_surrogate===pairwiseContact.contact_surrogate)
   .map(item=>({id:item.id,type:"call-history",direction:"system",outcome:item.outcome,created_at:item.created_at}));
  events=[...events,...callHistory].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at));
 }
 if(els.peer.value!==contactUserId)return;
 els.chatEvents.replaceChildren();
 if(!events.length){
  const empty=document.createElement("p");
  empty.className="chat-empty";
  empty.textContent="Пока нет сообщений";
  els.chatEvents.append(empty);
  return;
 }
 for(const event of events){
  const item=document.createElement("div");
  item.className=event.type==="text"?"chat-event chat-event-message chat-event-"+event.direction:"chat-event chat-event-system";
  if(event.type==="text"){
   const bubble=document.createElement("div");
   bubble.className="chat-message-bubble";
   const body=document.createElement("div");
   body.className="chat-message-text";
   body.textContent=event.text;
   const meta=document.createElement("div");
   meta.className="chat-message-meta";
   const time=document.createElement("time");
   time.className="chat-message-time";
   time.dateTime=event.created_at;
   time.textContent=new Date(event.created_at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
   meta.append(time);
   if(event.direction==="outgoing"&&event.delivery_status!=="sending"){
    const status=document.createElement("span");
    status.className="chat-message-status";
    status.setAttribute("aria-label",event.delivery_status==="delivered"?"Доставлено":"Отправлено");
    status.textContent="✓";
    if(event.delivery_status==="delivered")status.classList.add("is-delivered");
    meta.append(status);
   }
   bubble.append(body,meta);
   item.append(bubble);
  }else{
   const label=document.createElement("span");
   label.textContent=event.type==="call-history"?String(event.outcome||"Звонок"):conversationEventLabel(event);
   const time=document.createElement("time");
   time.dateTime=event.created_at;
   time.textContent=new Date(event.created_at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});
   item.append(label,time);
  }
  els.chatEvents.append(item);
 }
 els.chatEvents.scrollTop=els.chatEvents.scrollHeight;
}
function syncChatVisualViewport(){
 const root=document.documentElement;
 const inputFocused=document.activeElement===els.chatMessage&&!els.contactScreen.classList.contains("hidden");
 if(!inputFocused){
  root.style.removeProperty("--vl-chat-viewport-height");
  root.style.removeProperty("--vl-chat-viewport-top");
  return;
 }
 const viewport=window.visualViewport;
 const height=viewport?.height||window.innerHeight;
 // Chrome on Android may pan the layout viewport to keep the focused textarea visible.
 // pageTop includes that automatic page scroll as well as visual-viewport offset.
 // Firefox for Android reports document pageTop while the keyboard is open;
 // using it as the fixed overlay's top makes the whole chat follow page panning.
 // offsetTop is relative to the layout viewport and keeps the chat aligned
 // with the visible viewport without moving its header with document scroll.
 const isFirefox= navigator.userAgent.includes("Firefox/");
 const top=viewport?(isFirefox?(viewport.offsetTop||0):(Number.isFinite(viewport.pageTop)?viewport.pageTop:(window.scrollY+(viewport.offsetTop||0)))):window.scrollY;
 root.style.setProperty("--vl-chat-viewport-height",Math.max(1,height)+"px");
 root.style.setProperty("--vl-chat-viewport-top",Math.max(0,top)+"px");
}
function updateChatComposerState(){
 const contact=allContacts.find(item=>item.user_id===els.peer.value);
 const allowed=!!contact;
 els.chatMessage.disabled=!allowed;
 els.sendChatMessage.disabled=!allowed||!els.chatMessage.value.trim();
 els.chatMessage.placeholder=allowed?"Сообщение…":"Добавьте контакт, чтобы переписываться";
}
async function sendChatMessage(){
 const text=els.chatMessage.value.trim();
 const peer=els.peer.value;
 if(!text||!peer)return;
 updateChatComposerState();
 if(els.sendChatMessage.disabled)return;
 els.sendChatMessage.disabled=true;
 try{
  const pairwiseContact=await resolvePairwiseUiContact(peer);
  if(pairwiseContact){
   await publishPairwiseMessageInWorker(pairwiseContact,text);
   await touchPairwiseContactActivity(pairwiseContact.contact_surrogate);
   await refreshContactOptions(peer);
   debug("[pairwise] Исходящее сообщение передано SharedWorker; contact_surrogate="+pairwiseContact.contact_surrogate.slice(0,12)+"…");
   await renderConversation(peer);
  }else{throw new Error("Контакт не переведён на pairwise v2. Старый протокол отправки отключён; требуется новое приглашение.");}
  if(els.chatMessage.value.trim()===text)els.chatMessage.value="";
  updateChatComposerState();
 }catch(error){
  showError("Не удалось отправить сообщение: "+(error.message||String(error)));
  updateChatComposerState();
 }
}
function openCallScreen(){
 if(!els.callScreen.classList.contains("hidden"))return true;
 clearError();
 state.callReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
 els.callScreen.classList.remove("hidden");
 document.body.classList.add("call-screen-open");
 updateCallButtons();
 els.callScreen.focus({preventScroll:true});
 return true;
}
function closeCallScreen(){
 if(els.callScreen.classList.contains("hidden"))return;
 els.callScreen.classList.add("hidden");
 document.body.classList.remove("call-screen-open");
 const returnFocus=state.callReturnFocus;
 state.callReturnFocus=null;
 state.callPeer="";
 state.callPeerLabel="";
 clearError();
 updateCallButtons();
 if(returnFocus?.isConnected&&!returnFocus.closest(".hidden")){
  try{returnFocus.focus({preventScroll:true})}catch{}
 }
}
function handleContactScreenBack(){
 if(!els.callScreen.classList.contains("hidden"))return;
 closeContactScreen();
}
function openContactScreen(item,preserveSelection=false,{returnTo="main"}={}){
 contactScreenReturnTarget=returnTo;
 clearError();
 applyDebugMode();
 const peer=item.dataset.peer;
 if(!preserveSelection){
  els.peer.value=peer;
  els.peer.dispatchEvent(new Event("change",{bubbles:true}));
 }
 const avatar=item.querySelector(".contact-avatar");
 const name=item.querySelector(".contact-list-name");
 els.contactScreenAvatar.textContent=avatar?.textContent||"?";
 els.contactScreenAvatar.style.backgroundColor=avatar?.style.backgroundColor||"var(--accent)";
 els.contactScreenName.textContent=name?.textContent||"Контакт";
 updateCallButtons();
 renderConversation(peer).catch(error=>debug("Не удалось загрузить историю контакта: "+(error.message||String(error))));
 els.contactScreen.classList.remove("hidden");
 document.body.classList.add("contact-screen-open");
 els.contactScreenBack.focus();
}
async function openChatFromNotification(senderId){
 if(typeof senderId==="string"&&/^[0-9a-f]{16}$/.test(senderId))senderId=pairwiseUiPeerId(senderId);
 if(!isPairwiseUiPeer(senderId))return false;
 let item=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]")).find(node=>node.dataset.peer===senderId);
 if(!item){
  await refreshContactOptions();
  item=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]")).find(node=>node.dataset.peer===senderId);
 }
 if(!item){
  debug("Push-уведомление относится к контакту, которого нет в локальном списке.");
  return false;
 }
 openContactScreen(item);
 return true;
}
function closeContactEditScreen(){
 clearError();
 els.contactEditScreen.classList.add("hidden");
 els.contactScreenMenu.open=false;
 els.contactScreenBack.focus();
}
function setEditContactNameStatus(message="",isError=false,target="field"){
 const el=target==="button"?els.saveContactNameStatus:els.editContactNameStatus;if(!el)return;
 el.textContent=message;el.classList.toggle("hidden",!message);el.classList.toggle("hint-error",!!message&&isError);
}
async function refreshEditContactNameConflict(){
 const revision=++editContactNameCheckRevision,peer=els.peer.value,name=els.editContactName.value.trim();
 const surrogate=isPairwiseUiPeer(peer)?peer.slice("pairwise:".length):null;
 editContactNameCheckPending=true;editContactNameConflict=false;setEditContactNameStatus("");updateCallButtons();
 try{
  const contacts=await getLocalPairwiseContacts();if(revision!==editContactNameCheckRevision||peer!==els.peer.value)return;
  editContactNameConflict=hasPairwiseContactNameConflict(contacts,name,surrogate);
  if(editContactNameConflict)setEditContactNameStatus("Такой контакт уже существует.",true);
 }catch(error){
  if(revision!==editContactNameCheckRevision)return;editContactNameConflict=true;
  setEditContactNameStatus("Не удалось проверить имя контакта. Повторите проверку.",true);
  debug("[contact edit] name conflict lookup failed: "+(error.message||String(error)));
 }finally{if(revision===editContactNameCheckRevision){editContactNameCheckPending=false;updateCallButtons()}}
}
function openContactEditScreen(){
 if(els.openContactEdit.classList.contains("hidden"))return;
 const selectedContact=allContacts.find(contact=>contact.user_id===els.peer.value);if(!selectedContact)return;
 clearError();originalEditContactName=String(selectedContact.name||"").trim();els.editContactName.value=originalEditContactName;
 editContactNameConflict=false;editContactNameCheckPending=false;editContactNameCheckRevision++;
 setEditContactNameStatus("");setEditContactNameStatus("","", "button");
 els.contactEditTools.classList.remove("hidden");els.contactScreenMenu.open=false;updateCallButtons();
 els.contactEditScreen.classList.remove("hidden");void refreshEditContactNameConflict();
 els.editContactName.focus();els.editContactName.select();
}
function closeContactDeleteScreen(){
 els.contactDeleteScreen.classList.add("hidden");
 els.contactScreenMenu.open=false;
 els.contactScreenBack.focus();
}
function openContactDeleteScreen(){
 if(els.openContactDelete.classList.contains("hidden"))return;
 clearError();
 els.contactScreenMenu.open=false;
 els.contactDeleteName.textContent=els.contactScreenName.textContent||"Контакт";
 els.contactDeleteScreen.classList.remove("hidden");
 els.contactDeleteScreenBack.focus();
}
function closeContactScreen(){
 const returnTo=contactScreenReturnTarget;
 contactScreenReturnTarget="main";
 clearError();
 els.contactEditScreen.classList.add("hidden");
 els.contactDeleteScreen.classList.add("hidden");
 els.contactScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.contactScreenMenu.open=false;
 if(returnTo==="add-contact")openMoreContactsScreen(false);
}
els.contactList.addEventListener("click",event=>{
 const item=event.target.closest(".contact-list-item[data-peer]");
 if(!item||!els.contactList.contains(item))return;
 openContactScreen(item);
});
els.addContactFab.addEventListener("click",()=>{void requestPushPermissionForAction("open_more_contacts");openMoreContactsScreen()});
els.moreContactsScreenBack.addEventListener("click",closeAddContactScreen);
els.moreContactsAddByInvitation.addEventListener("click",()=>openAddByInvitationScreen());
els.addByInvitationScreenBack.addEventListener("click",openMoreContactsScreen);
els.addContactScreenBack.addEventListener("click",returnToAddByInvitationScreen);
els.contactScreenBack.addEventListener("click",handleContactScreenBack);
els.contactScreenCall.addEventListener("click",connect);
els.chatComposer.addEventListener("submit",event=>{event.preventDefault();sendChatMessage()});
els.chatMessage.addEventListener("focus",syncChatVisualViewport);
els.chatMessage.addEventListener("blur",()=>requestAnimationFrame(syncChatVisualViewport));
window.visualViewport?.addEventListener("resize",syncChatVisualViewport);
window.visualViewport?.addEventListener("scroll",syncChatVisualViewport);
window.addEventListener("scroll",syncChatVisualViewport,{passive:true});
window.addEventListener("resize",syncChatVisualViewport);
els.chatMessage.addEventListener("input",updateChatComposerState);
els.chatMessage.addEventListener("keydown",event=>{
 if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();sendChatMessage()}
});
els.openContactEdit.addEventListener("click",openContactEditScreen);
for(const trigger of [els.contactScreenAvatar,els.contactScreenName]){
 trigger.addEventListener("click",openContactEditScreen);
 trigger.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();openContactEditScreen()}});
}
els.openContactDelete.addEventListener("click",openContactDeleteScreen);
els.contactEditScreenBack.addEventListener("click",closeContactEditScreen);
els.contactDeleteScreenBack.addEventListener("click",closeContactDeleteScreen);
els.cancelDeleteContact.addEventListener("click",closeContactDeleteScreen);
document.addEventListener("keydown",event=>{
 if(event.key!=="Escape"||!els.callScreen.classList.contains("hidden"))return;
 if(!els.contactDeleteScreen.classList.contains("hidden"))closeContactDeleteScreen();
 else if(!els.contactEditScreen.classList.contains("hidden"))closeContactEditScreen();
 else if(!els.profileScreen.classList.contains("hidden"))closeProfileScreen();
 else if(!els.aboutScreen.classList.contains("hidden"))closeAboutScreen();
 else if(!els.settingsScreen.classList.contains("hidden"))closeSettingsScreen();
 else if(!els.diagnosticScreen.classList.contains("hidden"))closeDiagnosticScreen();
 else if(!els.ownInvitationScreen.classList.contains("hidden"))returnToAddByInvitationScreen();
 else if(!els.addContactScreen.classList.contains("hidden"))returnToAddByInvitationScreen();
 else if(!els.addByInvitationScreen.classList.contains("hidden"))openMoreContactsScreen();
 else if(!els.moreContactsScreen.classList.contains("hidden"))closeAddContactScreen();
 else if(!els.contactScreen.classList.contains("hidden"))closeContactScreen();
});
els.peer.addEventListener("change",()=>{
 els.editContactName.value=els.peer.selectedOptions[0]?.textContent||"";
 originalEditContactName=els.editContactName.value.trim();
 
 updateCallButtons();
 updateChatComposerState();
 const peer=els.peer.value;
 if(!els.contactScreen.classList.contains("hidden"))renderConversation(peer).catch(error=>debug("Не удалось обновить историю контакта: "+(error.message||String(error))));
 for(const item of els.contactList.querySelectorAll(".contact-list-item"))item.setAttribute("aria-pressed",String(item.dataset.peer===peer));
 if(state.incomingCall&&state.pairwiseCall?.peerId!==peer)dismissIncoming(false);

});

let microphoneRecoveryInProgress=false;
let microphoneRecoveryLastAttempt=0;
async function retryCallMicrophoneAfterReturn(reason){
 const webrtc=state.webrtc;
 if(microphoneRecoveryInProgress||Date.now()-microphoneRecoveryLastAttempt<3000||
    state.hangingUp||!state.peerPresent||!state.pairwiseCall||!webrtc)return;
 microphoneRecoveryInProgress=true;
 microphoneRecoveryLastAttempt=Date.now();
 try{
  const recovered=await webrtc.retryMicrophone();
  if(recovered&&state.webrtc===webrtc&&!state.hangingUp){
   clearError();
   updateCallButtons();
   debug("Микрофон повторно получен после возвращения приложения: "+reason+".");
  }
 }catch(error){
  if(state.webrtc===webrtc&&!state.hangingUp){
   debug("Не удалось повторно получить микрофон после возвращения приложения: "+(error.name||"Error")+": "+(error.message||String(error)));
  }
 }finally{microphoneRecoveryInProgress=false}
}
document.addEventListener("visibilitychange",()=>{
 debug("Изменение visibilityState: "+JSON.stringify({visibilityState:document.visibilityState,hidden:document.hidden,hasFocus:document.hasFocus()}));
 if(!document.hidden){
  syncContactScreenOpenClass();
  reconcileOutgoingCallExpiry();
  void reconcileIncomingPairwiseCall("visibilitychange").catch(error=>debug("[pairwise call] Не удалось восстановить входящий вызов: "+(error.message||String(error))));
  retryCallMicrophoneAfterReturn("visibilitychange");
 }
});
window.addEventListener("pageshow",event=>{
 debug("Событие pageshow: "+JSON.stringify({persisted:event.persisted,visibilityState:document.visibilityState,hasFocus:document.hasFocus()}));
 syncContactScreenOpenClass();
 reconcileOutgoingCallExpiry();
 if(document.visibilityState==="visible"){
  void reconcileIncomingPairwiseCall("pageshow").catch(error=>debug("[pairwise call] Не удалось восстановить входящий вызов: "+(error.message||String(error))));
  retryCallMicrophoneAfterReturn("pageshow");
 }
});
window.addEventListener("focus",()=>{
 debug("Окно получило focus: "+JSON.stringify({visibilityState:document.visibilityState,hasFocus:document.hasFocus()}));
 syncContactScreenOpenClass();
 reconcileOutgoingCallExpiry();
 if(document.visibilityState==="visible"){
  void reconcileIncomingPairwiseCall("focus").catch(error=>debug("[pairwise call] Не удалось восстановить входящий вызов: "+(error.message||String(error))));
  retryCallMicrophoneAfterReturn("focus");
 }
});
window.addEventListener("blur",()=>{
 debug("Окно потеряло focus: "+JSON.stringify({visibilityState:document.visibilityState,hasFocus:document.hasFocus()}));
});

els.hangup.addEventListener("click",()=>hangup({reason:"user-button"}));
els.cameraToggle.addEventListener("click",async()=>{
 if(!state.webrtc||state.hangingUp||!state.peerPresent||state.outgoingCall)return;
 try{
  const enabled=!state.webrtc.videoEnabled;
  await state.webrtc.setVideoEnabled(enabled);
  updateCallButtons();
  debug(enabled?"Видео включено пользователем.":"Видео выключено пользователем.");
 }catch(error){
  updateCallButtons();
  debug("Не удалось включить/выключить камеру: "+(error.name||"Error")+": "+(error.message||String(error)));
  showError("Не удалось включить камеру: "+(error.message||String(error)));
 }
});
els.cameraSwitch.addEventListener("click",async()=>{
 if(!state.webrtc||state.hangingUp||!state.webrtc.videoEnabled||state.webrtc.diagnosticCamera)return;
 try{await state.webrtc.switchCamera();updateCallButtons();}
 catch(error){showError("Не удалось переключить камеру: "+(error.message||String(error)));}
});
els.micToggle.addEventListener("click",()=>{
 if(!state.webrtc?.localStream||state.hangingUp)return;
 const enabled=!state.webrtc.micEnabled;
 state.webrtc.setMicEnabled(enabled);
 state.micMuted=!enabled;
 updateCallButtons();
 debug("Микрофон "+(enabled?"включён":"выключен")+" пользователем во время звонка.");
});
els.speakerToggle.addEventListener("click",async()=>{
 if(state.hangingUp||typeof els.audio.setSinkId!=="function"||typeof navigator.mediaDevices?.selectAudioOutput!=="function")return;
 try{
  if(state.speakerOutputId){
   await els.audio.setSinkId("");
   state.speakerOutputId=null;
   debug("Аудиовыход возвращён к настройке браузера.");
  }else{
   const device=await navigator.mediaDevices.selectAudioOutput();
   if(!device?.deviceId)return;
   await els.audio.setSinkId(device.deviceId);
   state.speakerOutputId=device.deviceId;
   debug("Выбран аудиовыход: "+(device.label||"устройство без названия")+".");
  }
  updateCallButtons();
 }catch(error){
  debug("Не удалось переключить аудиовыход: "+(error.name||"Error")+": "+(error.message||String(error)));
  showError("Браузер не смог переключить аудиовыход: "+(error.message||String(error)));
 }
});
els.confirmDeleteContact.addEventListener("click",deleteSelectedContact);
els.saveContactName.addEventListener("click",saveSelectedContactName);
els.editContactName.addEventListener("input",()=>{setEditContactNameStatus("");setEditContactNameStatus("","", "button");void refreshEditContactNameConflict()});
els.tcp.classList.add("hidden");
try{els.pilot.checked=localStorage.getItem("vl.simulateMicrophone.v1")==="1"}catch{els.pilot.checked=false}
try{els.cameraPilot.checked=localStorage.getItem("vl.simulateCamera.v1")==="1"}catch{els.cameraPilot.checked=false}
els.dismissIncoming.classList.add("hidden");
const EXTERNAL_INVITATION_STORAGE_KEY="vl.pendingExternalInvitation.v1";
let pendingExternalInvitationUrl=null;
function openExternalInvitationUrl(value){
 try{
  const invitationUrl=new URL(String(value||""));
  if(!new URLSearchParams(invitationUrl.hash.slice(1)).has("invitation"))return false;
  invitationUrl.protocol="https:";
  invitationUrl.search="";
  els.contactPackage.value=invitationUrl.href;
  updatePasteContactButton();
  openAddByInvitationScreen({preserveInput:true});
  void validateContactInvitation(els.contactPackage.value,"Переданная ссылка-приглашение");
  return true;
 }catch(error){
  debug("[contact invitation] Не удалось открыть переданное приглашение: "+(error.message||String(error)));
  return false;
 }
}
try{
 const storedInvitation=localStorage.getItem(EXTERNAL_INVITATION_STORAGE_KEY);
 if(storedInvitation){
  const payload=JSON.parse(storedInvitation);
  if(typeof payload.url==="string")pendingExternalInvitationUrl=payload.url;
  localStorage.removeItem(EXTERNAL_INVITATION_STORAGE_KEY);
 }
}catch(error){debug("[contact invitation] Не удалось прочитать переданное приглашение: "+(error.message||String(error)))}
window.addEventListener("storage",event=>{
 if(event.key!==EXTERNAL_INVITATION_STORAGE_KEY||!event.newValue)return;
 try{
  const payload=JSON.parse(event.newValue);
  if(typeof payload.url!=="string")return;
  try{localStorage.removeItem(EXTERNAL_INVITATION_STORAGE_KEY)}catch{}
  pendingExternalInvitationUrl=payload.url;
  if(document.documentElement.dataset.voicelinkBooted==="true"){
   openExternalInvitationUrl(pendingExternalInvitationUrl);
   pendingExternalInvitationUrl=null;
  }
 }catch(error){debug("[contact invitation] Ошибка получения приглашения из другой вкладки: "+(error.message||String(error)))}
});
async function initializeApp(){
 let oneSignalReady=Promise.resolve(false);
 wakeRenderBackend();
 const oneSignalPreparation=prepareOneSignalPushSubscription(handleOneSignalSubscriptionReady).then(()=>true).catch(error=>{
  debug("OneSignal preparation failed; "+String(error?.message||error));
  return false;
 });
 const supabaseIdentityPromise=getSupabaseIdentity();
 debug("Браузер: "+getBrowserDiagnosticName()+"; платформа: "+(navigator.userAgentData?.platform||navigator.platform||"не определена")+"; UA: "+(navigator.userAgent||"нет"));
 let deepLinkInvitation=false;
  try{
  try{
   const supabaseIdentity=await supabaseIdentityPromise;
   state.supabaseUserId=supabaseIdentity.user_id;
   debug("Supabase Anonymous Auth готов; UUID="+state.supabaseUserId+".");

   oneSignalReady=oneSignalPreparation.then(async prepared=>{
    if(!prepared)return false;
    await loginOneSignalUser(state.supabaseUserId);
    oneSignalIdentityReady=true;
    debug("OneSignal identity linked to the Supabase Auth UUID.");
    const subscriptionId=await getOneSignalSubscriptionId();
    if(subscriptionId)handleOneSignalSubscriptionReady(subscriptionId);
    else debug("[OneSignal registration] Waiting for the Web Push Subscription ID change event.");
    const pushDiagnostics=await getOneSignalPushDiagnostics();
    debug("[OneSignal subscription] permission="+pushDiagnostics.permission+
     "; permissions_api="+pushDiagnostics.permissionsApiState+
     "; origin="+pushDiagnostics.origin+
     "; top_level="+pushDiagnostics.topLevel+
     "; standalone="+pushDiagnostics.standalone+
     "; supported="+pushDiagnostics.supported+
     "; optedIn="+(pushDiagnostics.optedIn===null?"unknown":pushDiagnostics.optedIn)+
     (pushDiagnostics.permissionsApiError?"; permissions_api_error="+pushDiagnostics.permissionsApiError:"")+
     (pushDiagnostics.error?"; error="+pushDiagnostics.error:"")+".");
    return true;
   }).catch(error=>{debug("OneSignal пока недоступен: "+(error.message||String(error)));return false;});
   const fragment=new URLSearchParams(window.location.hash.slice(1));
   deepLinkInvitation=fragment.has("invitation");
   if(deepLinkInvitation){
    const invitationUrl=new URL(window.location.href);
    invitationUrl.protocol="https:";
    invitationUrl.search="";
    els.contactPackage.value=invitationUrl.href;
    updatePasteContactButton();
    openAddByInvitationScreen({preserveInput:true});
    const cleanUrl=new URL(window.location.href);
    cleanUrl.hash="";
    window.history.replaceState(null,"",cleanUrl.href);
   }

  }catch(error){
   state.supabaseUserId=null;
   throw new Error("Supabase Auth недоступен: "+(error.message||String(error)));
  }
  await refreshContactOptions();
   if(deepLinkInvitation)await validateContactInvitation(els.contactPackage.value,"Ссылка-приглашение");
  if(!state.supabaseUserId)throw Error("Supabase Auth не инициализирован.");
  const savedOwnInvitation=await getMyInvitation();
  if(savedOwnInvitation){try{const savedPackage=decodePairwiseInvitationInput(savedOwnInvitation);await saveIssuedPairwiseInvitation(savedPackage.invitation_id)}catch{}}
  try{
   const [pairwiseKeyContacts,issuedKeyRecords]=await Promise.all([getLocalPairwiseContacts(),listIssuedPairwiseInvitations()]);
   const keyInventory=await collectKeyInventory({pairwiseContacts:pairwiseKeyContacts,issuedInvitations:issuedKeyRecords});
   debug("[key diagnostics] inventory started; pairwise_contacts="+pairwiseKeyContacts.length+
    "; issued_invitations="+issuedKeyRecords.length+"; key_records="+keyInventory.length+".");
   for(const item of keyInventory){
    debug("[key diagnostics] source="+item.source+"; slot="+item.slot+
     "; contact_ref="+String(item.contact_ref||"none")+
     "; status="+item.status+
     (item.fingerprint?"; sha256="+item.fingerprint:"")+
     (item.error_name?"; error="+item.error_name:"")+".");
   }
   const present=keyInventory.filter(item=>item.status==="present").length;
   const missing=keyInventory.filter(item=>item.status==="missing").length;
   const invalid=keyInventory.filter(item=>item.status==="invalid_format"||item.status==="fingerprint_error").length;
   debug("[key diagnostics] inventory complete; present="+present+"; missing="+missing+"; invalid="+invalid+".");
  }catch(error){
   debug("[key diagnostics] inventory failed; "+String(error?.name||"Error")+": "+String(error?.message||error).slice(0,180));
  }
  try{await startSupabaseInbox()}catch(error){throw new Error("Не удалось запустить Supabase Inbox v2: "+(error.message||String(error)))}

  const requestedChat=new URLSearchParams(window.location.search).get("openChat");
  if(requestedChat){
   await openChatFromNotification(requestedChat);
   const cleanUrl=new URL(window.location.href);
   cleanUrl.searchParams.delete("openChat");
   window.history.replaceState(null,"",cleanUrl.href);
  }

  const contacts=await getLocalPairwiseContacts();
  els.debugUrl.textContent="Supabase · pairwise v2";
  setStatus("Локальная идентичность готова",contacts.length?"Выберите pairwise-контакт для звонка.":"Сохранённых контактов пока нет.","idle");
  document.documentElement.dataset.voicelinkBooted="true";
  if(pendingExternalInvitationUrl){
   openExternalInvitationUrl(pendingExternalInvitationUrl);
   pendingExternalInvitationUrl=null;
  }
  updateWebPushStatus();
   checkServiceWorkerAvailability();

     oneSignalReady.then(async ready=>{
   if(!ready)return;
   try{
    const registration=await navigator.serviceWorker.getRegistration();
    registration?.active?.postMessage({type:"VL_GET_PUSH_EVENTS"});
   }catch(error){debug("Не удалось подтвердить обработку фоновых push: "+(error.message||String(error)));}
  });
 }catch(error){
  console.error("[VL_INIT_ERROR]", error?.stack || error);
  showError("Не удалось инициализировать приложение: "+(error.message||String(error)));
  setStatus("Ошибка локального хранилища","Проверьте поддержку IndexedDB и Web Crypto.","error");
  document.documentElement.dataset.voicelinkBooted="true";
 }
}
els.tcp.classList.add("hidden");
try{els.pilot.checked=localStorage.getItem("vl.simulateMicrophone.v1")==="1"}catch{els.pilot.checked=false}
try{els.cameraPilot.checked=localStorage.getItem("vl.simulateCamera.v1")==="1"}catch{els.cameraPilot.checked=false}
els.pilot.addEventListener("change",()=>{try{localStorage.setItem("vl.simulateMicrophone.v1",els.pilot.checked?"1":"0")}catch{}});
els.cameraPilot.addEventListener("change",()=>{try{localStorage.setItem("vl.simulateCamera.v1",els.cameraPilot.checked?"1":"0")}catch{}});
els.dismissIncoming.classList.add("hidden");
startAppVersionWatcher();
initializeApp();