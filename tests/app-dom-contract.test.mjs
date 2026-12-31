import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("debug mode control exists in the page because app startup reads els.debugMode", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.match(app, /debugMode:\s*\$\("debug-mode"\)/);
  assert.match(html, /<input\b[^>]*\bid="debug-mode"/);
  assert.match(html, /id="debug-mode"[\s\S]{0,240}Режим отладки/);
});


test("foreground and restored pages do not trigger durable Inbox reads", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.doesNotMatch(app, /requestSupabaseInboxRecovery/);
  assert.doesNotMatch(app, /type:"RECOVER"/);
  assert.match(app, /document\.addEventListener\("visibilitychange"/);
  assert.match(app, /window\.addEventListener\("pageshow"/);
  assert.match(app, /retryCallMicrophoneAfterReturn\("visibilitychange"\)/);
  assert.match(app, /retryCallMicrophoneAfterReturn\("pageshow"\)/);
});


test("an accepted call retries a missing microphone when the page returns to foreground", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const webrtc = await readFile(new URL("../js/webrtc.js", import.meta.url), "utf8");

  assert.match(webrtc, /async retryMicrophone\(\)/);
  assert.match(webrtc, /if \(!this\.callAccepted\) return false/);
  assert.match(webrtc, /this\.callAccepted = true;[\s\S]{0,160}this\.setMicEnabled\(true\)/);
  assert.match(app, /async function retryCallMicrophoneAfterReturn\(reason\)/);
  assert.match(app, /webrtc\.retryMicrophone\(\)/);
  assert.match(app, /retryCallMicrophoneAfterReturn\("visibilitychange"\)/);
  assert.match(app, /retryCallMicrophoneAfterReturn\("pageshow"\)/);
  assert.match(app, /retryCallMicrophoneAfterReturn\("focus"\)/);
});


