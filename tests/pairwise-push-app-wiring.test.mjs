import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("pairwise UI identifiers and invitation flow use directional contact surrogates", async () => {
 const app=await read("../js/app.js");
 const identity=await read("../js/pairwise-identity-client.mjs");
 assert.match(app,/function pairwiseUiPeerId\(contactSurrogate\)\{return "pairwise:"\+contactSurrogate;\}/);
 assert.match(app,/peerKey\.slice\("pairwise:".length\)/);
 assert.match(identity,/create-pairwise-invitation/);
 assert.match(identity,/redeem-pairwise-invitation/);
 assert.doesNotMatch(app,/getCurrentSignalingIdentity|SupabaseSecureSignaling|conversationRepository/);
});

test("pairwise invitation push bootstrap is optional and uses trusted Edge Functions", async () => {
 const app=await read("../js/app.js");
 assert.match(app,/getOptionalOneSignalSubscriptionId/);
 assert.match(app,/createPairwiseInvitation\(getSupabaseClient\(\)/);
 assert.match(app,/savePairwisePushPermission/);
 assert.doesNotMatch(app,/issuePairwisePushPermissions|refreshPairwisePushPermissions|registerOneSignalDevice/);
});

test("messages and call controls use the pairwise push endpoint after durable signaling", async () => {
 const app=await read("../js/app.js");
 const client=await read("../js/pairwise-push-client.mjs");
 const backend=await read("../backend/server.js");
 assert.match(app,/sendPairwisePush\(pairwiseContact,"new_message",crypto\.randomUUID\(\)/);
 assert.match(app,/sendPairwisePush\(contact,"incoming_call"/);
 assert.match(app,/publishPairwiseTypedMessageInWorker\(contact,messageType,body,dedupeKey=null\)/);
 assert.match(client,/https:\/\/signal-backend-9tai\.onrender\.com\/v2\/push/);
 assert.doesNotMatch(client,/\/v1\/push|contact_request/);
 assert.match(backend,/app\.post\("\/v2\/push"/);
 assert.match(backend,/validatePushPermissionRequest/);
 assert.doesNotMatch(backend,/\/v1\/push|contact_request|invitation_id/);
});

test("Service Worker stores and resolves push events using the fresh pairwise database", async () => {
 const worker=await read("../OneSignalSDKWorker.js");
 assert.match(worker,/indexedDB\.open\("voicelink-pairwise"\)/);
 assert.match(worker,/objectStore\("pairwise_contacts"\)/);
 assert.match(worker,/vlIsPairwiseSurrogate/);
 assert.doesNotMatch(worker,/voicelink-local|contact_request|legacy UUID|user_id|invitation_id/);
});

test("Service Worker push receipt wakes the pairwise SharedWorker Inbox", async () => {
 const app=await read("../js/app.js");
 assert.match(app,/requestSupabaseInboxRecovery\("Service Worker push_received"\)/);
 assert.match(app,/requestSupabaseInboxRecovery\("Service Worker delivered stored push events"\)/);
});

test("App has no page-local Inbox processor fallback", async () => {
 const app=await read("../js/app.js");
 const start=app.indexOf("function scheduleSupabaseInboxRecovery(){");
 const end=app.indexOf("\n}",start);
 assert.ok(start>=0&&end>start);
 const scheduler=app.slice(start,end);
 assert.doesNotMatch(scheduler,/recoverSupabaseInbox\(\)|setTimeout|supabaseRecoveryRequested/);
 assert.match(app,/function requestSupabaseInboxRecovery\(reason\)[\s\S]*?sharedInboxPort\.postMessage\(\{type:"RECOVER"\}\)/);
});

test("Pairwise push test harness uses current invitation, inbox and worker contracts", async () => {
 const harness=await read("../js/pairwise-v1-test.mjs");
 const page=await read("../pairwise-v1-test.html");
 const e2e=await read("./pairwise-push-receipt-e2e.mjs");
 assert.match(harness,/resolveRedeemedPairwiseContact/);
 assert.match(harness,/pairwise-invitation-flow-v2\.mjs\?v=12/);
 assert.match(harness,/pairwise-inbox-client-v2\.mjs\?v=22/);
 assert.match(harness,/sendPairwisePushEvent/);
 assert.match(harness,/queueAndSubmitPairwiseMessageV2/);
 assert.match(harness,/fetchPairwiseInboxV2/);
 assert.match(harness,/VL_PUSH_RECEIVED/);
 assert.match(page,/pairwise-v1-test\.mjs\?v=45/);
 assert.match(harness,/local-store\.js\?v=64/);
 assert.match(e2e,/parsedInvite\.hash\.slice\(1\)/);
});

test("reverse push permission travels in the first pairwise message payload", async () => {
 const app=await read("../js/app.js");
 const runtime=await read("../js/sharedworker-inbox-runtime.js");
 const client=await read("../js/pairwise-inbox-client-v2.mjs");
 const submit=await read("../supabase/functions/submit-pairwise-message/index.ts");
 const redeem=await read("../supabase/functions/redeem-pairwise-invitation/index.ts");
 assert.match(app,/pushBootstrapSubscriptionId=contact\.push_bootstrap_sent_at\?null:await getOptionalOneSignalSubscriptionId\(\)/);
 assert.match(runtime,/handlePushPermission: async/);
 assert.match(runtime,/savePairwisePushPermission\(contact\.contact_surrogate, permissionCiphertext\)/);
 assert.match(client,/submit-pairwise-message/);
 assert.match(client,/push_permission_ciphertext/);
 assert.match(submit,/push_permission_ciphertext:token/);
 assert.match(submit,/resolve_pairwise_push_permission_target_v1/);
 assert.match(submit,/submit_pairwise_message_v1/);
 assert.match(redeem,/get_pairwise_invitation_payload_for_service_v1/);
 assert.match(redeem,/redeem_pairwise_invitation_for_service_v2/);
 assert.doesNotMatch(redeem,/consume-pairwise-push-bootstrap/);
});

test("random 64-bit contact surrogates are validated consistently", async () => {
 const inbox=await read("../js/pairwise-inbox-client-v2.mjs");
 const processor=await read("../js/pairwise-sharedworker-inbox-v2.mjs");
 const runtime=await read("../js/sharedworker-inbox-runtime.js");
 const submit=await read("../supabase/functions/submit-pairwise-message/index.ts");
 for(const source of [inbox,processor,runtime,submit]) assert.match(source,/\{16\}/);
 assert.doesNotMatch(inbox,/\{64\}/);
 assert.doesNotMatch(processor,/\{64\}/);
 assert.doesNotMatch(submit,/\{64\}/);
});
