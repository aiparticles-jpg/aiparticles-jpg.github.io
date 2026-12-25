import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const localStore = readFileSync(new URL("../js/local-store.js", import.meta.url), "utf8");
const twoUserE2E = readFileSync(new URL("../backend/scripts/test-two-user-browser-call.mjs", import.meta.url), "utf8");
import vm from "node:vm";

const source = readFileSync(new URL("../OneSignalSDKWorker.js", import.meta.url), "utf8");

function extractFunction(name) {
  const start = source.indexOf("function " + name + "(");
  const end = source.indexOf("\n}", start) + 2;
  assert.ok(start >= 0 && end > start, "Service Worker must define " + name);
  return source.slice(start, end);
}

const pairwiseValidator = vm.runInNewContext("(" + extractFunction("vlIsPairwiseSurrogate") + ")");
const pairwiseActiveRecord = vm.runInNewContext("(() => {" +
  extractFunction("vlIsPairwiseSurrogate") + ";" +
  extractFunction("vlIsActivePairwiseContactRecord") +
  "; return vlIsActivePairwiseContactRecord; })()");

test("push identity validator accepts only lowercase 64-bit pairwise surrogates", () => {
  assert.equal(pairwiseValidator("a".repeat(16)), true);
  assert.equal(pairwiseValidator("A".repeat(16)), false);
  assert.equal(pairwiseValidator("67a312fc-d135-40f6-9b6c-b958c373e86b"), false);
  assert.equal(pairwiseValidator("a".repeat(15)), false);
  assert.equal(pairwiseValidator(null), false);
});

test("push eligibility requires the exact pairwise surrogate and current outgoing key", () => {
  const surrogate = "a".repeat(16);
  const secret = "S".repeat(43);
  const record = { contact_surrogate: surrogate, current_outgoing_secret: secret, display_name: "Damir" };
  assert.equal(pairwiseActiveRecord(surrogate, record), true);
  assert.equal(pairwiseActiveRecord(surrogate, undefined), false);
  assert.equal(pairwiseActiveRecord(surrogate, null), false);
  assert.equal(pairwiseActiveRecord("c".repeat(16), record), false);
  assert.equal(pairwiseActiveRecord(surrogate, { ...record, current_outgoing_secret: "bad" }), false);
  assert.equal(pairwiseActiveRecord(surrogate, { contact_surrogate: surrogate, shared_secret: secret }), false);
});

test("Service Worker key lookup matches the actual local contact schema", () => {
  assert.match(localStore, /"current_outgoing_secret"/);
  assert.ok(twoUserE2E.includes('current_outgoing_secret_present: typeof item.current_outgoing_secret === "string"'));
  assert.doesNotMatch(twoUserE2E, /shared_secret|sharedSecret|shared secret/i);
  assert.match(source, /contact\.current_outgoing_secret/);
  assert.doesNotMatch(source, /shared_secret|sharedSecret|shared secret/i);
  const lookup = source.match(/async function vlFindActiveContact\([\s\S]*?\n\}/)?.[0] || "";
  assert.match(lookup, /currentOutgoingSecretIsString/);
  assert.match(lookup, /currentOutgoingSecretLength/);
  assert.match(lookup, /currentOutgoingSecretFormatValid/);
  assert.match(lookup, /current_outgoing_secret_invalid/);
});

test("push sender lookup reads only the pairwise_contacts object store", () => {
  const lookup = source.match(/async function vlFindActiveContact\([\s\S]*?\n\}/)?.[0] || "";
  assert.match(lookup, /vlIsPairwiseSurrogate\(contactSurrogate\)/);
  assert.match(lookup, /objectStore\("pairwise_contacts"\)/);
  assert.match(lookup, /record_not_found/);
  assert.match(lookup, /record_surrogate_mismatch/);
  assert.match(lookup, /current_outgoing_secret_invalid/);
  assert.match(lookup, /indexeddb_lookup_error/);
  assert.match(source, /contact_lookup_diagnostic/);
  assert.doesNotMatch(lookup, /objectStore\("contacts"\)|user_id|invitation_id/);
  assert.doesNotMatch(source, /function vlIsContactUserId|function vlIsActiveContactRecord|function vlFindInvitationName|vlClaimContactRequestNotification/);
});

