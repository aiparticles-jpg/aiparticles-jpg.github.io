async function importContactFromInput(){
 importingContact=true;
 updateImportContactButton();
 try{
  const verified=await verifyContactPackage(els.contactPackage.value);
  if(verified.user_id===state.me)throw Error("Это ваше собственное приглашение. Его нельзя добавить в контакты.");
  const name=els.contactName.value.trim();
  const profileName=getProfileDisplayName();
  const senderDisplayName=profileName||String(els.responseDisplayName.value||"").trim().slice(0,40);
  const saveSenderName=!profileName&&!!senderDisplayName&&els.saveResponseDisplayName.checked;
  if(!name)throw Error("Укажите имя, под которым контакт будет сохранён только на этом устройстве.");
  const existing=await getContact(verified.user_id);
  if(existing&&!window.confirm("Этот контакт уже сохранён как «"+existing.name+"». Обновить данные приглашения? Локальное имя и история останутся без изменений."))return;
  const localInvitation=await getIssuedInvitation(verified.invitation_id);
  if(localInvitation&&(localInvitation.revoked||(localInvitation.secret||localInvitation.id)!==verified.invitation_id))throw Error("Этот ID приглашения уже зарегистрирован с другим ключом или был отозван.");
  if(!localInvitation)await createIssuedInvitation({id:verified.invitation_id,secret:verified.invitation_id,created_at:Date.now(),max_activations:1});
  const localGrant=await consumeIssuedInvitation({invitationId:verified.invitation_id,userId:verified.user_id,requestId:crypto.randomUUID()});
  if(!localGrant.accepted)throw Error("Не удалось зарегистрировать локальное разрешение для контакта.");
  const addedAt=new Date().toISOString();
  await saveContact(existing
   ?{...existing,...verified,grant_id:verified.invitation_id,shared_secret_created_at:Date.now(),name:existing.name,last_interaction_at:addedAt}
   :{...verified,grant_id:verified.invitation_id,shared_secret_created_at:Date.now(),name,last_interaction_at:addedAt});
  if(saveSenderName){
   els.profileDisplayName.value=senderDisplayName;
   persistProfileDisplayName();
   debug("Имя отправителя сохранено в профиле по выбору пользователя.");
  }
  const savedContact=await getContact(verified.user_id);
  if(savedContact?.invitation_id&&!savedContact.supabase_invitation_attempted_at&&!savedContact.supabase_invitation_redeemed_at){
   await redeemSupabaseInvitationOnce(savedContact,"сразу после импорта");
  }
  await refreshContactOptions(verified.user_id);
  if(state.secure&&!state.secure.active&&!state.connecting)setSecurePeer(verified.user_id);

  els.contactPackage.value="";
  updatePasteContactButton();
  els.contactName.value="";
  closeAddContactScreen();
  clearError();
  debug("Импортирован и криптографически проверен контакт: "+name+".");
  const contactItem=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]"))
   .find(item=>item.dataset.peer===verified.user_id);
  if(contactItem)openContactScreen(contactItem,false,{returnTo:"main"});
  else debug("Контакт сохранён, но его карточку не удалось открыть автоматически.");
  const latestContact=await getContact(verified.user_id);
  const supabaseLinked=!!latestContact?.supabase_invitation_redeemed_at;
  if(!supabaseLinked)throw Error("Не удалось установить Supabase-связь. Старый транспорт отключён; попросите собеседника создать новую ссылку-приглашение и повторите импорт.");
  debug("Контакт принят через единый Supabase v1 протокол.");

 }catch(error){
  setInlineStatus(els.qrStatus,error.message||"Не удалось импортировать контакт.",true);
 }finally{importingContact=false;updateImportContactButton()}
}
async function importContactFromInput(){
 importingContact=true;
 updateImportContactButton();
 try{
  await getCurrentSignalingIdentity();
  const invitation=decodePairwiseInvitationInput(els.contactPackage.value);
  const name=els.contactName.value.trim();
  if(!name)throw Error("Укажите имя контакта.");
  const keyHash=await hashPairwiseInvitationId(invitation.invitation_id);
  const existing=(await listPairwiseContacts()).find(contact=>contact.invitation_key_hash===keyHash);
  if(existing)throw Error("Контакт по этому приглашению уже добавлен.");
  const contact=await resolveRedeemedPairwiseContact(getSupabaseClient(),invitation,name);
  await savePairwiseContact(contact);
  const peerId=pairwiseUiPeerId(contact.contact_surrogate);
  await refreshContactOptions(peerId);
  els.contactPackage.value="";
  updatePasteContactButton();
  els.contactName.value="";
  closeAddContactScreen();
  clearError();
  debug("Добавлен pairwise v2 контакт: "+name+"; contact_surrogate="+contact.contact_surrogate.slice(0,12)+"…");
  const contactItem=Array.from(els.contactList.querySelectorAll(".contact-list-item[data-peer]"))
   .find(item=>item.dataset.peer===peerId);
  if(contactItem)openContactScreen(contactItem,false,{returnTo:"main"});
  else debug("Pairwise-контакт сохранён, но карточку не удалось открыть автоматически.");
 }catch(error){
  setInlineStatus(els.qrStatus,error.message||"Не удалось добавить pairwise-контакт.",true);
 }finally{importingContact=false;updateImportContactButton()}
}
async function stopQrScan(){
 qrScanActive=false;
 if(qrStream){for(const track of qrStream.getTracks())track.stop();qrStream=null}
 els.qrVideo.srcObject=null;
 els.qrVideo.classList.add("hidden");
 els.scanQr.textContent="Сканировать QR-код";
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
  els.scanQr.textContent="Остановить сканирование";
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
async function validateContactInvitation(value,source="Ссылка-приглашение"){
 const revision=++contactInvitationLookupRevision,invitation=String(value??"");
 els.contactInvitationDetails.classList.add("hidden");els.firstContactWelcome.classList.add("hidden");
 clearInlineStatus(els.qrStatus);
 if(!invitation.trim()){
  els.contactInvitationEntry.classList.remove("hidden");
  setInlineStatus(els.qrStatus,"Вставьте ссылку-приглашение или отсканируйте QR-код.",true);
  return false;
 }
 els.contactInvitationEntry.classList.add("hidden");
 try{
  if(source!=="Ссылка-приглашение"){
   if(!invitation.startsWith("https://"))throw Error("Ссылка должна начинаться с https://.");
   if(/\\s/.test(invitation))throw Error("В ссылке не должно быть пробелов или переносов строк.");
  }
  const contact=decodePairwiseInvitationInput(invitation);
  if(revision!==contactInvitationLookupRevision||invitation!==els.contactPackage.value)return false;
  const keyHash=await hashPairwiseInvitationId(contact.invitation_id);
  const existing=(await listPairwiseContacts()).find(item=>item.invitation_key_hash===keyHash);
  if(existing)throw Error("Контакт по этому приглашению уже добавлен.");
  els.contactInvitationDetails.classList.remove("hidden");
  els.firstContactWelcome.classList.toggle("hidden",allContacts.length!==0);
  if(!els.contactName.value.trim())els.contactName.value=contact.display_name||await nextGeneratedContactName();
  if(revision!==contactInvitationLookupRevision||invitation!==els.contactPackage.value)return false;
  updateResponseDisplayNameSection();updateImportContactButton();
  clearInlineStatus(els.qrStatus);
  els.contactName.focus();return true;
 }catch(error){
  if(revision!==contactInvitationLookupRevision)return false;
  if(source!=="Ссылка-приглашение")els.contactInvitationEntry.classList.remove("hidden");
  setInlineStatus(els.qrStatus,error.message||"Не удалось проверить приглашение.",true);return false;
 }
}
let contactInvitationSyntaxError="";
function checkContactInvitationSyntax(){
 const value=els.contactPackage.value;
 let error="";
 if(/\s/.test(value))error="В ссылке не должно быть пробелов или переносов строк.";
 else if(value&&!value.startsWith("https://")&&!"https://".startsWith(value))error="Ссылка должна начинаться с https://.";
 if(error){
  contactInvitationSyntaxError=error;
  els.contactInvitationEntry.classList.remove("hidden");
  els.contactInvitationDetails.classList.add("hidden");
  els.firstContactWelcome.classList.add("hidden");
  setInlineStatus(els.qrStatus,error,true);
 }else if(contactInvitationSyntaxError){
  contactInvitationSyntaxError="";
  clearInlineStatus(els.qrStatus);
 }
}
function updatePasteContactButton(){els.pasteContact.textContent=els.contactPackage.value.length?"Очистить":"Вставить";els.pasteContact.disabled=false;}
els.contactPackage.addEventListener("input",()=>{
 contactInvitationLookupRevision++;
 updateImportContactButton();updatePasteContactButton();checkContactInvitationSyntax();
 if(!contactInvitationSyntaxError)void validateContactInvitation(els.contactPackage.value,"Ручной ввод");
});
els.contactPackage.addEventListener("paste",()=>{setTimeout(()=>validateContactInvitation(els.contactPackage.value,"Вставленная ссылка"),0);});
els.pasteContact.addEventListener("click",pasteContactInvitation);
updatePasteContactButton();
els.contactName.addEventListener("input",updateImportContactButton);
let responseDisplayNameWasPresent=false;
function updateSaveResponseDisplayNameOption(){const hasName=!!els.responseDisplayName.value.trim();els.saveResponseDisplayNameLabel.classList.toggle("hidden",!hasName);els.saveResponseDisplayName.disabled=!hasName;if(hasName&&!responseDisplayNameWasPresent)els.saveResponseDisplayName.checked=true;if(!hasName)els.saveResponseDisplayName.checked=false;responseDisplayNameWasPresent=hasName;}
 els.responseDisplayName.addEventListener("input",updateSaveResponseDisplayNameOption);
 updateSaveResponseDisplayNameOption();
els.importContact.addEventListener("click",importContactFromInput);
updateImportContactButton();
els.acceptContactRequest.addEventListener("click",acceptContactRequest);
els.declineContactRequest.addEventListener("click",declineContactRequest);
async function handleCreateInvitationClick(){
 clearInlineStatus(els.inviteStatus);
 clearInlineStatus(els.invitationScreenStatus);
 const created=await createContactInvitation({expectedRevision:profileInviteRevision});
 if(!created)return;
 els.profileScreen.classList.add("hidden");
 els.invitationScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
 els.invitationScreenBack.focus();
 const value=els.inviteUrl.textContent.trim();
 if(!value)return;
 const shareText="Ссылка для связи со мной через VoiceLink:";
 const shareContent=shareText+"\n"+value;
 const qrNote=els.inviteQr.childElementCount?"":" QR-код пока недоступен.";
 let copyPromise;
 try{
  if(navigator.clipboard?.writeText){
   copyPromise=navigator.clipboard.writeText(shareContent).then(()=>true,()=>copyInviteFallback(shareContent));
  }else copyPromise=Promise.resolve(copyInviteFallback(shareContent));
 }catch{copyPromise=Promise.resolve(copyInviteFallback(shareContent))}
 let sharePromise=null;
 let shareError=null;
 if(typeof navigator.share==="function"){
  try{
   const shareData={title:"Связь через VoiceLink",text:shareContent};
   if(!navigator.canShare||navigator.canShare(shareData))sharePromise=navigator.share(shareData);
   else shareError=Error("Системное меню не поддерживает это содержимое.");
  }catch(error){shareError=error}
 }
 const copied=await copyPromise;
 if(sharePromise){
  try{
   await sharePromise;
   setInlineStatus(els.invitationScreenStatus,(copied?"Приглашение скопировано. ":"Не удалось скопировать приглашение. ")+qrNote,!copied||!!qrNote);
  }catch(error){
   const cancelled=error?.name==="AbortError";
   setInlineStatus(els.invitationScreenStatus,(copied?"Приглашение скопировано. ":"Не удалось скопировать приглашение. ")+(cancelled?"Отправка отменена.":"Не удалось открыть меню «Поделиться».")+qrNote,!copied||!cancelled||!!qrNote);
  }
 }else{
  const shareUnavailable=typeof navigator.share!=="function"||shareError;
  const message=copied
   ?(shareUnavailable?"Приглашение скопировано. Поделиться можно вручную.":"Приглашение скопировано.")
   :"Не удалось скопировать приглашение автоматически. Используйте ссылку или QR-код ниже.";
  setInlineStatus(els.invitationScreenStatus,message+qrNote,!copied||!!qrNote);
 }
}
els.createInvite.addEventListener("click",handleCreateInvitationClick);
function openProfileScreen(){
 updateInvitePushHint();
 clearInlineStatus(els.inviteStatus);clearError();
 els.inviteContactName.value="";
 updateInviteUrlLabel();
 els.profileScreen.classList.remove("hidden");
 syncContactScreenOpenClass();
 els.profileScreenBack.focus();
}
function closeProfileScreen(){
 clearInlineStatus(els.inviteStatus);clearError();
 profileInviteRevision++;
 els.inviteContactName.value="";
 els.profileScreen.classList.add("hidden");
 syncContactScreenOpenClass();
 els.profileDockButton.focus();
}
async function closeInvitationScreen(){
 const issuedUrl=els.inviteUrl.textContent.trim();
 els.invitationScreen.classList.add("hidden");
 els.profileScreen.classList.remove("hidden");
 els.inviteContactName.value="";
 els.inviteUrl.textContent="";
 els.inviteQr.replaceChildren();
 clearInlineStatus(els.invitationScreenStatus);
 updateInviteUrlLabel();
 updateInviteCopyButton();
 syncContactScreenOpenClass();
 els.profileScreenBack.focus();
 if(issuedUrl){
  try{await clearMyInvitation(issuedUrl)}catch(error){debug("Не удалось очистить указатель приглашения: "+(error.message||String(error)))}
 }
}
let diagnosticReturnFocus=null;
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
async function refreshSupabaseLocalDiagnosticPeers(){
 const contacts=(await listContacts()).filter(isSupabaseContactActive);
 const selected=els.peer.value||els.supabaseLocalPeer.value;
 els.supabaseLocalPeer.replaceChildren();
 for(const contact of contacts){
  const option=new Option(contact.name+" · "+contact.user_id.slice(0,8),contact.user_id);
  els.supabaseLocalPeer.add(option);
 }
 if(contacts.some(contact=>contact.user_id===selected))els.supabaseLocalPeer.value=selected;
 else if(contacts.length)els.supabaseLocalPeer.value=contacts[0].user_id;
}
async function inspectSupabaseLocalStorage(){
 const peer=els.supabaseLocalPeer.value;
 if(!SupabaseSecureSignaling.validUserId(peer)){
  els.supabaseLocalStorageStatus.textContent="Сначала выберите контакт.";
  return;
 }
 els.inspectSupabaseLocalStorage.disabled=true;
 els.supabaseLocalStorageStatus.textContent="Читаем локальную базу…";
 els.supabaseLocalStorageOutput.textContent="Чтение…";
 try{
  const [contact,sequence,cursor,outbox,quarantine,conversation]=await Promise.all([
   getContact(peer),getSupabaseSequenceState(peer),getSupabaseInboxCursor(state.supabaseUserId),
   listSupabaseOutboxMessages(peer),listSupabaseInboxQuarantine(state.supabaseUserId),
   conversationRepository.listEvents(peer)
  ]);
  const peerQuarantine=quarantine.filter(item=>item.sender_id===peer);
  const keySlots=[
   ["pending_secret",contact?.pending_secret],
   ["invitation_id",contact?.invitation_id],
   ["previous_secret",contact?.previous_secret],
   ...(Array.isArray(contact?.historical_secrets)?contact.historical_secrets.map((item,index)=>["historical_secret_"+index,item?.secret]):[])
  ];
  const fingerprints=[];
  for(const [slot,secret] of keySlots){
   if(typeof secret!=="string"||!secret)continue;
   try{
    fingerprints.push({slot,fingerprint:await fingerprintSupabaseSharedSecret({
     sharedSecret:secret,senderId:state.supabaseUserId,recipientId:peer
    })});
   }catch(error){fingerprints.push({slot,fingerprint_error:String(error?.name||"unknown")})}
  }
  const snapshot={
   captured_at:new Date().toISOString(),
   local_user_id:state.supabaseUserId,
   peer:{user_id:peer,name:contact?.name||"контакт не найден"},
   sequence_counters:sequence,
   inbox:{recipient_seq_cursor:cursor},
   outbox:{
    count:outbox.length,
    records:outbox.map(item=>({
     sequence:String(item.sequence),type:String(item.type||"unknown"),
     status:String(item.status||"unknown"),
     created_at:item.created_at?new Date(item.created_at).toISOString():null,
     encrypted_at:item.encrypted_at?new Date(item.encrypted_at).toISOString():null,
     key_slot:item.key_slot||null,key_fingerprint:item.key_fingerprint||null,
     encrypted_payload_present:!!item.payload
    }))
   },
   quarantine:{
    count:peerQuarantine.length,
    records:peerQuarantine.map(item=>({
     recipient_seq:String(item.recipient_seq),
     sender_id:String(item.sender_id||"").slice(0,8),
     sender_seq:item.record?.seq==null?null:String(item.record.seq),
     created_at:item.record?.created_at||null,
     reason:String(item.reason||"unknown"),
     attempts:Number(item.attempts||0),
     key_fingerprints:Array.isArray(item.key_fingerprints)?item.key_fingerprints:[]
    }))
   },
   key_rotation:{
    pending_secret_present:!!contact?.pending_secret,
    current_secret_present:!!contact?.invitation_id,
    previous_secret_present:!!contact?.previous_secret,
    historical_secret_count:Array.isArray(contact?.historical_secrets)?contact.historical_secrets.length:0,
    rotation_id_present:!!contact?.rotation_id,
    pending_rotation_id_present:!!contact?.pending_rotation_id,
    rotation_response_id_present:!!contact?.rotation_response_id,
    shared_secret_created_at:contact?.shared_secret_created_at||null,
    previous_secret_at:contact?.previous_secret_at||null,
    key_fingerprints:fingerprints
   },
   local_conversation:{
    event_count:conversation.length,
    events:conversation.map(item=>({
     type:String(item.type||"unknown"),direction:item.direction||null,
     created_at:item.created_at||null,delivery_status:item.delivery_status||null
    }))
   },
   note:"Только локальные данные этого браузера. Успешно отправленные записи удаляются из outbox."
  };
  els.supabaseLocalStorageOutput.textContent=JSON.stringify(snapshot,null,2);
  els.supabaseLocalStorageStatus.textContent="Снимок готов. Записей очереди: "+outbox.length+"; записей карантина: "+quarantine.length+".";
 }catch(error){
  els.supabaseLocalStorageStatus.textContent="Не удалось прочитать локальные данные: "+String(error?.message||error);
  els.supabaseLocalStorageOutput.textContent="";
 }finally{els.inspectSupabaseLocalStorage.disabled=false}
}
async function uploadAccumulatedDiagnostics(){
 const status=els.diagnosticUploadStatus;
 if(status)status.textContent="Отправляем накопленные диагностические журналы в Supabase…";
 const capturedAt=new Date().toISOString();
 const appLog=String(els.debugLog?.textContent||"").replace(/\b[A-Za-z0-9_-]{43}\b/g,"[redacted-invitation-token]").slice(-60000);
 const serviceWorkerLog=String(els.swDebugLog?.textContent||"").replace(/\b[A-Za-z0-9_-]{43}\b/g,"[redacted-invitation-token]").slice(-60000);
 const appVersion=document.getElementById("app-version")?.textContent?.trim()||null;
 const metadata={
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
   captured_at:capturedAt,app_version:appVersion,metadata,app_log:appLog,service_worker_log:serviceWorkerLog
  });
  if(status)status.textContent="Диагностика отправлена в Supabase. Запись: "+result.id+".";
  debug("Диагностическая сессия отправлена в Supabase; id="+result.id+"; app_log="+appLog.length+" символов; service_worker_log="+serviceWorkerLog.length+" символов.");
 }catch(error){
  const message=String(error?.message||error);
  if(status)status.textContent="Не удалось отправить диагностику в Supabase: "+message;
  console.error("VoiceLink diagnostic upload failed:",error);
  debug("ОШИБКА отправки диагностики в Supabase: "+message);
 }
}
function openDiagnosticScreen(){diagnosticReturnFocus=document.activeElement;els.diagnosticScreen.classList.remove("hidden");document.body.classList.add("contact-screen-open");resetDiagnosticLogAutoFollow();els.diagnosticScreenBack.focus();refreshCameraDevices();refreshSupabaseLocalDiagnosticPeers().catch(error=>{els.supabaseLocalStorageStatus.textContent="Ошибка списка контактов: "+String(error?.message||error)});void uploadAccumulatedDiagnostics();}
function closeDiagnosticScreen(){els.diagnosticScreen.classList.add("hidden");syncContactScreenOpenClass();if(diagnosticReturnFocus?.isConnected&&!diagnosticReturnFocus.classList.contains("hidden"))diagnosticReturnFocus.focus();else els.brandAbout.focus();diagnosticReturnFocus=null;}
window.addEventListener("focus",()=>{if(!els.profileScreen.classList.contains("hidden"))updateInvitePushHint();});
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"&&!els.profileScreen.classList.contains("hidden"))updateInvitePushHint();});
els.profileDockButton.addEventListener("click",openProfileScreen);
els.diagnosticDockButton.addEventListener("click",openDiagnosticScreen);
els.contactDiagnosticButton.addEventListener("click",openDiagnosticScreen);
els.profileScreenBack.addEventListener("click",closeProfileScreen);
els.invitationScreenBack.addEventListener("click",closeInvitationScreen);
els.profileDisplayName.addEventListener("input",persistProfileDisplayName);
els.inviteContactName.addEventListener("input",updateInviteUrlLabel);
els.diagnosticScreenBack.addEventListener("click",closeDiagnosticScreen);
els.inspectSupabaseLocalStorage.addEventListener("click",inspectSupabaseLocalStorage);
els.refreshCameraDevices.addEventListener("click",refreshCameraDevices);
els.copyDebugLog.addEventListener("click",()=>copyDiagnosticLog(els.debugLog,els.copyDebugLog));
els.copySwDebugLog.addEventListener("click",()=>copyDiagnosticLog(els.swDebugLog,els.copySwDebugLog));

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
 els.contactDiagnosticsFooter.classList.toggle("hidden",!enabled);
 els.diagnosticDockButton.classList.remove("hidden");
 els.contactDiagnosticButton.classList.toggle("hidden",!enabled);
}
try{els.debugMode.checked=localStorage.getItem("vl.debugMode.v1")==="1"}catch{els.debugMode.checked=false}
applyDebugMode();
els.debugMode.addEventListener("change",()=>{
 try{localStorage.setItem("vl.debugMode.v1",els.debugMode.checked?"1":"0")}catch{}
 applyDebugMode();
 if(els.debugMode.checked){
  diagnosticReportStartedPerf=null;
  els.debugLog.textContent="";
  els.swDebugLog.textContent="Записей пока нет.";
  requestAnimationFrame(()=>{
   const requestLog=worker=>{try{worker?.postMessage({type:"VL_GET_SW_LOG"})}catch{}};
   requestLog(navigator.serviceWorker?.controller);
   navigator.serviceWorker?.getRegistration().then(reg=>requestLog(reg?.active)).catch(()=>{});
  });
  debug("Режим диагностики включён.");
 }else{
  els.debugLog.textContent="Диагностика выключена. Новые записи не сохраняются.";
  els.swDebugLog.textContent="Диагностика выключена. Новые записи не сохраняются.";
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
function openAddContactScreen(pasteFromClipboard=false,{preserveInput=false,fromInvitation=false}={}){
 clearInlineStatus(els.qrStatus);clearError();
 els.contactInvitationEntry.classList.remove("hidden");
 els.contactInvitationDetails.classList.add("hidden");els.firstContactWelcome.classList.add("hidden");
 if(!preserveInput){
  els.contactPackage.value="";els.contactName.value="";els.responseDisplayName.value="";els.saveResponseDisplayName.checked=false;
  els.contactPackage.dispatchEvent(new Event("input",{bubbles:true}));
 }
 updateResponseDisplayNameSection();
 els.addContactScreen.classList.remove("hidden");document.body.classList.add("contact-screen-open");els.contactTools.open=true;
 if(fromInvitation){els.contactInvitationEntry.classList.add("hidden");validateContactInvitation(els.contactPackage.value,"Ссылка-приглашение")}
 else if(pasteFromClipboard)pasteContactInvitation();else els.contactPackage.focus();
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
function isPairwiseUiPeer(peerId){return typeof peerId==="string"&&/^pairwise:[0-9a-f]{64}$/.test(peerId);}
async function resolvePairwiseUiContact(contactUserId){
 if(isPairwiseUiPeer(contactUserId))return getPairwiseContact(contactUserId.slice(8));
 if(pairwiseUiContactsByLegacyId.has(contactUserId))return pairwiseUiContactsByLegacyId.get(contactUserId);
 if(pairwiseUiContactPromises.has(contactUserId))return pairwiseUiContactPromises.get(contactUserId);
 const attempt=(async()=>{
  if(!state.supabaseUserId||!SupabaseSecureSignaling.validUserId(contactUserId))return null;
  let mappings;
  try{mappings=await mapLegacyPairwiseContacts(getSupabaseClient(),[contactUserId]);}
  catch(error){
   const unavailable=error?.code==="PGRST202"||error?.code==="42883"||/map_legacy_pairwise_contacts_v1.*(not found|schema cache|does not exist)/i.test(String(error?.message||error));
   if(unavailable){debug("[pairwise] Серверная v2 mapping RPC пока недоступна; используем прежний протокол для этого контакта.");return null;}
   throw error;
  }
  const mapping=mappings[0];
  if(!mapping?.is_linked)return null;
  await migrateLegacyDataToPairwise({localUserId:state.supabaseUserId,mappings});
  const contact=await getPairwiseContact(mapping.contact_surrogate);
  if(!contact||typeof contact.shared_secret!=="string"||typeof contact.local_is_canonical_a!=="boolean")
   throw new Error("Контакт уже связан по pairwise v2, но локальный ключ или роль отсутствует. Отправка по старому протоколу запрещена.");
  pairwiseUiContactsByLegacyId.set(contactUserId,contact);
  debug("[pairwise] Контакт «"+(contact.display_name||"Контакт")+"» сопоставлен; локальная история перенесена без удаления UUID-данных.");
  return contact;
 })();
 pairwiseUiContactPromises.set(contactUserId,attempt);
 try{return await attempt;}catch(error){pairwiseUiContactPromises.delete(contactUserId);throw error;}
}
async function publishPairwiseMessageInWorker(contact,text){
 return publishPairwiseTypedMessageInWorker(contact,"text",{text});
}
async function publishPairwiseTypedMessageInWorker(contact,messageType,body){
 if(!sharedInboxTransportActive||!sharedInboxPort)await startSupabaseInbox();
 if(!sharedInboxTransportActive||!sharedInboxPort)throw new Error("SharedWorker pairwise transport is not ready; message was not sent.");
 const requestId="pairwise-publish-"+(++sharedInboxDecryptRequestCounter);
 return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{sharedInboxPublishRequests.delete(requestId);reject(new Error("SharedWorker не ответил на отправку pairwise-сообщения."));},30000);
  sharedInboxPublishRequests.set(requestId,{resolve,reject,timeout});
  try{sharedInboxPort.postMessage({type:"PUBLISH_PAIRWISE_OUTBOUND_MESSAGE",requestId,contactSurrogate:contact.contact_surrogate,localUserId:state.supabaseUserId,messageType,body});}
  catch(error){clearTimeout(timeout);sharedInboxPublishRequests.delete(requestId);reject(error);}
 });
}
async function findLegacyContactForPairwiseSurrogate(contactSurrogate){
 const native=await getPairwiseContact(contactSurrogate);
 if(native?.shared_secret&&typeof native.local_is_canonical_a==="boolean")return pairwiseUiPeerId(contactSurrogate);
 for(const [legacyId,contact] of pairwiseUiContactsByLegacyId.entries()){
  if(contact?.contact_surrogate===contactSurrogate)return legacyId;
 }
 for(const item of allContacts){
  const legacyId=item?.user_id;
  if(!SupabaseSecureSignaling.validUserId(legacyId))continue;
  const contact=await resolvePairwiseUiContact(legacyId);
  if(contact?.contact_surrogate===contactSurrogate)return legacyId;
 }
 return "";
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
 const peerId=await findLegacyContactForPairwiseSurrogate(message.contactSurrogate);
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
  await hangup({notifyPeer:false,remote:true,reason:"pairwise-remote-"+message.action});
 }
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
 if(!els.chatEvents||(!isPairwiseUiPeer(contactUserId)&&!SupabaseSecureSignaling.validUserId(contactUserId)))return;
 const pairwiseContact=await resolvePairwiseUiContact(contactUserId);
 let events=pairwiseContact?await listPairwiseConversationEvents(pairwiseContact.contact_surrogate):await conversationRepository.listEvents(contactUserId);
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
 const allowed=!!contact&&!contact.request_pending;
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
   debug("[pairwise] Исходящее сообщение передано SharedWorker; contact_surrogate="+pairwiseContact.contact_surrogate.slice(0,12)+"…");
   await renderConversation(peer);
  }else{
   if(!state.secure||state.secure.closed||!state.secure.identity){
    const connected=await subscribeForUser(state.me);
    if(!connected||!state.secure?.identity)throw Error("Не удалось подключиться к каналу сообщений. Повторите попытку.");
   }
   await state.secure.sendText(peer,text);
   sendPushEventToContact(peer,"new_message",crypto.randomUUID(),Date.now()+24*60*60*1000,debug)
    .then(()=>debug("OneSignal принял push о новом сообщении."))
    .catch(error=>debug("Push о сообщении не отправлен (сообщение уже отправлено через Supabase): "+(error.message||String(error))));
  }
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
 if(!SupabaseSecureSignaling.validUserId(senderId)||senderId===state.me)return false;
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
function openContactEditScreen(){
 if(els.openContactEdit.classList.contains("hidden"))return;
 clearError();
 els.contactScreenMenu.open=false;
 els.contactEditScreen.classList.remove("hidden");
 els.editContactName.focus();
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
 if(returnTo==="add-contact")openAddContactScreen(false);
}
els.contactList.addEventListener("click",event=>{
 const item=event.target.closest(".contact-list-item[data-peer]");
 if(!item||!els.contactList.contains(item))return;
 openContactScreen(item);
});
els.addContactFab.addEventListener("click",()=>openAddContactScreen(false));
els.addContactScreenBack.addEventListener("click",closeAddContactScreen);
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
 else if(!els.addContactScreen.classList.contains("hidden"))closeAddContactScreen();
 else if(!els.contactScreen.classList.contains("hidden"))closeContactScreen();
});
els.peer.addEventListener("change",()=>{
 els.editContactName.value=els.peer.selectedOptions[0]?.textContent||"";
 originalEditContactName=els.editContactName.value.trim();
 updateReplyInviteStatus();
 updateCallButtons();
 updateChatComposerState();
 const peer=els.peer.value;
 if(!els.contactScreen.classList.contains("hidden"))renderConversation(peer).catch(error=>debug("Не удалось обновить историю контакта: "+(error.message||String(error))));
 for(const item of els.contactList.querySelectorAll(".contact-list-item"))item.setAttribute("aria-pressed",String(item.dataset.peer===peer));
 if(state.incomingCall&&peer!==state.secure?.peer)dismissIncoming(false);
 if(state.secure&&!state.secure.active&&!state.connecting){
  const me=state.me;
  setSecurePeer(peer);
 }

});

