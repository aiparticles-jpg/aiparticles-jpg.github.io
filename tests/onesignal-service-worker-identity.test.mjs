import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../OneSignalSDKWorker.js", import.meta.url), "utf8");
const start = source.indexOf("function vlIsContactUserId(value)");
const end = source.indexOf("\n}", start) + 2;
assert.ok(start >= 0 && end > start, "Service Worker must define the shared contact UUID validator");
const helper = source.slice(start, end);
const isContactUserId = vm.runInNewContext("(" + helper + ")");

const pairwiseHelperStart = source.indexOf("function vlIsPairwiseSurrogate(value)");
const pairwiseHelperEnd = source.indexOf("\n}", pairwiseHelperStart) + 2;
assert.ok(pairwiseHelperStart >= 0 && pairwiseHelperEnd > pairwiseHelperStart,
  "Service Worker must define the pairwise surrogate validator");
const isPairwiseSurrogate = vm.runInNewContext("(" + source.slice(pairwiseHelperStart, pairwiseHelperEnd) + ")");

test("pairwise notification identity validator accepts only 256-bit surrogate IDs", () => {
  assert.equal(isPairwiseSurrogate("a".repeat(64)), true);
  assert.equal(isPairwiseSurrogate("A".repeat(64)), false);
  assert.equal(isPairwiseSurrogate("67a312fc-d135-40f6-9b6c-b958c373e86b"), false);
  assert.equal(isPairwiseSurrogate("a".repeat(63)), false);
  assert.equal(isPairwiseSurrogate(null), false);
});

test("pairwise notification lookup uses the surrogate-keyed local store and validates pair context", () => {
  assert.ok(source.includes('const storeName=isPairwise?"pairwise_contacts":"contacts";'));
  assert.ok(source.includes('request=tx.objectStore(storeName).get(userId)'));
  assert.ok(source.includes('resolve(vlIsActivePairwiseContactRecord(userId,contact)'));
  assert.ok(source.includes('contact.conversation_context==="string"'));
  assert.ok(source.includes('{name:typeof contact.display_name==="string"?contact.display_name.trim():"",pairwise:true}'));
});

test("contact identity validator accepts Supabase Auth UUIDs", () => {
  assert.equal(isContactUserId("67a312fc-d135-40f6-9b6c-b958c373e86b"), true);
  assert.equal(isContactUserId("31ebe68c-faa7-4c2e-8363-5003c1556b97"), true);
});

test("contact identity validator rejects legacy hashes and malformed IDs", () => {
  assert.equal(isContactUserId("a".repeat(64)), false);
  assert.equal(isContactUserId("67a312fc-d135-40f6-9b6c-b958c373e86"), false);
  assert.equal(isContactUserId("not-a-user-id"), false);
  assert.equal(isContactUserId(null), false);
});

test("active-contact lookup requires a verified local Supabase contact record", () => {
  assert.ok(source.includes("async function vlFindActiveContact(userId)"));
  assert.ok(source.includes("if(!isPairwise&&!vlIsContactUserId(userId))return null;"));
  assert.ok(source.includes("contact.user_id===userId"));
  assert.ok(source.includes('/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id)'));
  assert.ok(source.includes("resolve(vlIsActiveContactRecord(userId,contact)?contact:null)"));
  assert.ok(source.includes('data.event==="new_message"&&vlIsPairwiseSurrogate(data.sender_id)'));
  assert.ok(!source.includes('data.event==="new_message"&&(vlIsContactUserId'));
});