test("legacy UUID contact-request pushes are journaled and suppressed", () => {
  const start = source.indexOf("async function vlHandlePush(event)");
  const end = source.indexOf('self.addEventListener("notificationclick"', start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  const received = handler.indexOf('vlWriteLog("push_received"');
  const stored = handler.indexOf("vlStorePush(payload)");
  const ignored = handler.indexOf('vlWriteLog("legacy_contact_request_ignored"');
  assert.ok(received >= 0 && stored > received && ignored > stored);
  assert.match(handler, /if\(data\.event===\"contact_request\"\)\{[\s\S]*?legacy_contact_request_ignored[\s\S]*?return;/);
  const ignoredBlock = handler.slice(ignored, handler.indexOf("// App notifications are accepted", ignored));
  assert.doesNotMatch(ignoredBlock, /vlShowCustomNotification|showNotification/);
});

test("unknown or deleted pairwise contacts are suppressed before notification display", () => {
  const start = source.indexOf("async function vlHandlePush(event)");
  const end = source.indexOf('self.addEventListener("notificationclick"', start);
  const handler = source.slice(start, end);
  const gate = handler.indexOf("const lookup=await vlFindActiveContact(data.sender_id)");
  const show = handler.indexOf("await vlShowCustomNotification(data,activeContact)");
  assert.ok(gate >= 0 && show > gate);
  assert.match(handler.slice(gate, show), /const activeContact=lookup\.contact;[\s\S]*?if\(!activeContact\)[\s\S]*?return;/);
});

test("actual push receipt is persisted and announced before contact filtering", () => {
  const start = source.indexOf("async function vlHandlePush(event)");
  const end = source.indexOf('self.addEventListener("notificationclick"', start);
  const handler = source.slice(start, end);
  const received = handler.indexOf('vlWriteLog("push_received"');
  const stored = handler.indexOf("vlStorePush(payload)");
  const appMessage = handler.indexOf('client.postMessage({type:"VL_PUSH_RECEIVED"})');
  const gate = handler.indexOf("const lookup=await vlFindActiveContact(data.sender_id)");
  assert.ok(received >= 0 && stored > received && appMessage > stored && gate > appMessage);
  assert.match(handler, /push_store_failed/);
  assert.doesNotMatch(source, /push_receiver_test|VL_PUSH_TEST_RECEIVED|VL_PUSH_TEST_RECEIVER_ERROR|VL_SET_PUSH_RECEIVER_TEST/);
});

test("notification click never opens a duplicate tab when a VoiceLink tab exists", () => {
  const start = source.indexOf('self.addEventListener("notificationclick"');
  const end = source.indexOf("\nasync function vlReadPushes()", start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  const existingBranch = handler.indexOf("if(existing){");
  const noExistingBranch = handler.indexOf("// No app tab exists:");
  assert.ok(existingBranch >= 0 && noExistingBranch > existingBranch);
  const existingPath = handler.slice(existingBranch, noExistingBranch);
  assert.match(existingPath, /existing\.postMessage\(\{type:"VL_NOTIFICATION_CLICKED",data\}\)/);
  assert.match(existingPath, /await existing\.focus\(\)/);
  assert.match(existingPath, /return;/);
  assert.doesNotMatch(existingPath, /clients\.openWindow\(/);
});


test("push lookup diagnoses missing display name without rejecting a valid active contact", () => {
  const lookup = source.match(/async function vlFindActiveContact\([\s\S]*?\n\}/)?.[0] || "";
  assert.match(lookup, /displayNamePresent/);
  assert.match(lookup, /displayNameLength/);
  assert.match(source, /nameSource/);
  assert.match(source, /senderName/);
});
