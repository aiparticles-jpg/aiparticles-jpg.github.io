import { getCurrentSignalingIdentity, getPeerSignalingIdentity, isUserId } from "./local-identity.js?v=3";
import { resolveActiveInvitationGrantForUser, getContact, updateContact, savePendingSupabaseCallCancel, getPendingSupabaseCallCancel } from "./local-store.js?v=32";
import { sendSupabaseMessage, flushSupabaseOutbox } from "./supabase-client.js?v=16";
import { createPendingKeyPromotion, createHistoricalSecretRecovery } from "./supabase-key-rotation.mjs?v=2";
import { fingerprintSupabaseSharedSecret } from "./supabase-protocol.mjs?v=2";
import { createSupabaseProtocolEvent } from "./supabase-envelope-routing.mjs?v=1";
import { decideActiveIncomingHello, decideActiveReject, decideIncomingCancel, decideIncomingAnswer, decideInactiveIncomingHello, decideOutgoingHelloAttempt, decideOutgoingHelloRetry, getOutgoingHelloRetryDelay, decideAnswerSend, decideAnswerRetry, decideOutgoingReject, decideOutgoingCancel, decideIncomingSignalData, decideSharedWorkerIncomingHello, decideIncomingSecureHangup } from "./supabase-call-signal-domain.mjs?v=12";
import { processSupabaseChatInboxEvent } from "./supabase-inbox-chat-domain.mjs?v=1";
import { resolveSupabaseInboxSenderGrant } from "./supabase-inbox-grant-domain.mjs?v=1";
import { persistThenNotify } from "./supabase-conversation-events.mjs?v=1";
import { validateSupabaseProtocolPayload } from "./supabase-inbox-protocol-domain.mjs?v=2";
const bytes=b=>b instanceof Uint8Array?b:new Uint8Array(b);
const isRetryableTransportError=error=>!!error&&(error.retryable===true||["NetworkError","AbortError","TimeoutError"].includes(error.name)||(error.name==="TypeError"&&/fetch|network|load failed/i.test(error.message||""))||[408,429].includes(Number(error.status))||Number(error.status)>=500);
const b64u=b=>{let s="";for(const x of bytes(b))s+=String.fromCharCode(x);return btoa(s).replaceAll("+","-").replaceAll("/","_").replace(/=+$/g,"")};
const un64=s=>{const x=atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4));return Uint8Array.from(x,c=>c.charCodeAt(0))};


async function rotationKeyState(contact,localId,peerId){
 const slots=[["invitation_id",contact?.invitation_id],["previous_secret",contact?.previous_secret],["pending_secret",contact?.pending_secret]];
 const keys=[];
 for(const [slot,secret] of slots){
  if(typeof secret!=="string"||!secret)continue;
  try{keys.push({slot,fingerprint:await fingerprintSupabaseSharedSecret({sharedSecret:secret,senderId:localId,recipientId:peerId})});}
  catch(error){keys.push({slot,fingerprint_error:String(error?.name||"unknown")});}
 }
 return {keys,rotation_id:contact?.rotation_id||null,pending_rotation_id:contact?.pending_rotation_id||null,rotation_response_id:contact?.rotation_response_id||null,shared_secret_created_at:Number(contact?.shared_secret_created_at)||null,previous_secret_at:Number(contact?.previous_secret_at)||null,rotation_started_at:Number(contact?.rotation_started_at)||null};
}

export class SupabaseSecureSignaling {
 constructor({me,peer,verifySenderGrant,processIncomingKeyRotationInWorker,initiateKeyRotationInWorker,promotePendingKeyAfterAuthenticatedInWorker,publishMessageInWorker,isWorkerTransportActive,onSignal,onStatus,onReady,onError,onDebug,onIncoming,onPeerMessage,onCancelIncoming,onHangup,onDialing,onRejectOutgoing,onConversationEvent,onConversationEventStored,onConversationDelivery,onConversationDeliveryUpdated,onConversationSent,onConversationSentUpdated}) {
  this.me=me;this.peer=peer;this.peerName="";this.peerGrantId=null;this.role=peer?(me<peer?"A":"B"):null;
  
  this.verifySenderGrant=typeof verifySenderGrant==="function"?verifySenderGrant:null;
  this.processIncomingKeyRotationInWorker=typeof processIncomingKeyRotationInWorker==="function"?processIncomingKeyRotationInWorker:null;
  this.initiateKeyRotationInWorker=typeof initiateKeyRotationInWorker==="function"?initiateKeyRotationInWorker:null;
  this.publishMessageInWorker=typeof publishMessageInWorker==="function"?publishMessageInWorker:null;
  this.isWorkerTransportActive=typeof isWorkerTransportActive==="function"?isWorkerTransportActive:()=>false;
  this.promotePendingKeyAfterAuthenticatedInWorker=typeof promotePendingKeyAfterAuthenticatedInWorker==="function"?promotePendingKeyAfterAuthenticatedInWorker:null;
  this.onSignal=onSignal;this.onStatus=onStatus||(()=>{});this.onReady=onReady||(()=>{});this.onError=onError||(()=>{});this.onDebug=onDebug||(()=>{});this.onIncoming=onIncoming||(()=>{});this.onPeerMessage=onPeerMessage||(()=>{});this.onCancelIncoming=onCancelIncoming||(()=>{});this.onHangup=onHangup||(()=>{});this.onDialing=onDialing||(()=>{});this.onRejectOutgoing=onRejectOutgoing||(()=>{});this.onConversationEvent=onConversationEvent||(()=>{});this.onConversationEventStored=onConversationEventStored||(()=>{});this.onConversationDelivery=onConversationDelivery||(()=>{});this.onConversationDeliveryUpdated=onConversationDeliveryUpdated||(()=>{});this.onConversationSent=onConversationSent||(()=>{});this.onConversationSentUpdated=onConversationSentUpdated||(()=>{});
  this.active=false;this.sessionGeneration=0;this.identity=null;this.hello=null;this.helloEnvelope=null;this.readyNotified=false;this.answer=null;this.answerEnvelope=null;this.lastAnswerAt=0;this.session=null;this.ready=false;this.seen=new Set();this.preAnswerMessageCount=0;this.publishQueue=Promise.resolve();this.closed=false;this.helloAttempts=0;this.helloRetryTimer=null;this.answerAttempts=0;this.answerRetryTimer=null;this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;this.incomingHello=null;this.outgoingRequest=null;this.helloDirection=null;this.answeringIncoming=false;this.cancelledSids=new Set();this.acceptedSids=new Set();this.rateLimited=false;
  this.callStateHistory=[];
  this.traceCallState("constructed");
 }
 callStateSnapshot(){
  const short=value=>typeof value==="string"&&value?value.slice(0,8):null;
  const attempt=value=>value?{sid:short(value.sid),expiresAt:Number(value.expiresAt)||null}:null;
  return {active:this.active,ready:this.ready,closed:this.closed,generation:this.sessionGeneration,
   peer:short(this.peer),session:short(this.session),hello:attempt(this.hello),helloDirection:this.helloDirection,
   outgoingRequest:attempt(this.outgoingRequest),incomingSid:short(this.incomingSid),incomingHello:attempt(this.incomingHello),
   answer:attempt(this.answer),answeringIncoming:this.answeringIncoming};
 }
 traceCallState(reason){
  const entry={at:Date.now(),reason,state:this.callStateSnapshot()};
  this.callStateHistory.push(entry);if(this.callStateHistory.length>20)this.callStateHistory.shift();
  this.onDebug("[call-state] "+JSON.stringify(entry));return entry;
 }
 static validUserId(s){return isUserId(s)}
 validDecryptedPayload(type,p){
  return validateSupabaseProtocolPayload(type,p);
 }
 async verifySupabasePayload(type,payload){
   const peer=payload?.from;
   if(!isUserId(peer)||peer===this.me||payload?.to!==this.me||!this.validDecryptedPayload(type,payload))return false;
   if(this.processIncomingKeyRotationInWorker){
    const result=await this.processIncomingKeyRotationInWorker(type,payload);
    if(result){
     if(!result.ok){
      this.onDebug("[Supabase v1] SharedWorker отклонил payload: "+String(result.code||"rotation_validation_failed")+".");
      return false;
     }
     if(result.rotationResponse){
      await this.publish(peer,await this.authenticated("rotation_response",result.rotationResponse));
      this.onDebug("[e2ee] ответ на запрос ротации опубликован после обработки ключа в SharedWorker.");
     }
     return true;
    }
   }
   const grant=await this.hasCallGrant(payload);
   if(!grant.ok){
    this.onDebug("[Supabase v1] сообщение отклонено проверкой разрешения: "+JSON.stringify(grant));
    return false;
   }
   await this.processIncomingKeyRotation(peer,payload,type);
   return true;
  }

