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

test("pairwise invitation push bootstrap is optional and uses trusted Edge Functions",()=>{
 assert.match(app,/getOptionalOneSignalSubscriptionId/);
 assert.match(app,/createPairwiseInvitation\(getSupabaseClient\(\),\{display_name:displayName\|\|undefined,subscription_id:ownSubscriptionId\|\|null\}\)/);
 assert.match(app,/savePairwisePushPermission/);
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


test("Pairwise push E2E page uses v2 invitation, permission and receipt APIs", async () => {
 const harness=await readFile(new URL("../js/pairwise-v1-test.mjs",import.meta.url),"utf8");
 const page=await readFile(new URL("../pairwise-v1-test.html",import.meta.url),"utf8");
 const e2e=await readFile(new URL("./pairwise-push-receipt-e2e.mjs",import.meta.url),"utf8");
 const worker=await readFile(new URL("../OneSignalSDKWorker.js",import.meta.url),"utf8");
 assert.doesNotMatch(harness,/restoreIssuedPairwiseContactSecrets|derivePairwiseInvitationKeyHash|loadMyPairwiseContacts/);
 assert.match(harness,/resolveRedeemedPairwiseContact/);
 assert.match(harness,/pairwise-invitation-flow-v2\.mjs\?v=12/);
 assert.match(harness,/pairwise-inbox-client-v2\.mjs\?v=22/);
 assert.match(harness,/sendPairwisePushEvent/);
 assert.match(harness,/queueAndSubmitPairwiseMessageV2/);
 assert.match(harness,/fetchPairwiseInboxV2/);
 assert.doesNotMatch(harness,/consume-pairwise-push-bootstrap|has_push_bootstrap/);
 assert.match(harness,/VL_PUSH_RECEIVED/);
 assert.match(harness,/waitForPushWorkerBuild\("2026-12-22-random-contact-alias-3"\)/);
 assert.match(worker,/workerBuild:"2026-12-22-random-contact-alias-3"/);
 assert.doesNotMatch(harness,/createIssuedInvitation|VL_PUSH_TEST_RECEIVED|VL_SET_PUSH_RECEIVER_TEST|registerOneSignalDevice|issuePairwisePushPermissions/);
 assert.match(page,/pairwise-v1-test\.mjs\?v=43/);
 assert.match(harness,/local-store\.js\?v=60/);
 assert.match(page,/#contact=…/);
 assert.match(e2e,/parsedInvite\.hash\.slice\(1\)/);
});

test("reverse push permission travels in the first pairwise message payload without a consume RPC", async () => {
 const app=await readFile(new URL("../js/app.js",import.meta.url),"utf8");
 const runtime=await readFile(new URL("../js/sharedworker-inbox-runtime.js",import.meta.url),"utf8");
 const client=await readFile(new URL("../js/pairwise-inbox-client-v2.mjs",import.meta.url),"utf8");
 const submit=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
 const migration=await readFile(new URL("../supabase/migrations/20261220212000_embed_reverse_push_permission_in_payload.sql",import.meta.url),"utf8");
 const redeem=await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts",import.meta.url),"utf8");
 assert.match(app,/pushBootstrapSubscriptionId=contact\.push_bootstrap_sent_at\?null:await getOptionalOneSignalSubscriptionId\(\)/);
 assert.match(runtime,/handlePushPermission: async/);
 assert.doesNotMatch(runtime,/consume-pairwise-push-bootstrap/);
 assert.match(runtime,/savePairwisePushPermission\(contact\.contact_surrogate, permissionCiphertext\)/);
 assert.match(client,/submit-pairwise-message/);
 assert.match(client,/push_permission_ciphertext/);
 assert.match(submit,/push_permission_ciphertext:token/);
 assert.match(submit,/resolve_pairwise_push_permission_target_v1/);
 assert.match(submit,/allowed_sender_user_id:target\.recipient_id/);
 assert.match(submit,/sender_surrogate_for_recipient:body\.contact_surrogate/);
 assert.doesNotMatch(client,/derivePairwiseContactSurrogate/);
 assert.match(submit,/submit_pairwise_message_v1/);
 assert.doesNotMatch(submit,/submit_pairwise_message_with_push_bootstrap_v1/);
 assert.match(migration,/drop function if exists public\.consume_pairwise_push_bootstrap_v1/);
 assert.match(migration,/drop column if exists push_bootstrap_ciphertext/);
 assert.match(redeem,/allowed_sender_user_id:user\.id/);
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