test("unknown or deleted contacts are suppressed before every notification path", () => {
  const gate = source.indexOf("let activeContact=null;");
  const show = source.indexOf("await vlShowCustomNotification(data,activeContact);");
  const fallback = source.indexOf("self.registration.showNotification(vlNotificationTitle(data,activeContact?.name||\"\")");
  assert.ok(gate >= 0 && show > gate && fallback > show);
  const block = source.slice(gate, source.indexOf("try{", gate));
  assert.match(block, /if\(data\.event!==\"contact_request\"\)/);
  assert.match(block, /if\(!activeContact\)[\s\S]*?return;/);
  assert.match(block, /vlFindActiveContact\(data\.sender_id\)/);
});


test("notification click never opens a duplicate tab when a VoiceLink tab exists", () => {
  const start = source.indexOf('self.addEventListener("notificationclick"');
  const end = source.indexOf("\nasync function vlReadPushes()", start);
  assert.ok(start >= 0 && end > start, "notification click handler must exist");
  const handler = source.slice(start, end);
  const existingBranch = handler.indexOf("if(existing){");
  const noExistingBranch = handler.indexOf("// No app tab exists:");
  assert.ok(existingBranch >= 0 && noExistingBranch > existingBranch);
  const existingPath = handler.slice(existingBranch, noExistingBranch);
  assert.match(existingPath, /existing\.postMessage\(\{type:"VL_NOTIFICATION_CLICKED",data\}\)/);
  assert.match(existingPath, /await existing\.focus\(\)/);
  assert.match(existingPath, /return;/);
  assert.doesNotMatch(existingPath, /clients\.openWindow\(/,
    "openWindow must only be reachable when no VoiceLink tab exists");
});

const uuidHelperStart = source.indexOf("function vlIsContactUserId(value)");
const uuidHelperEnd = source.indexOf("\n}", uuidHelperStart) + 2;
const activeRecordStart = source.indexOf("function vlIsActiveContactRecord(userId,contact)");
const activeRecordEnd = source.indexOf("\n}", activeRecordStart) + 2;
assert.ok(uuidHelperStart >= 0 && uuidHelperEnd > uuidHelperStart &&
  activeRecordStart >= 0 && activeRecordEnd > activeRecordStart,
  "Service Worker must expose the UUID validator and pure active-contact predicate");
const isActiveContactRecord = vm.runInNewContext("(() => { " +
  source.slice(uuidHelperStart, uuidHelperEnd) + ";" +
  source.slice(activeRecordStart, activeRecordEnd) +
  "; return vlIsActiveContactRecord; })()");

test("deleted contact is suppressed and re-adding the same identity restores eligibility", () => {
  const userId = "67a312fc-d135-40f6-9b6c-b958c373e86b";
  const restoredContact = { user_id: userId, invitation_id: "a".repeat(43), name: "Контакт" };
  assert.equal(isActiveContactRecord(userId, restoredContact), true);
  assert.equal(isActiveContactRecord(userId, undefined), false);
  assert.equal(isActiveContactRecord(userId, null), false);
  assert.equal(isActiveContactRecord(userId, { ...restoredContact, user_id: "31ebe68c-faa7-4c2e-8363-5003c1556b97" }), false);
  assert.equal(isActiveContactRecord(userId, { ...restoredContact, invitation_id: "" }), false);
});

const pairwiseActiveRecordStart = source.indexOf("function vlIsActivePairwiseContactRecord(surrogate,contact)");
const pairwiseActiveRecordEnd = source.indexOf("\n}", pairwiseActiveRecordStart) + 2;
assert.ok(pairwiseActiveRecordStart >= 0 && pairwiseActiveRecordEnd > pairwiseActiveRecordStart,
  "Service Worker must define the pairwise active-contact predicate");
const isActivePairwiseContactRecord = vm.runInNewContext("(() => { " +
  source.slice(pairwiseHelperStart, pairwiseHelperEnd) + ";" +
  source.slice(pairwiseActiveRecordStart, pairwiseActiveRecordEnd) +
  "; return vlIsActivePairwiseContactRecord; })()");

test("pairwise push is shown only while the exact surrogate and pair context remain in local storage", () => {
  const surrogate = "a".repeat(64);
  const context = "b".repeat(64);
  const record = { contact_surrogate: surrogate, conversation_context: context, display_name: "Damir" };
  assert.equal(isActivePairwiseContactRecord(surrogate, record), true);
  assert.equal(isActivePairwiseContactRecord(surrogate, undefined), false);
  assert.equal(isActivePairwiseContactRecord(surrogate, null), false);
  assert.equal(isActivePairwiseContactRecord("c".repeat(64), record), false);
  assert.equal(isActivePairwiseContactRecord(surrogate, { ...record, conversation_context: "bad" }), false);
});

test("Service Worker records actual push receipt before notification filtering", () => {
  const start = source.indexOf("async function vlHandlePush(event)");
  const end = source.indexOf('self.addEventListener("notificationclick"', start);
  assert.ok(start >= 0 && end > start, "push handler must exist");
  const handler = source.slice(start, end);
  const received = handler.indexOf('vlWriteLog("push_received"');
  const stored = handler.indexOf("vlStorePush(payload)");
  const appMessage = handler.indexOf('client.postMessage({type:"VL_PUSH_RECEIVED"})');
  const contactGate = handler.indexOf("let activeContact=null;");
  assert.ok(received >= 0 && stored > received && appMessage > stored && contactGate > appMessage,
    "receipt journal, durable payload storage, and app notification must precede contact/notification filtering");
  assert.match(handler, /push_store_failed/);
  assert.doesNotMatch(source, /push_receiver_test|VL_PUSH_TEST_RECEIVED|VL_PUSH_TEST_RECEIVER_ERROR|VL_SET_PUSH_RECEIVER_TEST/,
    "the separate receiver-test mode must stay removed");
});