test("contact menu places edit before delete and header identity opens the same editor", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const menuStart = html.indexOf('id="contact-screen-menu"');
  const editItem = html.indexOf('id="open-contact-edit"', menuStart);
  const deleteItem = html.indexOf('id="open-contact-delete"', menuStart);
  assert.ok(menuStart >= 0 && editItem > menuStart && deleteItem > editItem,
    "Редактировать контакт must appear before Удалить контакт in the menu");
  assert.match(html, /<span id="contact-screen-avatar" class="contact-screen-avatar" role="button" tabindex="0"/);
  assert.match(html, /<span id="contact-screen-name" class="contact-screen-name" role="button" tabindex="0"/);
  assert.doesNotMatch(html, /contact-screen-edit-trigger/);
  assert.match(app, /for\(const trigger of \[els\.contactScreenAvatar,els\.contactScreenName\]\)[\s\S]*?trigger\.addEventListener\("click",openContactEditScreen\)/);
  assert.match(app, /trigger\.addEventListener\("keydown",event=>\{if\(event\.key==="Enter"\|\|event\.key===" "\)/);
});


test("pairwise-native contacts and v2 invitations are wired into the visible app", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.match(app, /decodePairwiseInvitationInput/);
  assert.doesNotMatch(app, /restoreIssuedPairwiseContactSecrets/);
  assert.match(app, /publishPairwiseTypedMessageInWorker\(savedContact,"PAIRWISE_CONTACT_LINKED"/);
  assert.match(app, /resolveRedeemedPairwiseContact/);
  assert.match(app, /getLocalPairwiseContacts\(\)/);
  assert.match(app, /function pairwiseUiPeerId\(contactSurrogate\)/);
  assert.match(app, /function isPairwiseUiPeer\(peerId\)/);
  assert.match(app, /if\(pairwiseContact\)\{[\s\S]*?publishPairwiseMessageInWorker/);
  assert.match(app, /if\(!state\.pairwiseCall\)[\s\S]*?resolvePairwiseUiContact[\s\S]*?startPairwiseCall/);
  assert.doesNotMatch(app, /contact-exchange\.js/);
});

test("pairwise activity and version checks are updated on tab activation", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");

  assert.match(store, /export async function touchPairwiseContactActivity/);
  assert.ok(app.includes("touchPairwiseContactActivity(message.contactSurrogate)"));
  assert.ok(app.includes("window.addEventListener(\"focus\",handleAppVersionTabActivation)"));
  assert.ok(app.includes("APP_VERSION_CHECK_INTERVAL_MS=24*60*60*1000"));
  assert.ok(app.includes("async function checkPublishedAppVersion(force=false)"));
  assert.ok(app.includes("void checkPublishedAppVersion(true)"));
  assert.ok(!app.includes("setInterval(handleAppVersionTabActivation"));
});

test("pairwise calls use the v2 Inbox transport and same-contact tab ownership", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const signaling = await readFile(new URL("../js/pairwise-call-signaling-v2.mjs", import.meta.url), "utf8");

  assert.match(app, /import \{ createPairwiseCallSignalingTransport \} from "\.\/pairwise-call-signaling-v2\.mjs(?:\?v=\d+)?"/);
  assert.match(app, /import \{ acquirePairwiseCallTabLock \} from "\.\/pairwise-call-lock-v2\.mjs(?:\?v=\d+)?"/);
  assert.match(app, /async function handlePairwiseCallEvent\(message\)[\s\S]*?message\?\.protocolVersion!==2/);
  assert.match(app, /message\.action==="ring"[\s\S]*?acquirePairwiseCallTabLock\(contact\.contact_surrogate\)/);
  assert.match(app, /async function startPairwiseCall\(contact,peerId,answering=false\)[\s\S]*?publishPairwiseTypedMessageInWorker\(contact,type,body\)/);
  assert.match(app, /async function connect\(\)[\s\S]*?if\(!state\.pairwiseCall\)[\s\S]*?resolvePairwiseUiContact[\s\S]*?startPairwiseCall/);
  assert.match(app, /if\(pairwiseCall&&\(notifyPeer\|\|failure\)&&!remote\)\{[\s\S]*?sendControl\(type,/);
  assert.match(app, /message\.messageType==="call_cancel"[\s\S]*?queuePairwiseCallPush\(contact,"call_cancelled",message\.callId/);
  assert.doesNotMatch(app, /const pushEvent=type==="call_reject"\?"call_ignored":"call_ended"/);
  assert.doesNotMatch(app, /sendPairwisePush\(pairwiseCall\.contact/);
  assert.match(signaling, /Worker-backed publish\(type, body\)/);
  assert.doesNotMatch(signaling, /peerId|recipient_id|sender_id|user_id/);
});

test("active app boots and routes contacts exclusively through pairwise v2", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /migrateAllLegacyContactsToPairwise|migrateContactsToSupabaseIdentity|migrateLegacyDataToPairwise/);
  assert.match(app, /async function refreshContactOptions\(selectUserId=""\)[\s\S]*?const pairwiseContacts=await getLocalPairwiseContacts\(\)/);
  assert.doesNotMatch(app, /const subscribed=await subscribeForUser\(state\.me\)/);
  assert.match(app, /const contacts=await getLocalPairwiseContacts\(\)[\s\S]*?startSupabaseInbox\(\)/);
  assert.match(app, /Старый протокол отправки отключён/);
  assert.doesNotMatch(app, /sendPushEventToContact\(peer,"new_message"/);
  assert.doesNotMatch(app, /supabaseInboxChannel=subscribeSupabaseInbox/);
  assert.match(app, /Старый UUID-транспорт отключён/);
  const inboxBootstrap = app.slice(app.indexOf("async function startSupabaseInbox"), app.indexOf("function formatInvitationAge"));
  const pairwiseResolver = app.slice(app.indexOf("async function resolvePairwiseUiContact"), app.indexOf("async function sendPairwisePush("));
  assert.doesNotMatch(pairwiseResolver, /mapLegacyPairwiseContacts|SupabaseSecureSignaling|legacy_user_id/);
  const notificationRouter = app.slice(app.indexOf("async function openChatFromNotification"), app.indexOf("function closeContactEditScreen"));
  assert.match(notificationRouter, /if\(!isPairwiseUiPeer\(senderId\)\)return false/);

});


test("each diagnostic journal has an independent contact-style text search", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  for (const id of ["debug-log-search", "sw-debug-log-search"]) assert.match(html, new RegExp('id="' + id + '"'));
  for (const id of ["debug-log-search-clear", "sw-debug-log-search-clear"]) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /class="contacts-search diagnostic-log-search"/);
  assert.match(app, /const diagnosticLogSources=new WeakMap\(\)/);
  assert.match(app, /function renderDiagnosticLog\(element,searchInput,clearButton\)/);
  assert.match(app, /toLocaleLowerCase\("ru"\)/);
  assert.match(app, /els\.debugLogSearch\.addEventListener\("input"/);
  assert.match(app, /els\.swDebugLogSearch\.addEventListener\("input"/);
});


test("checked invitation-name option persists the response name into the local profile", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const saveStart = app.indexOf("async function saveImportedPairwiseContact(");
  const saveEnd = app.indexOf("async function importContactFromInput(", saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart, "pairwise import save function must exist");
  const saveFunction = app.slice(saveStart, saveEnd);

  assert.match(html, /<input id="save-response-display-name" type="checkbox"/);
  assert.match(html, /id="profile-display-name"/);
  assert.match(saveFunction, /if\s*\(\s*els\.saveResponseDisplayName\.checked\s*&&\s*responseDisplayName\s*\)/,
    "the opt-in checkbox must gate profile persistence");
  assert.match(saveFunction, /els\.profileDisplayName\.value\s*=\s*responseDisplayName/,
    "the accepted response name must update the profile field");
  assert.match(saveFunction, /persistProfileDisplayName\(\)/,
    "the accepted response name must use the existing profile persistence function");
  const importStart = app.indexOf("async function importContactFromInput(");
  const importEnd = app.indexOf("async function ", importStart + 1);
  const importFunction = app.slice(importStart, importEnd);
  assert.match(importFunction, /els\.responseDisplayName\.value\s*\|\|\s*getProfileDisplayName\(\)/,
    "redemption must reuse an existing profile name when the optional response field is hidden");
});


test("Edit Contact allows saving the unchanged name and labels the action simply Save", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const updateStart = app.indexOf("function updateCallButtons()");
  const updateEnd = app.indexOf("function setBusy", updateStart);
  assert.ok(updateStart >= 0 && updateEnd > updateStart, "contact action state updater must exist");
  const updateFunction = app.slice(updateStart, updateEnd);
  assert.doesNotMatch(updateFunction, /editContactName\.value\.trim\(\)===originalEditContactName/,
    "unchanged contact name must not disable Save");
  assert.match(html, /id="save-contact-name"[\s\S]{0,600}<span class="button-label">Сохранить<\/span>/,
    "Edit Contact action must be labelled Сохранить");
});

test("incoming call round actions share one caption style without per-button overrides", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const sharedCaption = css.match(/\.call-screen-stage \.contact-call-actions \.call-round-action::after\s*\{([^}]+)\}/);
  assert.ok(sharedCaption, "round call actions must have one shared caption rule");
  assert.match(sharedCaption[1], /top:\s*76px/);
  assert.match(sharedCaption[1], /font-size:\s*12px/);
  assert.doesNotMatch(css, /#dismiss-incoming\.call-dismiss-action::after/,
    "hide-call caption must not have a dedicated per-button style");
  assert.match(html, /id="dismiss-incoming" class="[^"]*call-round-action/,
    "hide-call control must use the shared round-action class");
  const compactCaptions = css.match(/\.call-screen-stage \.contact-call-actions \.call-round-action::after,[\s\S]*?\.call-hangup-action::after\{([^}]+)\}/);
  assert.ok(compactCaptions, "compact call captions must use the shared mobile caption rule");
  assert.match(compactCaptions[1], /top:\s*76px/);
  assert.match(compactCaptions[1], /font-size:\s*11px/);
});


