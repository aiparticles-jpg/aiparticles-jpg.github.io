import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");

test("pairwise UI peer IDs strip the complete pairwise: prefix",()=>{
 assert.match(app,/function pairwiseUiPeerId\(contactSurrogate\)\{return "pairwise:"\+contactSurrogate;\}/);
 assert.match(app,/peerKey\.slice\("pairwise:".length\)/);
 assert.match(app,/peer\.slice\("pairwise:".length\)/);
 assert.doesNotMatch(app,/peer(?:Key|Id)?\.slice\(8\)/);
});

test("pairwise invitation bootstrap carries only the opaque Render owner credential",()=>{
 assert.match(app,/ensureOwnPushCredential/);
 assert.match(app,/push_credential:ownPushCredential/);
 assert.match(app,/savePairwisePushPermission/);
 assert.doesNotMatch(app,/getOptionalOneSignalSubscriptionId|subscription_id/);
 assert.doesNotMatch(app,/issuePairwisePushPermissions|refreshPairwisePushPermissions|registerOneSignalDevice/);
});

test("pairwise message and outgoing call paths send v2 pushes after durable signaling succeeds",()=>{
 assert.match(app,/sendPairwisePush\(pairwiseContact,"new_message",crypto\.randomUUID\(\)/);
 assert.match(app,/if\(messageType==="call_offer"\)/);
 assert.match(app,/sendPairwisePush\(contact,"incoming_call"/);
 assert.match(app,/const pushEvent=type==="call_cancel"\?"call_cancelled":type==="call_reject"\?"call_ignored":"call_ended"/);
 assert.match(app,/sendPairwisePush\(pairwiseCall\.contact,pushEvent,pairwiseCall\.callId/);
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
});


test("reverse push permission is signed locally by Supabase and verified by Render", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const client=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 const redeem=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const schema=await readFile(new URL("../supabase/migrations/20261222130000_pairwise_contact_deletion_and_silent_send.sql",import.meta.url),"utf8");
 assert.ok(app.includes("const bootstrapAlreadySent=!!contact.push_bootstrap_sent_at"));
 assert.equal(app.includes("bootstrapRetryDue"),false);
 assert.equal(app.includes("peerPermissionAvailable"),false);
 assert.equal(app.includes("5*60*1000"),false);
 const outbound=app.match(/async function publishPairwiseTypedMessageInWorker\([\s\S]*?\n\}/)?.[0]||"";
 const invitation=app.match(/async function createContactInvitationNow\([\s\S]*?\n\}/)?.[0]||"";
 assert.match(outbound,/await getCachedOwnPushCredential\(state\.supabaseUserId\)/);
 assert.doesNotMatch(outbound,/await ensureOwnPushCredential/);
 assert.match(invitation,/await getCachedOwnPushCredential\(state\.supabaseUserId\)/);
 assert.doesNotMatch(invitation,/await ensureOwnPushCredential/);
 assert.match(app,/pushBootstrapCredential/);
 assert.match(runtime,/savePairwisePushPermission\(contact\.contact_surrogate, permissionCiphertext\)/);
 assert.match(client,/push_credential: pushBootstrap\.credential/);
 assert.match(client,/submit-pairwise-message/);
 assert.match(submit,/verifyOwnerCredential/);
 assert.match(submit,/signPushPermission/);
 assert.match(submit,/resolve_pairwise_push_permission_target_v1/);
 assert.doesNotMatch(submit,/signal-backend-9tai\.onrender\.com|delegate-permission/);
 assert.match(submit,/push_permission_ciphertext:permission/);
 assert.match(redeem,/verifyOwnerCredential/);
 assert.match(redeem,/signPushPermission/);
 assert.doesNotMatch(redeem,/signal-backend-9tai\.onrender\.com|v2\/permission|validate-invitation-credential/);
 assert.match(redeem,/get_pairwise_invitation_payload_for_service_v1/);
 assert.match(redeem,/sender_surrogate_for_recipient:row\.redeemer_surrogate_for_owner/);
 assert.match(redeem,/permission_ciphertext/);
 assert.match(redeem,/redeem_pairwise_invitation_for_service_v2/);
 assert.ok(schema.includes("'^v2[.][A-Za-z0-9_-]{1,8102}[.][A-Za-z0-9_-]{86}
 assert.match(schema,/\^v2\[\.\]\[A-Za-z0-9_-\]\{1,8102\}\[\.\]\[A-Za-z0-9_-\]\{86\}\$/);
});
test("64-bit random contact aliases are validated consistently across Inbox and push delivery", async () => {
 const inbox=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const processor=await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.match(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(runtime,/!\/\^\[0-9a-f\]\{16\}\$\/\.test\(row\.sender_surrogate\)/);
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
 assert.match(request,/void ensureOwnPushCredential\(\{retryIfNotReady:action==="explicit_enable_push"\}\)\.then/);
 assert.doesNotMatch(request,/await ensureOwnPushCredential/);
 assert.match(app,/await requestPushPermissionForAction\(\"create_invitation\"\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"add_contact\"\);await importContactFromInput\(\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"update_contact\"\);await importContactFromInput\(\{keepExistingName:true\}\)/);
 assert.match(app,/els\.addContactFab\.addEventListener\(\"click\",\(\)=>\{void requestPushPermissionForAction\(\"open_add_contact\"\);openAddContactScreen\(false\)\}\)/);
});

test("diagnostics are enabled by default on a clean install and respect an explicit saved preference",()=>{
 assert.match(app,/const savedDebugMode=localStorage\.getItem\("vl\.debugMode\.v1"\)/);
 assert.match(app,/els\.debugMode\.checked=savedDebugMode===null\|\|savedDebugMode==="1"/);
 assert.match(app,/if\(savedDebugMode===null\)localStorage\.setItem\("vl\.debugMode\.v1","1"\)/);
 assert.match(app,/catch\{els\.debugMode\.checked=true\}/);
});
"));
 assert.match(schema,/\^v2\[\.\]\[A-Za-z0-9_-\]\{1,8102\}\[\.\]\[A-Za-z0-9_-\]\{86\}\$/);
});
test("64-bit random contact aliases are validated consistently across Inbox and push delivery", async () => {
 const inbox=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const processor=await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.match(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(runtime,/!\/\^\[0-9a-f\]\{16\}\$\/\.test\(row\.sender_surrogate\)/);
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
 assert.match(request,/void ensureOwnPushCredential\(\{retryIfNotReady:action==="explicit_enable_push"\}\)\.then/);
 assert.doesNotMatch(request,/await ensureOwnPushCredential/);
 assert.match(app,/await requestPushPermissionForAction\(\"create_invitation\"\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"add_contact\"\);await importContactFromInput\(\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"update_contact\"\);await importContactFromInput\(\{keepExistingName:true\}\)/);
 assert.match(app,/els\.addContactFab\.addEventListener\(\"click\",\(\)=>\{void requestPushPermissionForAction\(\"open_add_contact\"\);openAddContactScreen\(false\)\}\)/);
});

test("diagnostics are enabled by default on a clean install and respect an explicit saved preference",()=>{
 assert.match(app,/const savedDebugMode=localStorage\.getItem\("vl\.debugMode\.v1"\)/);
 assert.match(app,/els\.debugMode\.checked=savedDebugMode===null\|\|savedDebugMode==="1"/);
 assert.match(app,/if\(savedDebugMode===null\)localStorage\.setItem\("vl\.debugMode\.v1","1"\)/);
 assert.match(app,/catch\{els\.debugMode\.checked=true\}/);
});
