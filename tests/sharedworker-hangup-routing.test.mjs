import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const runtime = readFileSync(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const processor = readFileSync(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
const app = readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
const callDomain = readFileSync(new URL("../js/pairwise-call-domain-v2.mjs", import.meta.url), "utf8");
const contactNameDomain = readFileSync(new URL("../js/pairwise-contact-name-domain.mjs", import.meta.url), "utf8");
const localStore = readFileSync(new URL("../js/local-store.js", import.meta.url), "utf8");

test("pairwise call domain accepts the complete v2 call control vocabulary", () => {
  for (const type of ["call_offer", "call_answer", "call_reject", "call_cancel", "call_ice", "call_hangup"]) {
    assert.match(callDomain, new RegExp('"' + type + '"'));
  }
  assert.match(callDomain, /export function validatePairwiseCallMessage/);
  assert.match(callDomain, /export function reducePairwiseCallSignal/);
});

test("pairwise Inbox processor routes call controls to the authenticated call reducer", () => {
  assert.match(processor, /const PAIRWISE_CALL_TYPES = new Set\(\["call_offer", "call_answer", "call_reject", "call_cancel", "call_ice", "call_hangup"\]\)/);
  assert.match(processor, /PAIRWISE_CALL_TYPES\.has\(message\.type\)[\s\S]*?deps\.handleCallMessage/);
  assert.match(runtime, /handleCallMessage: \(\{ contact, row, message \}\) => serializePairwiseCallSignal\([\s\S]*?reducePairwiseCallSignalAcrossContacts/);
  assert.match(runtime, /broadcast\("PAIRWISE_CALL_EVENT"/);
});

test("page receives only pairwise call events and applies them to the selected call tab", () => {
  assert.match(app, /message\.type==="PAIRWISE_CALL_EVENT"[\s\S]*?handlePairwiseCallEvent\(message\)/);
  assert.match(app, /async function handlePairwiseCallEvent\(message\)[\s\S]*?message\?\.protocolVersion!==2/);
  assert.match(app, /message\.action==="ring"[\s\S]*?acquirePairwiseCallTabLock\(contact\.contact_surrogate\)/);
  assert.doesNotMatch(app, /PROCESS_SIGNALING_INBOX_EVENT|PROCESS_INBOX_RECORD|state\.secure/);
});

test("bootstrap cache-busts the current pairwise app module", () => {
  const bootstrap = readFileSync(new URL("../js/bootstrap.js", import.meta.url), "utf8");
  assert.equal((bootstrap.match(/import\("\.\/app\.js\?v=\d+"\)/g) || []).length, 2);
});

test("index cache-busts bootstrap after its app import changes", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /bootstrap\.js\?v=\d+/);
  assert.ok(!html.includes("bootstrap.js?v=31"));
});

test("normal startup enables multiple pairwise tabs when SharedWorker and Web Locks are available", () => {
  const bootstrap = readFileSync(new URL("../js/bootstrap.js", import.meta.url), "utf8");
  assert.match(bootstrap, /const forceDedicated = search.get\("worker"\) === "dedicated"/);
  assert.match(bootstrap, /const sharedMultiTabSupported = !forceDedicated && typeof SharedWorker === "function" && !!navigator\.locks\?\.request/);
  assert.match(bootstrap, /if \(testMultiTab \|\| sharedMultiTabSupported\)/);
  assert.match(bootstrap, /if \(!navigator\.locks\?\.request\)/);
});

test("pairwise contact import uses stable identity, normalized names, and fail-closed validation", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /Обновить, не меняя имя/);
  assert.match(app, /resolvePairwiseContactNameState\(\{invitation,invitationHash,contacts,name,targetSurrogate\}\)/);
  assert.match(app, /pairwiseNameConflict=!existingLocalContact&&!!state\.nameConflict/);
  assert.match(app, /else if\(!existingLocalContact&&pairAlreadyExists\)\{/);
  assert.match(app, /Связь уже существует на сервере/);
  assert.match(app, /else if\(!pairAlreadyExists&&state\.nameConflict\)\{/);
  assert.doesNotMatch(app, /if\(existing\)\{\s*const currentName=existing\.display_name/);
  assert.doesNotMatch(app, /choosePairwiseContactDisplayName/);
  assert.match(app, /hasPairwiseContactNameConflict\(latestContacts,name,contact\.contact_surrogate\)/);
  assert.match(app, /pairwiseNameConflict=true;[\s\S]*?Не удалось проверить имя контакта/);
  assert.match(contactNameDomain, /normalize\("NFC"\)/);
  assert.match(contactNameDomain, /toLocaleLowerCase\("ru-RU"\)/);
  assert.doesNotMatch(app, /Этот контакт у вас уже существует/);
  assert.match(app, /openExistingPairwiseContact(refreshed||existingByPair)/);
  assert.match(app, /Контакт с таким именем уже существует\./);
  assert.match(localStore, /record\.push_bootstrap_sent_at = existing\.push_bootstrap_sent_at/);
  assert.match(localStore, /existing\?\.last_interaction_at/);
});