test("profile is limited to the display name; invitation creation lives under More contacts", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const profileStart = html.indexOf('id="profile-screen"');
  const profileEnd = html.indexOf("</section>", profileStart);
  assert.ok(profileStart >= 0 && profileEnd > profileStart);
  const profile = html.slice(profileStart, profileEnd);
  assert.match(profile, /id="profile-display-name"/);
  assert.doesNotMatch(profile, /invite-tools|create-invite|invite-contact-name/);
  assert.match(profile, /id="enable-push"/, "Push opt-in belongs to the profile notification settings");
  assert.match(html, /id="more-contacts-create-invite"/);
  assert.match(app, /els\.moreContactsCreateInvite\.addEventListener\("click",handleCreateInvitationClick\)/);
  assert.doesNotMatch(app, /els\.createInvite|invitationReturnTarget|profileInvitationCreationQueue/);
});

test("startup never migrates an existing IndexedDB schema", async () => {
  const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  assert.doesNotMatch(bootstrap, /CLEAN_INSTALL_MARKER|resetBrowserStorageOnce|indexedDB\.deleteDatabase/);
  assert.match(store, /const DB_VERSION = 1/);
  assert.match(store, /indexedDB\.open\(DB_NAME, DB_VERSION\)/);
  assert.match(store, /request\.onupgradeneeded = \(\) =>/);
  assert.doesNotMatch(store, /event\.oldVersion|deleteObjectStore|pairwise_quarantine/);
  assert.doesNotMatch(store, /indexedDB\.deleteDatabase/);
});


test("WebRTC lifecycle tolerates the removed transport label", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /if\(els\.transport\)els\.transport\.textContent="Прямой WebRTC \/ P2P"/);
  assert.match(app, /if\(els\.transport\)els\.transport\.textContent="WebRTC: соединение не установлено"/);
  assert.match(app, /if\(els\.transport\)els\.transport\.textContent="Не выбран"/);
});

test("contact chat has no inline diagnostics section; diagnostics remain on the main screen", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");

  assert.match(html, /id="diagnostic-dock-button"/);
  assert.doesNotMatch(html, /contact-diagnostics-footer|contact-diagnostics-placeholder|contact-diagnostic-button|diagnostic-inline-action/);
  assert.doesNotMatch(app, /contactDiagnosticsFooter|contactDiagnosticsPlaceholder|contactDiagnosticButton/);
  assert.doesNotMatch(css, /contact-diagnostics-footer|contact-diagnostics-grid|diagnostic-inline-action/);
  assert.match(app, /els\.diagnosticDockButton\.addEventListener\("click",openDiagnosticScreen\)/);
});