let microphoneRecoveryInProgress=false;
let microphoneRecoveryLastAttempt=0;
async function retryCallMicrophoneAfterReturn(reason){
 const webrtc=state.webrtc;
 if(microphoneRecoveryInProgress||Date.now()-microphoneRecoveryLastAttempt<3000||
    state.hangingUp||!state.peerPresent||!state.secure?.ready||!webrtc)return;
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
  requestSupabaseInboxRecovery("visibilitychange: приложение снова видно");
  retryCallMicrophoneAfterReturn("visibilitychange");
 }
});
window.addEventListener("pageshow",event=>{
 debug("Событие pageshow: "+JSON.stringify({persisted:event.persisted,visibilityState:document.visibilityState,hasFocus:document.hasFocus()}));
 syncContactScreenOpenClass();
 reconcileOutgoingCallExpiry();
 if(document.visibilityState==="visible"){
  requestSupabaseInboxRecovery("pageshow: страница восстановлена");
  retryCallMicrophoneAfterReturn("pageshow");
 }
});
window.addEventListener("focus",()=>{
 debug("Окно получило focus: "+JSON.stringify({visibilityState:document.visibilityState,hasFocus:document.hasFocus()}));
 syncContactScreenOpenClass();
 reconcileOutgoingCallExpiry();
 if(document.visibilityState==="visible")retryCallMicrophoneAfterReturn("focus");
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
els.editContactName.addEventListener("input",updateCallButtons);
els.tcp.classList.add("hidden");
try{els.pilot.checked=localStorage.getItem("vl.simulateMicrophone.v1")==="1"}catch{els.pilot.checked=false}
try{els.cameraPilot.checked=localStorage.getItem("vl.simulateCamera.v1")==="1"}catch{els.cameraPilot.checked=false}
els.dismissIncoming.classList.add("hidden");
async function initializeApp(){
 debug("Браузер: "+getBrowserDiagnosticName()+"; платформа: "+(navigator.userAgentData?.platform||navigator.platform||"не определена")+"; UA: "+(navigator.userAgent||"нет"));
 let deepLinkInvitation=false;
 try{
  // Remove obsolete extractable legacy keys; the active identity and trust records live in IndexedDB.
  try{
   for(let i=localStorage.length-1;i>=0;i--){
    const key=localStorage.key(i);
    if(key?.startsWith("vl.identity.v1.")||key?.startsWith("vl.peer.v1."))localStorage.removeItem(key);
   }
  }catch(error){debug("Не удалось очистить устаревшие локальные ключи: "+(error.message||String(error)));}
  try{
   const supabaseIdentity=await getSupabaseIdentity();
   state.supabaseUserId=supabaseIdentity.user_id;
   debug("Supabase Anonymous Auth готов; UUID="+state.supabaseUserId+".");
   const fragment=new URLSearchParams(window.location.hash.slice(1));
   deepLinkInvitation=fragment.has("contact");
   if(deepLinkInvitation){
    const invitationUrl=new URL(window.location.href);
    invitationUrl.protocol="https:";
    invitationUrl.search="";
    els.contactPackage.value=invitationUrl.href;
    updatePasteContactButton();
    openAddContactScreen(false,{preserveInput:true});
    const cleanUrl=new URL(window.location.href);
    cleanUrl.hash="";
    window.history.replaceState(null,"",cleanUrl.href);
   }

  }catch(error){
   state.supabaseUserId=null;
   throw new Error("Supabase Auth недоступен: "+(error.message||String(error)));
  }
  const identity=await getCurrentSignalingIdentity();
  state.me=identity.user_id;
  const migration=await migrateContactsToSupabaseIdentity(state.me);
  debug("Локальная адресная книга проверена для Supabase Auth UUID: записей="+migration.total_contacts+
   "; перенесено="+migration.migrated_contacts+
   "; требуют повторного приглашения="+migration.unresolved_contacts.length+".");
  if(migration.unresolved_contacts.length){   debug("Старые контакты сохранены без изменений и временно исключены из звонков: "+
    migration.unresolved_contacts.map(contact=>contact.name+" ("+contact.reason+")").join("; ")+".");
  }
  await redeemPendingSupabaseInvitations();
  await flushPendingSupabaseOutboxes("запуск приложения");
  await refreshContactOptions();
   if(deepLinkInvitation)await validateContactInvitation(els.contactPackage.value,"Ссылка-приглашение");
  if(!state.supabaseUserId)throw Error("Supabase Auth не инициализирован.");
  const subscribed=await subscribeForUser(state.me);
  try{await startSupabaseInbox()}catch(error){throw new Error("Не удалось запустить Supabase inbox: "+(error.message||String(error)))}

  const requestedChat=new URLSearchParams(window.location.search).get("openChat");
  if(requestedChat){
   await openChatFromNotification(requestedChat);
   const cleanUrl=new URL(window.location.href);
   cleanUrl.searchParams.delete("openChat");
   window.history.replaceState(null,"",cleanUrl.href);
  }

  const contacts=(await listContacts()).filter(isSupabaseContactActive);
  els.debugUrl.textContent="Supabase · "+(state.supabaseUserId?state.supabaseUserId.slice(0,12)+"…":"недоступен");
  setStatus("Локальная идентичность готова",contacts.length?"Выберите контакт для звонка.":migration.unresolved_contacts.length?
   "Старые записи сохранены. Для восстановления связи потребуется новое приглашение.":
   "Сохранённых контактов пока нет.","idle");
  document.documentElement.dataset.voicelinkBooted="true";
  updateWebPushStatus();
   checkServiceWorkerAvailability();
   checkPushBackendAvailability();
   const oneSignalReady=loginOneSignalUser(state.supabaseUserId).then(async()=>{
   debug("OneSignal Web Push SDK и серверная идентичность Supabase связаны через OneSignal.login.");
   
   const pushDiagnostics=await getOneSignalPushDiagnostics();
   if(pushDiagnostics.permission==="granted"&&pushDiagnostics.idAvailable){
    const subscriptionId=await getOptionalOneSignalSubscriptionId();
    if(subscriptionId){
     try{
      const registration=await registerOneSignalDevice(subscriptionId);
      debug("[OneSignal registration] verified and stored; expires_at="+new Date(registration.expires_at).toISOString()+".");
     }catch(error){
      debug("[OneSignal registration] not completed: "+(error.message||String(error)));
     }
    }
   }
   debug("[OneSignal subscription] permission="+pushDiagnostics.permission+
    "; supported="+pushDiagnostics.supported+
    "; optedIn="+(pushDiagnostics.optedIn===null?"unknown":pushDiagnostics.optedIn)+
    "; subscriptionId="+(pushDiagnostics.subscriptionIdSuffix?"…"+pushDiagnostics.subscriptionIdSuffix:"UNAVAILABLE")+
    "; idAvailable="+pushDiagnostics.idAvailable+
    (pushDiagnostics.error?"; error="+pushDiagnostics.error:"")+".");
   return true;
  }).catch(error=>{
   debug("OneSignal пока недоступен: "+(error.message||String(error)));
   return false;
  });
  if(subscribed)oneSignalReady.then(async ready=>{
   if(!ready)return;
   try{
    const registration=await navigator.serviceWorker.getRegistration();
    registration?.active?.postMessage({type:"VL_GET_PUSH_EVENTS"});
   }catch(error){debug("Не удалось подтвердить обработку фоновых push: "+(error.message||String(error)));}
  });
 }catch(error){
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
