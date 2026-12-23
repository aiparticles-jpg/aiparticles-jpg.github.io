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

test("Service Worker push receipt explicitly wakes the pairwise SharedWorker Inbox",()=>{
 assert.match(app,/requestSupabaseInboxRecovery\("Service Worker push_received"\)/);
 assert.match(app,/requestSupabaseInboxRecovery\("Service Worker delivered stored push events"\)/);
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


test("App never falls back to the retired UUID Inbox when SharedWorker is unavailable", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const start=app.indexOf("function scheduleSupabaseInboxRecovery(){");
 const end=app.indexOf("\n}",start);
 assert.ok(start>=0&&end>start);
 const scheduler=app.slice(start,end);
 assert.match(scheduler,/legacy UUID recovery is disabled/);
 assert.doesNotMatch(scheduler,/recoverSupabaseInbox\(\)|setTimeout|supabaseRecoveryRequested/);
 assert.match(app,/function requestSupabaseInboxRecovery\(reason\)[\s\S]*?sharedInboxPort\.postMessage\(\{type:"RECOVER"\}\)/);
});


test("reverse push permission is issued by Render from the opaque owner credential", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const client=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 const migration=await readFile(new URL("../supabase/migrations/20261220212000_embed_reverse_push_permission_in_payload.sql",import.meta.url),"utf8");
 const redeem=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 const oneSignal=await readFile(new URL("../js/onesignal.js",import.meta.url),"utf8");
 assert.match(app,/const bootstrapAlreadySent=!!contact\.push_bootstrap_sent_at/);
 assert.ok(app.includes("let pushBootstrapCredential=null;"));
 assert.ok(app.includes("await ensureOwnPushCredential()"));
 assert.match(app,/continuing message submission without push bootstrap/);
 assert.match(app,/pushBootstrapCredential/);
 assert.doesNotMatch(app,/getOptionalOneSignalSubscriptionId|PushSubscription\.id|subscription_id/);
 assert.doesNotMatch(oneSignal,/PushSubscription\.id/);
 assert.match(runtime,/data\.pushBootstrapCredential \? \{ credential: data\.pushBootstrapCredential, accessToken \} : null/);
 assert.match(runtime,/handlePushPermission: async/);
 assert.doesNotMatch(runtime,/consume-pairwise-push-bootstrap/);
 assert.match(runtime,/savePairwisePushPermission\(contact\.contact_surrogate, permissionCiphertext\)/);
 assert.match(client,/push_credential: pushBootstrap\.credential/);
 assert.match(client,/submit-pairwise-message/);
 assert.match(submit,/push_credential/);
 assert.match(submit,/v2\/delegate-permission/);
 assert.match(submit,/push_permission_ciphertext:renderResult\.permission/);
 assert.match(submit,/resolve_pairwise_push_permission_target_v1/);
 assert.match(submit,/allowed_sender_user_id:target\.recipient_id/);
 assert.match(submit,/sender_surrogate_for_recipient:body\.contact_surrogate/);
 assert.doesNotMatch(client,/derivePairwiseContactSurrogate/);
 assert.match(submit,/submit_pairwise_message_v1/);
 assert.doesNotMatch(submit,/submit_pairwise_message_with_push_bootstrap_v1/);
 assert.match(migration,/drop function if exists public\.consume_pairwise_push_bootstrap_v1/);
 assert.match(migration,/drop column if exists push_bootstrap_ciphertext/);
 assert.match(redeem,/v2\/permission/);
 assert.match(redeem,/get_pairwise_invitation_payload_for_service_v1/);
 assert.match(redeem,/sender_surrogate_for_recipient:row\.redeemer_surrogate_for_owner/);
 assert.doesNotMatch(redeem,/p_expected_redeemer_surrogate_for_owner/);
 assert.match(redeem,/permission_ciphertext/);
 assert.match(redeem,/return json\(\{ok:true,contact_surrogate:row\.contact_surrogate,local_is_canonical_a:row\.local_is_canonical_a,pair_created:row\.pair_created,permission_ciphertext:permissionCiphertext\}\)/);
 assert.match(redeem,/redeem_pairwise_invitation_for_service_v2/);
});

test("64-bit random contact aliases are validated consistently across Inbox and push delivery", async () => {
 const inbox=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const processor=await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 assert.match(inbox,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(processor,/SURROGATE_RE = \/\^\[0-9a-f\]\{16\}\$\//);
 assert.match(runtime,/\^\[0-9a-f\]\{16\}\$\/.test\(head\.sender_surrogate\)/);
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


test("push registration is ordered after Supabase Auth and OneSignal login before invite/contact linking",()=>{
 assert.match(app,/async function requestPushPermissionForAction\(action\)/);
 assert.match(app,/await loginOneSignalUser\(state\.supabaseUserId\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"create_invitation\"\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"add_contact\"\);await importContactFromInput\(\)/);
 assert.match(app,/await requestPushPermissionForAction\(\"update_contact\"\);await importContactFromInput\(\{keepExistingName:true\}\)/);
 assert.match(app,/els\.addContactFab\.addEventListener\(\"click\",\(\)=>\{void requestPushPermissionForAction\(\"open_add_contact\"\);openAddContactScreen\(false\)\}\)/);
});
