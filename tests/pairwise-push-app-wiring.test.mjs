import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");

test("pairwise UI peer IDs strip the complete pairwise: prefix",()=>{
 assert.match(app,/function pairwiseUiPeerId\(contactSurrogate\)\{return "pairwise:"\+contactSurrogate;\}/);
 assert.match(app,/peerKey\.slice\("pairwise:".length\)/);
 assert.match(app,/peer\.slice\("pairwise:".length\)/);
 assert.doesNotMatch(app,/peer(?:Key|Id)?\.slice\(8\)/);
});

test("pairwise invitation bootstrap carries only the opaque Render encrypted push target",()=>{
 assert.match(app,/ensureOwnSignedEncryptedPushTarget/);
 assert.match(app,/signed_encrypted_push_target:ownSignedEncryptedPushTarget/);
 assert.match(app,/savePairwisePushPermission/);
 assert.doesNotMatch(app,/getOptionalOneSignalSubscriptionId|subscription_id/);
 assert.doesNotMatch(app,/issuePairwisePushPermissions|refreshPairwisePushPermissions|registerOneSignalDevice/);
});

test("pairwise message and outgoing call paths send v2 pushes after durable signaling succeeds",async()=>{
 assert.match(app,/sendPairwisePush\(contact,"new_message",message\.pushCallId/);
 assert.match(runtime,/messageType: acknowledgement\.type/);
 assert.match(runtime,/pushCallId: acknowledgement\.push_call_id/);
 assert.match(await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8"),/push_call_id: queued\.type === "text" \? queued\.message_id : queued\.call_id/);
 assert.doesNotMatch(app,/sendPairwisePush\(pairwiseContact,"new_message",crypto\.randomUUID\(\)/);
 assert.match(app,/message\.type==="PAIRWISE_OUTBOX_SENT"/);
 assert.match(app,/message\.messageType==="call_offer"/);
 assert.match(app,/message\.messageType==="text"/);
 assert.match(app,/message\.pushCallId/);
 assert.match(app,/queuePairwiseCallPush\(contact,"incoming_call",message\.callId/);
 assert.match(app,/message\.messageType==="call_cancel"[\s\S]*?queuePairwiseCallPush\(contact,"call_cancelled",message\.callId/);
 assert.doesNotMatch(app,/if\(messageType==="call_offer"\)/);
 assert.doesNotMatch(app,/const pushEvent=type==="call_reject"\?"call_ignored":"call_ended"/);
 assert.doesNotMatch(app,/sendPairwisePush\(pairwiseCall\.contact/);
 assert.match(app,/publishPairwiseTypedMessageInWorker\(contact,messageType,body,dedupeKey=null\)/);
});

test("Service Worker push receipt never triggers a durable Inbox read",()=>{
 assert.match(app,/VL_PUSH_EVENTS/);
 assert.match(app,/VL_PUSH_RECEIVED/);
 assert.doesNotMatch(app,/requestSupabaseInboxRecovery/);
 assert.doesNotMatch(app,/type:\s*"RECOVER"/);
 assert.match(app,/Inbox не перечитываем/);
});


test("Service Worker records but suppresses retired UUID contact-request pushes",async()=>{
 const worker=await readFile(new URL("../OneSignalSDKWorker.js",import.meta.url),"utf8");
 assert.match(worker,/if\(data\.event===\"contact_request\"\)\{[\s\S]*?legacy_contact_request_ignored[\s\S]*?return;/);
 assert.doesNotMatch(worker,/data\.invitation_id/);
 assert.match(worker,/await vlWriteLog\(\"push_received\"/);
});


test("Service Worker resolves push senders only through pairwise contacts",async()=>{
 const worker=await readFile(new URL("../OneSignalSDKWorker.js",import.meta.url),"utf8");
 const lookup=worker.match(/async function vlFindActiveContact\([\s\S]*?\n\}/)?.[0]||"";
 assert.match(lookup,/vlIsPairwiseSurrogate\(contactSurrogate\)/);
 assert.match(lookup,/objectStore\("pairwise_contacts"\)/);
 const localStore=await readFile(new URL("../js/local-store.js",import.meta.url),"utf8");
 assert.match(localStore,/const DB_NAME = "voicelink-local-pairwise-v2"/);
 assert.match(lookup,/indexedDB\.open\("voicelink-local-pairwise-v2"\)/);
 assert.doesNotMatch(lookup,/indexedDB\.open\("voicelink-local"\)/);
 assert.doesNotMatch(lookup,/objectStore\("contacts"\)|user_id|invitation_id/);
 assert.doesNotMatch(worker,/function vlIsContactUserId|function vlIsActiveContactRecord|function vlFindInvitationName/);
});


test("App has no legacy UUID Inbox fallback or page-triggered recovery request", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 assert.doesNotMatch(app,/scheduleSupabaseInboxRecovery|requestSupabaseInboxRecovery|recoverSupabaseInbox/);
 assert.doesNotMatch(app,/type:\s*"RECOVER"/);
 assert.match(app,/new SharedWorker\(/);
 assert.match(app,/getLocalPairwiseContacts/);
 assert.doesNotMatch(app,/listPairwiseContacts/);
});


test("create-permission issues only our outgoing permission; redemption privately handles the peer-issued permission", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const resolver=await readFile(new URL("../js/pairwise-unlinked-contact-v2.mjs",import.meta.url),"utf8");
 const client=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 const createPermission=await readFile(new URL("../supabase/functions/create-permission/index.ts",import.meta.url),"utf8");
 const redeem=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const schema=await readFile(new URL("../supabase/schema.sql",import.meta.url),"utf8");
 assert.equal(app.includes("const bootstrapAlreadySent=!!contact.push_bootstrap_sent_at"),false);
 assert.equal(app.includes("bootstrapRetryDue"),false);
 assert.equal(app.includes("peerPermissionAvailable"),false);
 assert.equal(app.includes("5*60*1000"),false);
 const outbound=app.match(/async function publishPairwiseTypedMessageInWorker\([\s\S]*?\n\}/)?.[0]||"";
 const invitation=app.match(/async function createContactInvitationNow\([\s\S]*?\n\}/)?.[0]||"";
 assert.doesNotMatch(outbound,/await getCachedOwnSignedEncryptedPushTarget\(state\.supabaseUserId\)/);
 assert.match(app,/PAIRWISE_PUSH_TARGET_REQUEST/);
 assert.match(app,/await getCachedOwnSignedEncryptedPushTarget\(state\.supabaseUserId,subscriptionId\)/);
 assert.match(runtime,/PAIRWISE_PUSH_TARGET_REQUEST/);
 assert.match(runtime,/PAIRWISE_PUSH_TARGET_RESULT/);
 assert.doesNotMatch(outbound,/await ensureOwnSignedEncryptedPushTarget/);
 assert.match(invitation,/await getCachedOwnSignedEncryptedPushTarget\(state\.supabaseUserId,subscriptionId\)/);
 assert.doesNotMatch(invitation,/await ensureOwnSignedEncryptedPushTarget/);
 assert.doesNotMatch(app,/pushBootstrapSignedEncryptedPushTarget/);
 assert.match(runtime,/savePairwisePushPermission\(contact\.contact_surrogate, permissionCiphertext\)/);
 assert.match(client,/functions\.invoke\("create-permission"/);
 assert.match(client,/push_permission_ciphertext: permissionCiphertext/);
 assert.match(submit,/submit_pairwise_message_v1/);
 assert.doesNotMatch(submit,/signPairwisePushPermission|extractVerifiedEncryptedPushTarget/);
 assert.match(createPermission,/permission_name/);
 assert.match(createPermission,/signPairwisePushPermission/);
 assert.match(createPermission,/resolve_pairwise_push_permission_target_v1/);
 assert.match(createPermission,/permission_recipient==="caller"\?senderId:target\.recipient_id/);
 assert.match(redeem,/permission_recipient:"caller"/);
 assert.doesNotMatch(redeem,/signPairwisePushPermission/);
 assert.match(redeem,/functions\/v1\/create-permission/);
 assert.doesNotMatch(redeem,/signal-backend-9tai\.onrender\.com|v2\/permission|validate-invitation-credential/);
 assert.match(redeem,/get_pairwise_invitation_payload_for_service_v1/);
 assert.doesNotMatch(redeem,/resolve_pairwise_push_sender_surrogate_v1/);

 assert.match(redeem,/encrypted_push_target:encryptedPushTarget/);
 assert.match(redeem,/sender_user_id:user\.id/);
 assert.doesNotMatch(submit,/resolve_pairwise_push_sender_surrogate_v1/);
 assert.match(createPermission,/target\.sender_surrogate_for_recipient/);
 assert.match(redeem,/permission_ciphertext/);
 assert.match(redeem,/redeem_pairwise_invitation_for_service_v2/);
 assert.ok(schema.includes("'^v2[.]push_permission[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]{86}$'"));
});
test("64-bit random contact aliases are validated consistently across Inbox and push delivery", async () => {
 const inbox=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const processor=await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const resolver=await readFile(new URL("../js/pairwise-unlinked-contact-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.match(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(runtime,/resolveUnlinkedPairwiseContactV2/);
 assert.match(resolver,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(resolver,/!SURROGATE_RE\.test\(row\.sender_surrogate\)/);
 assert.match(submit,/surrogate=\/\^\[0-9a-f\]\{16\}\$\//);
 assert.doesNotMatch(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{64\}\$\//);
 assert.doesNotMatch(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{64\}\$\//);
 assert.doesNotMatch(submit,/surrogate=\/\^\[0-9a-f\]\{64\}\$\//);
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 assert.match(app,/function isPairwiseUiPeer\(peerId\)\{return typeof peerId==="string"&&\/\^pairwise:\[0-9a-f\]\{16\}\$\//);
});


test("push permission has an explicit user-initiated opt-in control and does not gate invitations",()=>{
 assert.match(app,/enableOneSignalPush/);
 assert.match(app,/els\.enablePush\?\.addEventListener\("click",handleEnablePushClick\)/);
 assert.match(app,/local save verified/);
 assert.match(app,/encrypted link message acknowledged/);
});


test("push opt-in stays user initiated while Render credential registration runs in the background",()=>{
 const request=app.match(/async function requestPushPermissionForAction\(action\)\{[\s\S]*?\n\}/)?.[0]||"";
 assert.match(request,/await loginOneSignalUser\(state\.supabaseUserId\)/);
 assert.match(request,/await enableOneSignalPush\(\)/);
 assert.match(request,/await getOneSignalSubscriptionId\(\)/);
 assert.match(request,/handleOneSignalSubscriptionReady\(subscriptionId\)/);
 assert.doesNotMatch(request,/await ensureOwnSignedEncryptedPushTarget/);
 assert.match(app,/void requestPushPermissionForAction\("add_contact"\);/);
 assert.match(app,/els\.importContact\.addEventListener\("click",\(\)=>\{void importContactFromInput\(\)\}\)/);
 assert.doesNotMatch(app,/update_contact|keepExistingName/);
 assert.match(app,/els\.addContactFab\.addEventListener\(\"click\",\(\)=>\{void requestPushPermissionForAction\(\"open_more_contacts\"\);openMoreContactsScreen\(\)\}\)/);
});

test("diagnostics are enabled by default on a clean install and respect an explicit saved preference",()=>{
 assert.match(app,/const savedDebugMode=localStorage\.getItem\("vl\.debugMode\.v1"\)/);
 assert.match(app,/els\.debugMode\.checked=savedDebugMode===null\|\|savedDebugMode==="1"/);
 assert.match(app,/if\(savedDebugMode===null\)localStorage\.setItem\("vl\.debugMode\.v1","1"\)/);
 assert.match(app,/catch\{els\.debugMode\.checked=true\}/);
});
test("64-bit random contact aliases are validated consistently across Inbox and push delivery", async () => {
 const inbox=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const processor=await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const resolver=await readFile(new URL("../js/pairwise-unlinked-contact-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.match(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(runtime,/resolveUnlinkedPairwiseContactV2/);
 assert.match(resolver,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(resolver,/!SURROGATE_RE\.test\(row\.sender_surrogate\)/);
 assert.match(submit,/surrogate=\/\^\[0-9a-f\]\{16\}\$\//);
 assert.doesNotMatch(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{64\}\$\//);
 assert.doesNotMatch(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{64\}\$\//);
 assert.doesNotMatch(submit,/surrogate=\/\^\[0-9a-f\]\{64\}\$\//);
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 assert.match(app,/function isPairwiseUiPeer\(peerId\)\{return typeof peerId==="string"&&\/\^pairwise:\[0-9a-f\]\{16\}\$\//);
});


test("push permission has an explicit user-initiated opt-in control and does not gate invitations",()=>{
 assert.match(app,/enableOneSignalPush/);
 assert.match(app,/els\.enablePush\?\.addEventListener\("click",handleEnablePushClick\)/);
 assert.match(app,/local save verified/);
 assert.match(app,/encrypted link message acknowledged/);
});


test("push opt-in stays user initiated while Render credential registration runs in the background",()=>{
 const request=app.match(/async function requestPushPermissionForAction\(action\)\{[\s\S]*?\n\}/)?.[0]||"";
 assert.match(request,/await loginOneSignalUser\(state\.supabaseUserId\)/);
 assert.match(request,/await enableOneSignalPush\(\)/);
 assert.match(request,/await getOneSignalSubscriptionId\(\)/);
 assert.match(request,/handleOneSignalSubscriptionReady\(subscriptionId\)/);
 assert.doesNotMatch(request,/await ensureOwnSignedEncryptedPushTarget/);
 assert.match(app,/void requestPushPermissionForAction\("add_contact"\);/);
 assert.match(app,/els\.importContact\.addEventListener\("click",\(\)=>\{void importContactFromInput\(\)\}\)/);
 assert.doesNotMatch(app,/update_contact|keepExistingName/);
 assert.match(app,/els\.addContactFab\.addEventListener\(\"click\",\(\)=>\{void requestPushPermissionForAction\(\"open_more_contacts\"\);openMoreContactsScreen\(\)\}\)/);
});

test("diagnostics are enabled by default on a clean install and respect an explicit saved preference",()=>{
 assert.match(app,/const savedDebugMode=localStorage\.getItem\("vl\.debugMode\.v1"\)/);
 assert.match(app,/els\.debugMode\.checked=savedDebugMode===null\|\|savedDebugMode==="1"/);
 assert.match(app,/if\(savedDebugMode===null\)localStorage\.setItem\("vl\.debugMode\.v1","1"\)/);
 assert.match(app,/catch\{els\.debugMode\.checked=true\}/);
});