  async handleSupabaseEnvelope(record,message,contact,keySlot=null,options={}){
   const routed=createSupabaseProtocolEvent(record,message,contact,this.me);
   if(!routed)throw Error("Некорректное сообщение протокола Supabase v1.");
   const {event,route}=routed;
   const eventId=event.id;
   const payload=JSON.parse(event.message).payload;
   try{
    // Chat and receipts are independent of whichever peer currently owns the
    // single active WebRTC session. Process them through the common v1 validator.
    if(route==="chat"){
     await processSupabaseChatInboxEvent({
      event,
      localUserId:this.me,
      verifyPayload:(type,chatPayload)=>this.verifySupabasePayload(type,chatPayload),
      saveIncomingText:chatPayload=>this.recordConversationEvent("text",chatPayload,"incoming",Number(chatPayload.created_at)),
      sendDeliveryReceipt:async receipt=>{
       try{
        await this.publish(receipt.to,await this.authenticated("delivered",receipt));
        this.onDebug("[message] отправлено подтверждение доставки через Supabase v1.");
       }catch(error){
        this.onDebug("[message] не удалось отправить подтверждение доставки: "+(error.message||String(error)));
        throw error;
       }
      },
      saveDeliveryReceipt:async deliveryEvent=>{
       try{
        await persistThenNotify(
         this.onConversationDelivery,
         this.onConversationDeliveryUpdated,
         deliveryEvent,
         error=>this.onDebug("[chat-ui] статус доставки сохранён, но UI-уведомление не выполнено: "+(error.message||String(error)))
        );
       }catch(error){
        this.onDebug("[message] не удалось обновить статус доставки: "+(error.message||String(error)));
        throw error;
       }
      },
      rememberSeen:id=>this.rememberSeen(id)
     });
     if(message.type==="text")this.onDebug("[Supabase v1] получено, сохранено и подтверждено аутентифицированное сообщение.");
    }else await this.handle(event,{payloadVerified:options.preverified===true,callDecisionPersisted:options.callDecisionPersisted===true});
    if(keySlot==="pending_secret"&&!options.preverified){
     if(this.promotePendingKeyAfterAuthenticatedInWorker){
      const promoted=await this.promotePendingKeyAfterAuthenticatedInWorker(message.type,payload);
      if(promoted&&!promoted.ok)throw Error("SharedWorker не смог активировать pending_secret: "+String(promoted.code||"unknown")+".");
      if(!promoted)await this.promotePendingKeyAfterAuthenticated(contact.user_id,payload,message.type);
     }else await this.promotePendingKeyAfterAuthenticated(contact.user_id,payload,message.type);
    }
   }catch(error){this.seen.delete(eventId);throw error;}
  }

async handle(event,{payloadVerified=false,callDecisionPersisted=false}={}){
  if(!this.active){
   let q;try{q=typeof event?.data==="string"?JSON.parse(event.data):event}catch{return;}
   if(!q?.message||!q?.id||this.seen.has(q.id))return;
   const inspected=await this.inspectIncoming(q,payloadVerified,callDecisionPersisted);
   if(inspected!==false)this.rememberSeen(q.id);
   this.preAnswerMessageCount++;
   return;
  }
  const n=typeof event?.data==="string"?JSON.parse(event.data):event;
  if(!n?.message||!n?.id||this.seen.has(n.id))return;
  let eventGeneration=this.sessionGeneration;
  this.rememberSeen(n.id);
  let m;try{m=JSON.parse(n.message)}catch{return;}
  if(m.type==="data")this.onDebug("[signaling] Supabase v1 data envelope: v="+m.v+"; from="+String(m.payload?.from||"нет").slice(0,10)+"; expectedFrom="+this.peer.slice(0,10)+"; to="+String(m.payload?.to||"нет").slice(0,10)+"; expectedTo="+this.me.slice(0,10)+"; supabaseMessageId="+String(n.id).slice(0,12));
  if(m.type==="text"){if(m.v===1&&m.payload?.to===this.me)await this.inspectTextMessage(n,m);return;}
  if(m.type==="delivered"){if(m.v===1&&m.payload?.to===this.me)await this.inspectDeliveryReceipt(n,m);return;}
  if(m.v!==1||!m.payload||m.payload.from!==this.peer||m.payload.to!==this.me){
   if(m.type==="data")this.onDebug("[signaling] data отклонено до AES-GCM: неверная версия, payload, from или to.");
   return;
  }
  const p=m.payload;
  if(m.type==="cancel"){await this.processCancel(m,eventGeneration,payloadVerified,Date.now(),callDecisionPersisted);return;}
  if(!["rotation_response","reject","hello","answer","data","hangup"].includes(m.type))return;
  const sidShort=value=>typeof value==="string"?value.slice(0,8):"нет";
  if(m.type==="data"){
   this.onDebug("[signaling] получено data: sid="+sidShort(p.sid)+"; ready="+this.ready+"; session="+sidShort(this.session)+"; signal="+(p.signal?.type||"нет")+"; supabaseMessageId="+String(n.id).slice(0,12));
  }
  const verified=payloadVerified||await this.verifySupabasePayload(m.type,p);
  if(eventGeneration!==this.sessionGeneration){this.onDebug("[signaling] событие отброшено: сессия завершилась во время проверки payload.");return;}
  if(!verified){
   if(m.type==="data")this.onDebug("[signaling] data отклонено: AES-GCM/аутентификация или проверка отправителя не пройдена.");
   return;
  }
  if(m.type==="data")this.onDebug("[signaling] data: аутентификация AES-GCM успешна.");
  if(m.type==="rotation_response")return;
  if(m.type==="hangup"){
   const decision=decideIncomingSecureHangup({ready:this.ready,session:this.session,payload:p});
   if(decision.action!=="hangup"){this.onDebug("[signaling] secure hangup ignored: no matching ready session; sid="+String(p.sid).slice(0,8)+".");return;}
   this.onDebug("[signaling] authenticated secure hangup accepted; sid="+String(p.sid).slice(0,8)+".");
   await this.onHangup({sid:p.sid,peer:this.peer});
   return;
  }
  if(m.type==="data"){
   const signalDecision=decideIncomingSignalData({ready:this.ready,session:this.session,payload:p});
   if(signalDecision.action==="ignore"){
    this.onDebug("[signaling] data отброшено: "+signalDecision.reason+"; incoming="+sidShort(p.sid)+"; current="+sidShort(this.session)+".");
    return;
   }
   this.onDebug("[signaling] data принято; вызываем onSignal.");
   this.onPeerMessage(this.peer);
   if(signalDecision.action==="deliver_signal"){
    try{
     await this.onSignal(p.signal.payload);
     this.onDebug("[signaling] onSignal завершился успешно.");
    }catch(error){
     this.onDebug("[signaling] onSignal завершился ошибкой: "+(error?.message||String(error)));
     throw error;
    }
   }else this.onDebug("[signaling] data принято, но signal.type не равен signal.");
   return;
  }
  if(m.type==="reject"){
   const decision=decideActiveReject({request:this.outgoingRequest||this.hello,payload:p,now:Date.now(),helloDirection:this.helloDirection,hasOutgoingRequest:!!this.outgoingRequest,ready:this.ready});
   if(decision.action!=="accept_reject")return;
   await this.recordConversationEvent("reject",p,"incoming",Number(n.time)*1000||Date.now());
   if(eventGeneration!==this.sessionGeneration)return;
   this.onPeerMessage(this.peer);this.outgoingRequest=null;this.clearHelloRetry();this.onRejectOutgoing({peer:this.peerName||"контакт",sid:p.sid});return;
  }
  if(m.type==="hello"){
   const priorDecision=await getPendingSupabaseCallCancel(this.me,this.peer,p.sid);
   if(priorDecision&&(priorDecision.kind==="reject"||(priorDecision.kind==="cancel"&&Date.now()<=priorDecision.expiresAt))){
    this.cancelledSids.add(p.sid);
    this.onDebug("[signaling] повторный hello проигнорирован: для sid уже сохранён отказ/отмена.");
    return;
   }
   const decision=decideActiveIncomingHello({
    hello:this.hello,helloDirection:this.helloDirection,ready:this.ready,answer:this.answer,
    lastAnswerAt:this.lastAnswerAt,now:Date.now(),localUserId:this.me,peerUserId:this.peer,
    cancelledSids:this.cancelledSids,payload:p,messageTime:n.time
   });
   if(decision.resetExpiredOutgoing){
    this.onDebug("[signaling] новая входящая попытка заменяет просроченную исходящую; sid="+String(this.hello.sid).slice(0,8)+".");
    this.resetSession();eventGeneration=this.sessionGeneration;
   }
   if(decision.action==="resend_answer"){
    this.onDebug("[signaling] answer resend after repeated hello");
    try{await this.sendAnswer()}catch(err){
     this.onError(err);
     // Do not acknowledge the Inbox record when a repeated answer failed.
     // SharedWorker recovery will retry this same durable event.
     throw err;
    }
    return;
   }
   if(decision.action!=="accept_incoming")return;
   if(decision.yieldOutgoing){
    this.cancelledSids.add(this.hello.sid);this.clearHelloRetry();this.hello=null;this.helloEnvelope=null;this.helloDirection=null;this.outgoingRequest=null;
    this.onDebug("[signaling] crossed call: уступаем hello участника с меньшим ID");
   }
   const expires=decision.expiresAt;
   await this.recordConversationEvent("hello",p,"incoming",Number(n.time)*1000||Date.now());
   if(eventGeneration!==this.sessionGeneration)return;
   this.onPeerMessage(this.peer);
   this.incomingSid=p.sid;this.incomingIdentity=true;
   const pending=await getPendingSupabaseCallCancel(this.me,this.peer,p.sid);
   if(pending){
    const pendingMessage={v:1,type:"cancel",payload:{sid:p.sid,from:this.peer,to:this.me,expiresAt:pending.expiresAt}};
    await this.processCancel(pendingMessage,eventGeneration,true,pending.receivedAt);
    if(eventGeneration!==this.sessionGeneration||this.cancelledSids.has(p.sid))return;
   }
   this.hello=p;this.helloDirection="incoming";this.incomingSid=p.sid;this.incomingIdentity=true;
   const answer={sid:p.sid,from:this.me,to:this.peer,...(this.peerGrantId?{invitation_id:this.peerGrantId}:{})};
   this.answer=answer;this.answerEnvelope=null;this.activateSession(p.sid);this.onDebug("[signaling] answer prepared; sending initial response");
   try{await this.sendAnswer()}catch(err){
    this.onError(err);
    // Keep the durable Inbox cursor behind this hello until answer is sent.
    throw err;
   }
   return;
  }
  if(m.type==="answer"&&!this.ready){
   const decision=decideIncomingAnswer({hello:this.hello,helloDirection:this.helloDirection,ready:this.ready,payload:p,messageTime:n.time});
   if(decision.action!=="accept_answer"){
    if(decision.reason==="invalid_creation_time"){
     this.onDebug("[signaling] answer отброшен: сообщение создано после срока вызова или не содержит достоверного времени создания; sid="+String(p.sid).slice(0,8)+"; createdAt="+(Number.isFinite(decision.createdAt)?new Date(decision.createdAt).toISOString():"unknown")+"; expiresAt="+new Date(Number(this.hello?.expiresAt)).toISOString()+".");
    }
    return;
   }
   const answerCreatedAt=decision.createdAt;
   this.onDebug("[signaling] answer создан до истечения вызова; принимаем независимо от задержки доставки; sid="+String(p.sid).slice(0,8)+"; deliveryDelayMs="+Math.max(0,Date.now()-answerCreatedAt)+".");
   await this.recordConversationEvent("answer",p,"incoming",Number(n.time)*1000||Date.now());
   if(eventGeneration!==this.sessionGeneration)return;
   this.onPeerMessage(this.peer);
   this.activateSession(p.sid);if(!this.readyNotified){this.readyNotified=true;this.onReady();}return;
  }
 }
 async beginKeyRotation(peer,contact){
  const before=await rotationKeyState(contact,this.me,peer);
  if(contact.rotation_id&&contact.rotation_private_key){this.onDebug("[e2ee] ROTATION BEGIN REUSED: peer="+peer.slice(0,8)+"; state="+JSON.stringify(before)+".");return contact;}
  if(contact.pending_secret||contact.previous_secret){this.onDebug("[e2ee] ROTATION BEGIN BLOCKED: peer="+peer.slice(0,8)+"; reason="+(contact.pending_secret?"pending_secret_exists":"previous_secret_exists")+"; state="+JSON.stringify(before)+".");return contact;}
  const pair=await crypto.subtle.generateKey({name:"RSA-OAEP",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["encrypt","decrypt"]);
  const pub=await crypto.subtle.exportKey("spki",pair.publicKey),priv=await crypto.subtle.exportKey("pkcs8",pair.privateKey);
  const privateKey=await crypto.subtle.importKey("pkcs8",priv,{name:"RSA-OAEP",hash:"SHA-256"},false,["decrypt"]);
  new Uint8Array(priv).fill(0);
  const rotationId=crypto.randomUUID();
  const updated=await updateContact(peer,{rotation_id:rotationId,rotation_public_key:b64u(pub),rotation_private_key:privateKey,rotation_started_at:Date.now()});
  this.onDebug("[e2ee] ROTATION INITIATED: peer="+peer.slice(0,8)+"; rotation_id="+rotationId+"; state_before="+JSON.stringify(before)+"; state_after="+JSON.stringify(await rotationKeyState(updated,this.me,peer))+".");
  return updated;
 }
 async authenticated(type,payload){
  if(this.publishMessageInWorker&&this.isWorkerTransportActive())return {type,...payload};
  const peer=payload?.to||this.peer;
  const contact=await getContact(peer);
  if(!contact?.invitation_id)throw Error("Не найден общий ключ контакта. Попросите собеседника повторно обменяться приглашениями.");
  let current=contact;
  if(type!=="rotation_response"&&!current.rotation_id&&!current.pending_secret&&!current.previous_secret&&Date.now()-(Number(current.shared_secret_created_at)||Date.now())>=24*60*60*1000){
   if(this.initiateKeyRotationInWorker){
    const initiated=await this.initiateKeyRotationInWorker(peer);
    if(initiated){
     if(!initiated.ok)throw Error("SharedWorker не смог инициировать ротацию ключа: "+String(initiated.code||"unknown")+".");
     current={...current,rotation_id:initiated.rotation?.rotation_id||null,rotation_public_key:initiated.rotation?.public_key||null};
    }else current=await this.beginKeyRotation(peer,current)||current;
   }else current=await this.beginKeyRotation(peer,current)||current;
  }
  const body={...payload};
  delete body.from;delete body.to;
  const grantId=body.grant_id||body.invitation_id||current.grant_id||current.invitation_id;
  delete body.invitation_id;
  if(typeof grantId==="string"&&grantId)body.grant_id=grantId;
  if(type!=="rotation_response"&&current.rotation_id&&current.rotation_public_key){
   body.rotation_request={rotation_id:current.rotation_id,public_key:current.rotation_public_key};
  }
  return {type,...body};
 }
 async sendHistoricalKeyRecovery(to,contact){
  if(typeof contact.previous_secret!=="string"||!contact.previous_secret)return false;
  const fingerprint=await fingerprintSupabaseSharedSecret({sharedSecret:contact.previous_secret,senderId:this.me,recipientId:to});
  if(contact.previous_secret_recovery_sent_fingerprint===fingerprint)return false;
  const recoveryId=crypto.randomUUID();
  const payload={from:this.me,to,recovery_id:recoveryId,shared_secret:contact.previous_secret,fingerprint,created_at:Date.now()};
  const envelope=await this.authenticated("key_recovery",payload);
  const result=await this.publish(to,envelope);
  await updateContact(to,{previous_secret_recovery_sent_fingerprint:fingerprint,previous_secret_recovery_sent_at:Date.now()});
  for(const item of result.outgoingDiagnostics||[]){
   this.onDebug("[e2ee] OUTGOING KEY INVENTORY: peer="+to.slice(0,8)+"; type=key_recovery; seq="+String(item.sequence)+"; used_key_slot="+String(item.keySlot||"unknown")+"; used_key_fingerprint="+String(item.keyFingerprint||"unknown")+"; keys="+JSON.stringify(item.keyInventory||[])+"; reused_envelope="+!!item.reusedEnvelope+"; encrypted_with_current_key=true.");
  }
  this.onDebug("[e2ee] HISTORICAL KEY RECOVERY SENT: peer="+to.slice(0,8)+"; fingerprint="+fingerprint+"; seq="+result.sequence+"; encrypted_with_current_key=true.");
  return true;
 }
 async publish(to,message,{shouldContinue=null}={}){
  const canContinue=()=>!shouldContinue||shouldContinue();
  const contact=await getContact(to);
  if(!canContinue())return {cancelled:true};
  if(!contact)throw Error("Контакт не найден в локальном списке.");
  if(!contact.user_id||(!contact.supabase_invitation_redeemed_at&&!contact.supabase_contact_accepted_at)){
   throw Error("Контакт ещё не подключён к Supabase. Дождитесь подтверждения приглашения.");
  }
  if(!message||typeof message.type!=="string")throw Error("Некорректное сообщение Supabase.");
  if(!canContinue())return {cancelled:true};
  let result,workerTransport=false;
  try{
   if(this.publishMessageInWorker){
    workerTransport=true;
    result=await this.publishMessageInWorker(to,message);
    if(!result)workerTransport=false;
   }
   if(!workerTransport){
    const fallbackMessage=await this.authenticated(message.type,message);
    const body={...fallbackMessage};delete body.type;delete body.from;delete body.to;
    if(message.type!=="key_recovery"&&contact.previous_secret&&canContinue()){
     try{await this.sendHistoricalKeyRecovery(to,contact);}
     catch(error){this.onDebug("[e2ee] HISTORICAL KEY RECOVERY SEND FAILED: peer="+to.slice(0,8)+"; "+(error.message||String(error))+".");}
    }
    result=await sendSupabaseMessage({contact,type:message.type,body});
   }
  }catch(error){
   if(!isRetryableTransportError(error))throw error;
   // Retry the same durable outbox reservation; its dedupe key prevents a second sequence.
   let recovered=false,lastError=error;
   for(const delay of [500,1500,3000]){
    await new Promise(resolve=>setTimeout(resolve,delay));
    try{
     if(workerTransport){
      const retried=await this.publishMessageInWorker(to,message);
      if(retried&&String(retried.sequence)===String(error.queuedSequence)){recovered=true;result={...retried,recoveredFromOutbox:true};break;}
     }else{
      const flushed=await flushSupabaseOutbox({contact});
      if((flushed.encrypted||[]).some(item=>String(item.sequence)===String(error.queuedSequence))){recovered=true;result={sequence:error.queuedSequence,outgoingDiagnostics:[],envelopeVersion:1,recoveredFromOutbox:true};break;}
     }
    }catch(retryError){lastError=retryError;if(!isRetryableTransportError(retryError))break;}
   }
   if(!recovered)throw lastError;
   this.onDebug("[Supabase outbox] сообщение восстановлено повторной отправкой сохранённого шифротекста; новая запись не создавалась.");
  }
  for(const item of result.outgoingDiagnostics||[]){
   this.onDebug("[e2ee] OUTGOING KEY INVENTORY: peer="+to.slice(0,8)+"; type="+message.type+"; seq="+String(item.sequence)+"; used_key_slot="+String(item.keySlot||"unknown")+"; used_key_fingerprint="+String(item.keyFingerprint||"unknown")+"; keys="+JSON.stringify(item.keyInventory||[])+"; reused_envelope="+!!item.reusedEnvelope+".");
  }
  this.onDebug("[Supabase v1] отправлено "+message.type+" контакту «"+(contact.name||to.slice(0,10))+"»; seq="+result.sequence+"; envelope_v="+(result.envelopeVersion||"existing-outbox")+"; key_fingerprint="+(result.keyFingerprint||"неизвестен")+".");
  return result;
 }
 async subscribe(){
  if(this.closed)throw Error("Подписка Supabase закрыта.");
  if(!crypto?.subtle||!window.isSecureContext)throw Error("Для защищённого соединения нужен браузер с Web Crypto и HTTPS.");
  this.identity=await getCurrentSignalingIdentity();
  if(this.identity.user_id!==this.me)throw Error("Локальная идентичность изменилась. Перезапустите приложение.");
  this.onDebug("[Supabase v1] локальная идентичность проверена; входящие события принимает общий inbox.");
  return true;
 }
 async start(){
  const generation=this.sessionGeneration,peer=this.peer;
  if(!isUserId(this.me)||!isUserId(peer)||this.me===peer)throw Error("Выберите сохранённый контакт.");
  await this.subscribe();
  if(generation!==this.sessionGeneration||this.closed||this.peer!==peer)return false;
  const peerContact=await getPeerSignalingIdentity(peer);
  if(generation!==this.sessionGeneration||this.closed||this.peer!==peer)return false;
  this.peerName=peerContact.name;
  this.peerGrantId=peerContact.grant_id||peerContact.invitation_id;
  this.active=true;this.traceCallState("start:subscription-active");
  if(this.answeringIncoming&&this.helloDirection==="incoming"&&this.hello&&!this.answer){
   const p=this.hello;
   this.answer={sid:p.sid,from:this.me,to:this.peer,...(this.peerGrantId?{invitation_id:this.peerGrantId}:{})};
   this.answerEnvelope=null;
   this.activateSession(p.sid);
   this.onDebug("[Supabase v1] принятое входящее hello восстановлено; отправляем answer.");
   try{await this.sendAnswer()}catch(error){this.onError(error);if(error.retryable)this.scheduleAnswerRetry(5000);}
  }
  if(!this.answeringIncoming&&!this.hello){
   try{await this.sendHello()}catch(error){this.onError(error);if(error.retryable)this.scheduleHelloRetry(5000);}
  }
  if(generation!==this.sessionGeneration||this.closed||this.peer!==peer)return false;
  this.answeringIncoming=false;
  return true;
 }
 setPeer(peer){
  if(peer!==""&&(!isUserId(peer)||peer===this.me))throw Error("Выберите корректный локальный контакт.");
  if(peer===this.peer)return;
  if(this.active)throw Error("Нельзя менять контакт во время активного вызова.");
  this.resetSession();this.peer=peer;this.peerName="";this.peerGrantId=null;this.role=peer?(this.me<peer?"A":"B"):null;this.traceCallState("set-peer");
 }
 acceptIncoming(){
  const sid=this.incomingSid;
  if(sid){this.acceptedSids.add(sid);if(this.acceptedSids.size>100)this.acceptedSids.delete(this.acceptedSids.values().next().value);}
  this.answeringIncoming=true;
  if(this.incomingHello&&this.incomingHello.sid===sid){this.hello=this.incomingHello;this.helloDirection="incoming";}
  this.incomingHello=null;this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;this.traceCallState("accept-incoming:transferred-to-answering");
 }
 dismissIncoming(){
  if(this.incomingEventId)this.rememberSeen(this.incomingEventId);
  this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;this.incomingHello=null;this.traceCallState("dismiss-incoming");
 }
 async acceptHistoricalKeyRecovery(peer,payload){
  const uuid=value=>typeof value==="string"&&/^[0-9a-f-]{36}$/i.test(value);
  const secretValid=typeof payload?.shared_secret==="string"&&/^[A-Za-z0-9_-]{43}$/.test(payload.shared_secret);
  const timestamp=Number(payload?.created_at);
  const checks={
   payload_object:!!payload&&typeof payload==="object"&&!Array.isArray(payload),
   recovery_id_valid:uuid(payload?.recovery_id),
   shared_secret_format_valid:secretValid,
   fingerprint_format_valid:typeof payload?.fingerprint==="string"&&/^[0-9a-f]{16}$/.test(payload.fingerprint),
   created_at_valid:Number.isSafeInteger(timestamp)&&timestamp>=0&&timestamp<=Date.now()+300000,
   sender_matches:payload?.from===peer,
   recipient_matches:payload?.to===this.me,
   rotation_request_valid:!payload?.rotation_request||
    (uuid(payload.rotation_request.rotation_id)&&typeof payload.rotation_request.public_key==="string"&&payload.rotation_request.public_key.length<=1000)
  };
  const failedChecks=Object.keys(checks).filter(key=>!checks[key]);
  if(failedChecks.length||!this.validDecryptedPayload("key_recovery",payload)){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+String(peer).slice(0,8)+
    "; reason=invalid_payload; failed_checks="+JSON.stringify(failedChecks.length?failedChecks:["protocol_validator"])+
    "; metadata="+JSON.stringify({
     recovery_id_type:typeof payload?.recovery_id,
     shared_secret_length:typeof payload?.shared_secret==="string"?payload.shared_secret.length:null,
     fingerprint_length:typeof payload?.fingerprint==="string"?payload.fingerprint.length:null,
     created_at_type:typeof payload?.created_at,
     created_at_safe_integer:Number.isSafeInteger(timestamp)
    })+".");
   return false;
  }
  const grant=await this.hasCallGrant(payload);
  if(!grant.ok){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+peer.slice(0,8)+"; reason=grant_rejected; grant="+grant.code+".");
   return false;
  }
  let expected;
  try{
   expected=await fingerprintSupabaseSharedSecret({sharedSecret:payload.shared_secret,senderId:peer,recipientId:this.me});
  }catch(error){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+peer.slice(0,8)+
    "; reason=fingerprint_calculation_failed; error_name="+String(error?.name||"unknown")+".");
   return false;
  }
  if(expected!==payload.fingerprint){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+peer.slice(0,8)+"; reason=fingerprint_mismatch; received="+payload.fingerprint+"; calculated="+expected+".");
   return false;
  }
  const contact=await getContact(peer);
  if(!contact){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+peer.slice(0,8)+"; reason=contact_not_found.");
   return false;
  }
  const alreadyPresent=payload.shared_secret===contact.invitation_id||
   payload.shared_secret===contact.previous_secret||
   payload.shared_secret===contact.pending_secret||
   (Array.isArray(contact.historical_secrets)&&contact.historical_secrets.some(item=>item?.secret===payload.shared_secret));
  if(alreadyPresent){
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY ALREADY PRESENT: peer="+peer.slice(0,8)+"; fingerprint="+expected+".");
   return true;
  }
  const patch=createHistoricalSecretRecovery(contact,{
   secret:payload.shared_secret,fingerprint:expected,recoveryId:payload.recovery_id,now:timestamp
  });
  if(!patch){
   const history=Array.isArray(contact.historical_secrets)?contact.historical_secrets:[];
   const duplicateRecoveryId=history.some(item=>item?.recovery_id===payload.recovery_id);
   this.onDebug("[e2ee] HISTORICAL KEY RECOVERY REJECTED: peer="+peer.slice(0,8)+
    "; reason=historical_store_rejected; duplicate_recovery_id="+duplicateRecoveryId+
    "; historical_key_count="+history.length+"; active_key_unchanged=true.");
   return false;
  }
  await updateContact(peer,patch);
  this.onDebug("[e2ee] HISTORICAL KEY RECOVERY ACCEPTED: peer="+peer.slice(0,8)+"; fingerprint="+expected+"; historical_key_count="+patch.historical_secrets.length+"; active_key_unchanged=true.");
  return true;
 }
 async promotePendingKeyAfterAuthenticated(peer,payload,type){
  if(!this.validDecryptedPayload(type,payload))return false;
  const grant=await this.hasCallGrant(payload);
  if(!grant.ok){
   this.onDebug("[e2ee] pending_secret не активирован: сообщение не прошло проверку разрешения; code="+grant.code+".");
   return false;
  }
  const contact=await getContact(peer);
  const before=await rotationKeyState(contact,this.me,peer);
  const patch=createPendingKeyPromotion(contact);
  if(!patch){
   this.onDebug("[e2ee] ROTATION PROMOTION SKIPPED: peer="+peer.slice(0,8)+"; type="+type+"; state="+JSON.stringify(before)+".");
   return false;
  }
  const promotedFingerprint=await fingerprintSupabaseSharedSecret({sharedSecret:patch.invitation_id,senderId:this.me,recipientId:peer});
  await updateContact(peer,patch);
  const after=await rotationKeyState(await getContact(peer),this.me,peer);
  this.onDebug("[e2ee] ROTATION PROMOTED: peer="+peer.slice(0,8)+"; type="+type+"; new_current_fingerprint="+promotedFingerprint+"; state_before="+JSON.stringify(before)+"; state_after="+JSON.stringify(after)+".");
  this.onDebug("[e2ee] получено аутентифицированное сообщение с pending_secret; новый ключ активирован, старый сохранён для чтения прежних сообщений.");
  return true;
 }
 async processIncomingKeyRotation(peer,payload,type){
  const request=payload?.rotation_request;
  if(request){
   let contact=await getContact(peer);if(!contact)return;
   this.onDebug("[e2ee] ROTATION REQUEST RECEIVED: peer="+peer.slice(0,8)+"; rotation_id="+request.rotation_id+"; state_before="+JSON.stringify(await rotationKeyState(contact,this.me,peer))+".");
   if(contact.rotation_id&&contact.rotation_private_key){
    if(this.me<peer)return;
    await updateContact(peer,{rotation_id:null,rotation_public_key:null,rotation_private_key:null,rotation_started_at:null});
    contact=await getContact(peer);
   }
   if(contact.pending_secret&&contact.pending_rotation_id!==request.rotation_id){this.onDebug("[e2ee] ROTATION REQUEST REJECTED: peer="+peer.slice(0,8)+"; incoming_rotation_id="+request.rotation_id+"; existing_pending_rotation_id="+String(contact.pending_rotation_id||"none")+"; state="+JSON.stringify(await rotationKeyState(contact,this.me,peer))+".");return;}
   let encryptedKey=contact.rotation_response_id===request.rotation_id?contact.rotation_response_ciphertext:null;
   if(typeof encryptedKey!=="string"){
    try{
     const publicKey=await crypto.subtle.importKey("spki",un64(request.public_key),{name:"RSA-OAEP",hash:"SHA-256"},false,["encrypt"]);
     const next=crypto.getRandomValues(new Uint8Array(32));
     encryptedKey=b64u(await crypto.subtle.encrypt({name:"RSA-OAEP"},publicKey,next));
     const pendingSecret=b64u(next);
     await updateContact(peer,{pending_secret:pendingSecret,pending_rotation_id:request.rotation_id,rotation_response_id:request.rotation_id,rotation_response_ciphertext:encryptedKey});
     next.fill(0);
     this.onDebug("[e2ee] ROTATION PENDING KEY CREATED: peer="+peer.slice(0,8)+"; rotation_id="+request.rotation_id+"; pending_fingerprint="+await fingerprintSupabaseSharedSecret({sharedSecret:pendingSecret,senderId:this.me,recipientId:peer})+"; state="+JSON.stringify(await rotationKeyState(await getContact(peer),this.me,peer))+".");
    }catch(error){this.onDebug("[e2ee] запрос ротации отклонён: "+(error.message||String(error)));return;}
   }
   await this.publish(peer,await this.authenticated("rotation_response",{from:this.me,to:peer,rotation_id:request.rotation_id,encrypted_key:encryptedKey}));
   this.onDebug("[e2ee] ROTATION RESPONSE SENT: peer="+peer.slice(0,8)+"; rotation_id="+request.rotation_id+"; state="+JSON.stringify(await rotationKeyState(await getContact(peer),this.me,peer))+".");
   this.onDebug("[e2ee] ответ с новым симметричным ключом отправлен через Supabase v1.");
  }
  if(type==="rotation_response"){
   const contact=await getContact(peer);
   if(!contact?.rotation_private_key||contact.rotation_id!==payload.rotation_id)return;
   try{
    const raw=new Uint8Array(await crypto.subtle.decrypt({name:"RSA-OAEP"},contact.rotation_private_key,un64(payload.encrypted_key)));
    if(raw.length!==32)throw Error("Некорректная длина нового ключа.");
    const next=b64u(raw);raw.fill(0);
    const before=await rotationKeyState(contact,this.me,peer);
    const nextFingerprint=await fingerprintSupabaseSharedSecret({sharedSecret:next,senderId:this.me,recipientId:peer});
    await updateContact(peer,{previous_secret:contact.invitation_id,previous_secret_at:Date.now(),invitation_id:next,shared_secret_created_at:Date.now(),rotation_id:null,rotation_public_key:null,rotation_private_key:null,rotation_started_at:null});
    const after=await rotationKeyState(await getContact(peer),this.me,peer);
    this.onDebug("[e2ee] ROTATION RESPONSE APPLIED: peer="+peer.slice(0,8)+"; rotation_id="+payload.rotation_id+"; new_current_fingerprint="+nextFingerprint+"; state_before="+JSON.stringify(before)+"; state_after="+JSON.stringify(after)+".");
    this.onDebug("[e2ee] новый ключ получен; исходящие сообщения переключены на него, старый ключ оставлен для приёма.");
   }catch(error){this.onDebug("[e2ee] не удалось обработать ответ ротации: "+(error.message||String(error)));}
  }
 }
 async recordConversationEvent(type,payload,direction,createdAt=Date.now(),deliveryStatus="sent"){
  const contactUserId=direction==="incoming"?payload.from:payload.to;
  if(!isUserId(contactUserId))return false;
  const id=type==="text"?payload.message_id:String(payload.sid||"")+":"+type+":"+direction;
  try{
   const event={id,contact_user_id:contactUserId,type,direction,text:type==="text"?payload.text:"",created_at:new Date(Number(createdAt)||Date.now()).toISOString(),...(type==="text"&&direction==="outgoing"?{delivery_status:deliveryStatus}:{})};
   await persistThenNotify(
    this.onConversationEvent,
    this.onConversationEventStored,
    event,
    error=>this.onDebug("[chat-ui] событие сохранено, но UI-уведомление не выполнено: "+(error.message||String(error)))
   );
   return true;
  }catch(error){this.onError(error);return false;}
 }
 async inspectTextMessage(n,m){
  const p=m?.payload;
  if(m?.v!==1||m?.type!=="text"||!p||p.to!==this.me||!isUserId(p.from)||p.from===this.me){
   throw Error("Входящее text отклонено: неверная версия, тип, адресат или идентификатор отправителя.");
  }
  let valid=false;
  try{valid=await this.verifySupabasePayload("text",p)}
  catch(error){this.onDebug("[message] ошибка проверки текста: "+(error.message||String(error)));throw error;}
  if(!valid)throw Error("Входящее text не прошло проверку payload или разрешения контакта; recipient cursor не продвинут.");
  const saved=await this.recordConversationEvent("text",p,"incoming",Number(p.created_at));
  if(!saved)throw Error("Входящее text проверено, но не удалось сохранить его в локальную историю; подтверждение доставки не отправлено.");
  try{
   const receipt={message_id:p.message_id,from:this.me,to:p.from,created_at:Date.now()};
   await this.publish(p.from,await this.authenticated("delivered",receipt));
   this.onDebug("[message] отправлено подтверждение доставки через Supabase v1.");
  }catch(error){this.onDebug("[message] не удалось отправить подтверждение доставки: "+(error.message||String(error)));}
  if(n?.id)this.rememberSeen(n.id);
  this.onDebug("[Supabase v1] получено, сохранено и подтверждено аутентифицированное сообщение.");
 }
 async inspectDeliveryReceipt(n,m){
  const p=m?.payload;
  if(m?.v!==1||m?.type!=="delivered"||!p||p.to!==this.me||!isUserId(p.from)||p.from===this.me){
   throw Error("Подтверждение доставки отклонено: некорректный payload или адресат.");
  }
  let valid=false;
  try{valid=await this.verifySupabasePayload("delivered",p)}
  catch(error){this.onDebug("[message] ошибка проверки подтверждения доставки: "+(error.message||String(error)));throw error;}
  if(!valid)throw Error("Подтверждение доставки не прошло проверку payload или разрешения контакта; recipient cursor не продвинут.");
  const deliveryEvent={contact_user_id:p.from,message_id:p.message_id,delivered_at:new Date(Number(p.created_at)||Date.now()).toISOString()};
  try{
   await persistThenNotify(
    this.onConversationDelivery,
    this.onConversationDeliveryUpdated,
    deliveryEvent,
    error=>this.onDebug("[chat-ui] статус доставки сохранён, но UI-уведомление не выполнено: "+(error.message||String(error)))
   );
  }catch(error){this.onDebug("[message] не удалось обновить статус доставки: "+(error.message||String(error)));throw error;}
  if(n?.id)this.rememberSeen(n.id);
 }
 async sendText(to,text){
  if(this.closed)throw Error("Защищённая подписка ещё не готова.");
  if(!isUserId(to)||to===this.me)throw Error("Выберите сохранённый контакт.");
  const body=String(text||"").trim();if(!body||body.length>2000)throw Error("Сообщение должно содержать от 1 до 2000 символов.");
  const contact=await getContact(to);
  if(!contact)throw Error("Выберите сохранённый контакт.");
  if(!contact.user_id||(!contact.supabase_invitation_redeemed_at&&!contact.supabase_contact_accepted_at))throw Error("Контакт ещё не подтвердил связь через Supabase.");
  if(!this.identity)await this.subscribe();
  const createdAt=Date.now(),payload={message_id:crypto.randomUUID(),from:this.me,to,created_at:createdAt,text:body};
  const saved=await this.recordConversationEvent("text",payload,"outgoing",createdAt,"sending");
  if(!saved)throw Error("Не удалось сохранить сообщение на устройстве.");
  await this.publish(to,await this.authenticated("text",payload));
  const sentEvent={contact_user_id:to,message_id:payload.message_id};
  try{
   await persistThenNotify(
    this.onConversationSent,
    this.onConversationSentUpdated,
    sentEvent,
    error=>this.onDebug("[chat-ui] статус отправки сохранён, но UI-уведомление не выполнено: "+(error.message||String(error)))
   );
  }catch(error){this.onError(error);this.onDebug("[message] сообщение отправлено, но локальный статус не удалось обновить: "+(error.message||String(error)));}
  return payload;
 }
 async inspectIncoming(n,payloadVerified=false,callDecisionPersisted=false){
  if(!n?.message||!n?.id)return true;
  let generation=this.sessionGeneration;
  let m;try{m=JSON.parse(n.message)}catch{return true;}
  if(m.v!==1||!m.payload||typeof m.type!=="string")return true;
  const p=m.payload;
  if(m.type==="text"){await this.inspectTextMessage(n,m);return true;}
  if(m.type==="delivered"){await this.inspectDeliveryReceipt(n,m);return true;}
  if(!isUserId(p.from)||p.from===this.me||p.to!==this.me)return true;
  let peerContact;
  try{peerContact=await getPeerSignalingIdentity(p.from)}catch(error){this.onDebug("[incoming] контакт не найден: "+(error.message||String(error)));return true;}
  if(generation!==this.sessionGeneration||this.closed)return false;
  if(m.type==="cancel"){
   this.peer=p.from;this.peerName=peerContact.name;this.peerGrantId=peerContact.grant_id||peerContact.invitation_id;this.role=this.me<p.from?"A":"B";
   await this.processCancel(m,generation,payloadVerified,Date.now(),callDecisionPersisted);
   if(generation!==this.sessionGeneration||this.closed)return false;
   return true;
  }
  if(m.type==="rotation_response"){
   this.peer=p.from;this.peerName=peerContact.name;this.peerGrantId=peerContact.grant_id||peerContact.invitation_id;this.role=this.me<p.from?"A":"B";
   if(!payloadVerified)await this.verifySupabasePayload(m.type,p);
   if(generation!==this.sessionGeneration||this.closed)return false;
   return true;
  }
  if(m.type==="hangup"){
   this.peer=p.from;this.peerName=peerContact.name;this.peerGrantId=peerContact.grant_id||peerContact.invitation_id;this.role=this.me<p.from?"A":"B";
   const verified=payloadVerified||await this.verifySupabasePayload("hangup",p);
   if(generation!==this.sessionGeneration||this.closed)return false;
   if(!verified)return true;
   const decision=decideIncomingSecureHangup({ready:this.ready,session:this.session,payload:p});
   if(decision.action!=="hangup"){this.onDebug("[incoming] secure hangup ignored: no matching ready session; sid="+String(p.sid).slice(0,8)+".");return true;}
   this.onDebug("[incoming] authenticated secure hangup accepted; sid="+String(p.sid).slice(0,8)+".");
   await this.onHangup({sid:p.sid,peer:this.peer});
   return true;
  }
  if(m.type!=="hello")return true;
  this.traceCallState("incoming-hello:before-authentication");
  this.onDebug("[incoming] hello guard snapshot="+JSON.stringify(this.callStateSnapshot())+"; history="+JSON.stringify(this.callStateHistory.slice(-8))+".");
  this.peer=p.from;this.peerName=peerContact.name;this.peerGrantId=peerContact.grant_id||peerContact.invitation_id;this.role=this.me<p.from?"A":"B";
  const verified=payloadVerified||await this.verifySupabasePayload(m.type,p);
  if(generation!==this.sessionGeneration||this.closed)return false;
  if(!verified){this.onDebug("[incoming] hello ignored: authentication failed.");return true;}
  const priorDecision=await getPendingSupabaseCallCancel(this.me,this.peer,p.sid);
  if(priorDecision&&priorDecision.kind==="reject"){
   this.cancelledSids.add(p.sid);
   this.onDebug("[incoming] повторный hello проигнорирован: ранее отклонённый вызов.");
   return true;
  }
  const incomingDecision=decideSharedWorkerIncomingHello({
   transportActive:this.active,ready:this.ready,incomingSid:this.incomingSid,
   hello:this.hello,helloDirection:this.helloDirection,outgoingRequest:this.outgoingRequest,
   answer:this.answer,lastAnswerAt:this.lastAnswerAt,now:Date.now(),
   localUserId:this.me,peerUserId:this.peer,cancelledSids:this.cancelledSids,
   payload:p,messageTime:n.time
  });
  this.onDebug("[incoming] hello arbitration="+JSON.stringify(incomingDecision)+"; state="+JSON.stringify(this.callStateSnapshot())+".");
  if(incomingDecision.resetExpiredOutgoing){
   this.onDebug("[incoming] replacing expired outgoing attempt: sid="+String(this.hello?.sid||this.outgoingRequest?.sid||"").slice(0,8)+".");
   this.resetSession();generation=this.sessionGeneration;
  }
  if(incomingDecision.action==="resend_answer"){
   this.onDebug("[incoming] repeated hello: resend existing answer.");
   try{await this.sendAnswer()}catch(error){this.onError(error);throw error;}
   return true;
  }
  if(incomingDecision.action!=="accept_incoming"){
   this.onDebug("[incoming] hello ignored by arbitration: reason="+String(incomingDecision.reason||"active_call_or_invalid_attempt")+".");
   return true;
  }
  if(incomingDecision.yieldOutgoing){
   const outgoingSid=this.hello?.sid||this.outgoingRequest?.sid;
   if(outgoingSid)this.cancelledSids.add(outgoingSid);
   this.clearHelloRetry();this.hello=null;this.helloEnvelope=null;this.helloDirection=null;this.outgoingRequest=null;
   this.traceCallState("incoming-hello:yield-outgoing");
  }
  const expiresAt=incomingDecision.expiresAt;
  const saved=await this.recordConversationEvent("hello",p,"incoming",Number(n.time)*1000||Date.now());
  if(generation!==this.sessionGeneration||this.closed)return false;
  if(!saved)throw Error("Не удалось сохранить входящий hello в локальную историю.");
  if(n?.id)this.rememberSeen(n.id);
  this.onPeerMessage(p.from);this.incomingSid=p.sid;this.incomingEventId=n.id;this.incomingIdentity=true;this.incomingHello=p;this.traceCallState("incoming-hello:accepted");
  const pending=await getPendingSupabaseCallCancel(this.me,this.peer,p.sid);
  if(pending){
   const pendingMessage={v:1,type:"cancel",payload:{sid:p.sid,from:this.peer,to:this.me,expiresAt:pending.expiresAt}};
   await this.processCancel(pendingMessage,generation,true,pending.receivedAt,true);
   if(generation!==this.sessionGeneration||this.closed)return false;
   if(this.cancelledSids.has(p.sid))return true;
  }
  this.onDebug("[incoming] Supabase hello принят: peer="+p.from.slice(0,10)+"; name="+(this.peerName||"контакт")+"; sid="+p.sid.slice(0,8)+".");
  this.onIncoming({peer:this.peerName||"контакт",peerId:this.peer,sid:p.sid,expiresAt,receivedAt:performance.now()});
  return true;
 }
 async processCancel(m,expectedGeneration=null,payloadVerified=false,receivedAt=Date.now(),callDecisionPersisted=false){
  const p=m?.payload;if(m?.v!==1||!p||p.from!==this.peer||p.to!==this.me)return;
  if(!payloadVerified&&!await this.verifySupabasePayload("cancel",p))return false;
  if(expectedGeneration!==null&&expectedGeneration!==this.sessionGeneration)return true;
  const decision=decideIncomingCancel({
   payload:p,now:Number(receivedAt),acceptedSids:this.acceptedSids,cancelledSids:this.cancelledSids,incomingIdentity:this.incomingIdentity,
   incomingSid:this.incomingSid,hello:this.hello,ready:this.ready
  });
  if(decision.action==="ignore")return true;
  this.onPeerMessage(this.peer);
  if(!callDecisionPersisted&&(decision.action==="hold_pending"||decision.action==="cancel")){
   // Keep a short-lived durable tombstone: sender may retry hello with a new
   // sender sequence after this page has been restarted.
   await savePendingSupabaseCallCancel({userId:this.me,peerId:this.peer,sid:p.sid,expiresAt:p.expiresAt,receivedAt:Number(receivedAt)});
  }
  if(decision.action==="hold_pending"){
   this.onDebug("[Supabase v1] отмена входящего вызова сохранена до получения hello: sid="+p.sid.slice(0,8)+".");
   return true;
  }
  this.cancelledSids.add(p.sid);if(this.cancelledSids.size>100)this.cancelledSids.delete(this.cancelledSids.values().next().value);
  if(decision.notifyIncoming){
   this.onDebug("[Supabase v1] получена аутентифицированная отмена входящего вызова до ответа.");
   this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;this.traceCallState("process-cancel:incoming-cleared");this.onCancelIncoming({peer:this.peerName||"контакт",sid:p.sid});
  }
  return true;
 }
 rememberSeen(id){if(!id)return;this.seen.add(id);if(this.seen.size>600)this.seen.delete(this.seen.values().next().value);}
 resetSession(){
  this.sessionGeneration++;
  this.active=false;this.answeringIncoming=false;this.clearHelloRetry();this.clearAnswerRetry();
  this.hello=null;this.helloEnvelope=null;this.helloDirection=null;this.readyNotified=false;this.answer=null;this.answerEnvelope=null;this.lastAnswerAt=0;this.session=null;this.ready=false;this.incomingHello=null;
  this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;this.outgoingRequest=null;this.helloAttempts=0;this.answerAttempts=0;this.traceCallState("reset-session");
 }
 async rejectIncoming(){
  const decision=decideOutgoingReject({closed:this.closed,sid:this.incomingSid,peer:this.peer});
  if(decision.action!=="send")return false;
  const generation=this.sessionGeneration,sid=decision.sid;
  const payload={sid,from:this.me,to:this.peer,...(this.peerGrantId?{invitation_id:this.peerGrantId}:{}),expiresAt:Date.now()+15000};
  const envelope=await this.authenticated("reject",payload);
  if(generation!==this.sessionGeneration||this.closed||this.incomingSid!==sid)return false;
  await this.publish(this.peer,envelope);
  await savePendingSupabaseCallCancel({userId:this.me,peerId:this.peer,sid,expiresAt:payload.expiresAt,receivedAt:Date.now(),kind:"reject"});
  await this.recordConversationEvent("reject",payload,"outgoing",Date.now());
  if(generation!==this.sessionGeneration||this.closed||this.incomingSid!==sid)return false;
  this.acceptedSids.add(sid);this.incomingSid=null;this.incomingEventId=null;this.incomingIdentity=null;
  this.onDebug("[Supabase v1] аутентифицированный отказ от входящего вызова отправлен.");return true;
 }
 async cancelCall(){
  const request=this.outgoingRequest||this.hello;
  const decision=decideOutgoingCancel({closed:this.closed,request,role:this.role});
  if(decision.action!=="send")return false;
  const generation=this.sessionGeneration,sid=decision.sid;
  const payload={sid,from:this.me,to:this.peer,...(this.peerGrantId?{invitation_id:this.peerGrantId}:{}),expiresAt:Date.now()+15000};
  const envelope=await this.authenticated("cancel",payload);
  if(generation!==this.sessionGeneration||this.closed||(this.outgoingRequest||this.hello)?.sid!==sid)return false;
  await this.publish(this.peer,envelope);
  if(generation!==this.sessionGeneration||this.closed)return false;
  if(this.outgoingRequest?.sid===sid)this.outgoingRequest=null;
  this.onDebug("[Supabase v1] аутентифицированная отмена вызова отправлена.");return true;
 }
 async sendHello(){
  const attempt=decideOutgoingHelloAttempt({
   closed:this.closed,ready:this.ready,rateLimited:this.rateLimited,helloDirection:this.helloDirection,attempts:this.helloAttempts
  });
  if(attempt.action!=="send")return;
  if(!this.hello){this.hello={sid:crypto.randomUUID(),from:this.me,to:this.peer,...(this.peerGrantId?{invitation_id:this.peerGrantId}:{}),expiresAt:Date.now()+45000};this.helloEnvelope=null;this.helloDirection="outgoing";this.traceCallState("send-hello:outgoing-created");}
  const generation=this.sessionGeneration,sid=this.hello.sid;
  const isCurrent=()=>generation===this.sessionGeneration&&!this.closed&&this.hello?.sid===sid&&this.helloDirection==="outgoing"&&!this.ready;
  this.helloAttempts=attempt.attempt;this.onDebug("[Supabase v1] hello attempt "+this.helloAttempts+"/3");
  const envelope=this.helloEnvelope||await this.authenticated("hello",this.hello);
  if(!isCurrent())return;
  if(!this.helloEnvelope)this.helloEnvelope=envelope;
  await this.publish(this.peer,envelope);
  if(!isCurrent())return;
  await this.recordConversationEvent("hello",this.hello,"outgoing",Date.now());
  if(!isCurrent())return;
  this.onStatus("Запрос отправлен. Ожидаем "+(this.peerName||"контакт")+"…");
  this.onDialing({peer:this.peerName||"контакт",expiresAt:this.hello.expiresAt,callId:this.hello.sid});
 }
 scheduleHelloRetry(delay){
  this.clearHelloRetry();
  const decision=decideOutgoingHelloRetry({
   closed:this.closed,ready:this.ready,rateLimited:this.rateLimited,helloDirection:this.helloDirection,attempts:this.helloAttempts
  });
  if(decision.action!=="schedule")return;
  const generation=this.sessionGeneration,sid=this.hello?.sid;
  this.helloRetryTimer=setTimeout(async()=>{
   this.helloRetryTimer=null;
   if(generation!==this.sessionGeneration||this.closed||this.hello?.sid!==sid||this.helloDirection!=="outgoing")return;
   const current=decideOutgoingHelloRetry({
    closed:this.closed,ready:this.ready,rateLimited:this.rateLimited,helloDirection:this.helloDirection,attempts:this.helloAttempts
   });
   if(current.action!=="schedule")return;
   try{await this.sendHello()}catch(error){
    if(generation!==this.sessionGeneration||this.hello?.sid!==sid||this.helloDirection!=="outgoing")return;
    this.onError(error);if(error.retryable)this.scheduleHelloRetry(getOutgoingHelloRetryDelay(this.helloAttempts));
   }
  },delay);
 }
 clearHelloRetry(){if(this.helloRetryTimer!==null){clearTimeout(this.helloRetryTimer);this.helloRetryTimer=null;}}
 clearAnswerRetry(){if(this.answerRetryTimer!==null){clearTimeout(this.answerRetryTimer);this.answerRetryTimer=null;}}
 async sendAnswer(){
  const decision=decideAnswerSend({closed:this.closed,rateLimited:this.rateLimited,hasAnswer:!!this.answer});
  if(decision.action!=="send")return;
  const generation=this.sessionGeneration,sid=this.answer?.sid;
  const isCurrent=()=>generation===this.sessionGeneration&&!this.closed&&this.answer?.sid===sid&&this.session===sid;
  this.answerAttempts++;this.onDebug("[Supabase v1] answer attempt "+this.answerAttempts+"/3");
  const envelope=this.answerEnvelope||await this.authenticated("answer",this.answer);
  if(!isCurrent())return;
  if(!this.answerEnvelope)this.answerEnvelope=envelope;
  await this.publish(this.peer,envelope);
  if(!isCurrent())return;
  await this.recordConversationEvent("answer",this.answer,"outgoing",Date.now());
  if(!isCurrent())return;
  this.lastAnswerAt=Date.now();this.clearAnswerRetry();
  if(!this.readyNotified){this.readyNotified=true;this.onReady();}
 }
 scheduleAnswerRetry(delay){
  this.clearAnswerRetry();
  const decision=decideAnswerRetry({closed:this.closed,rateLimited:this.rateLimited,hasAnswer:!!this.answer,attempts:this.answerAttempts});
  if(decision.action!=="schedule")return;
  const generation=this.sessionGeneration,sid=this.answer?.sid;
  this.answerRetryTimer=setTimeout(async()=>{
   this.answerRetryTimer=null;
   if(generation!==this.sessionGeneration||this.closed||this.answer?.sid!==sid||this.session!==sid)return;
   try{await this.sendAnswer()}catch(error){
    if(generation!==this.sessionGeneration||this.answer?.sid!==sid||this.session!==sid)return;
    this.onError(error);if(error.retryable)this.scheduleAnswerRetry(10000);
   }
  },delay);
 }

 async hasCallGrant(payload){
  if(this.verifySenderGrant){
   const workerResult=await this.verifySenderGrant(payload);
   if(workerResult)return workerResult;
  }
  return resolveSupabaseInboxSenderGrant({
   payload,
   localUserId:this.me,
   getPeerIdentity:getPeerSignalingIdentity,
   resolveGrant:resolveActiveInvitationGrantForUser,
   onDebug:this.onDebug
  });
 }
 activateSession(sid){this.session=sid;this.ready=true;this.clearHelloRetry();this.traceCallState("activate-session");}
 async sendSecureHangup(){
  if(this.closed||!this.ready||!this.session||!this.peer)return false;
  const generation=this.sessionGeneration,sid=this.session;
  const payload={sid,from:this.me,to:this.peer};
  const envelope=await this.authenticated("hangup",payload);
  if(generation!==this.sessionGeneration||this.closed||!this.ready||this.session!==sid)return false;
  await this.publish(this.peer,envelope,{shouldContinue:()=>generation===this.sessionGeneration&&!this.closed&&this.ready&&this.session===sid});
  this.onDebug("[signaling] authenticated secure hangup sent; sid="+sid.slice(0,8)+".");
  return true;
 }
 async sendSignal(payload){
  if(!this.ready||!this.session)throw Error("Защищённый канал ещё не установлен.");
  const generation=this.sessionGeneration,sid=this.session;
  const envelope=await this.authenticated("data",{sid,from:this.me,to:this.peer,signal:{type:"signal",payload}});
  if(generation!==this.sessionGeneration||this.closed||!this.ready||this.session!==sid)return;
  await this.publish(this.peer,envelope,{shouldContinue:()=>generation===this.sessionGeneration&&!this.closed&&this.ready&&this.session===sid});
 }
 close(){this.sessionGeneration++;this.closed=true;this.active=false;this.clearHelloRetry();this.clearAnswerRetry();this.traceCallState("close");this.onDebug("[Supabase] локальная сигнальная сессия закрыта.");}
}
