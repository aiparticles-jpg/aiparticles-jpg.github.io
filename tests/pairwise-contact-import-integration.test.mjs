import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

function extractFunction(name, nextName) {
  const start = app.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `Missing app function: ${name}`);
  const end = app.indexOf(`async function ${nextName}(`, start + 1);
  assert.notEqual(end, -1, `Missing boundary function: ${nextName}`);
  return app.slice(start, end).trim();
}

const refreshSource = extractFunction("refreshContactNameState", "saveImportedPairwiseContact");
const saveSource = extractFunction("saveImportedPairwiseContact", "importContactFromInput");
const importSource = extractFunction("importContactFromInput", "stopQrScan");

function runInContext(source, context, expression) {
  return vm.runInNewContext(`${source}\n;${expression}`, context);
}

function makeRefreshContext({ contacts, state, invitation = { invitation_id: "invite" }, name = "Дамир", previewSurrogate = null }) {
  const ui = { status: "", error: false, buttonUpdates: 0, debug: [] };
  const context = {
    contactNameLookupRevision: 0,
    currentPairwiseInvitation: invitation,
    matchingPairwiseContact: null,
    pairwiseNameConflict: false,
    els: { contactName: { value: name } },
    getLocalPairwiseContacts: async () => contacts,
    inspectPairwiseInvitation: async () => previewSurrogate,
    getSupabaseClient: () => ({}),
    resolvePairwiseContactNameState: ({ targetSurrogate }) => {
      if (state instanceof Error) throw state;
      const bySurrogate = targetSurrogate ? contacts.find(item => item.contact_surrogate === targetSurrogate) : null;
      return bySurrogate ? { existingContact: bySurrogate, nameConflict: false } : state;
    },
    setContactNameStatus: (message, error = false) => { ui.status = message; ui.error = error; },
    updateImportContactButton: () => { ui.buttonUpdates++; },
    debug: message => ui.debug.push(message)
  };
  return { context, ui };
}

test("actual app refreshContactNameState handles an existing contact without ReferenceError", async () => {
  const contact = { contact_surrogate: "surrogate", display_name: "Дамир" };
  const { context, ui } = makeRefreshContext({
    contacts: [contact],
    state: { existingContact: contact, nameConflict: false }
  });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, contact);
  assert.equal(context.pairwiseNameConflict, false);
  assert.equal(ui.status, "Этот контакт уже существует под именем «Дамир».");
  assert.equal(ui.error, false);
});

test("actual app refresh resolves an existing pair by server preview when invitation ID changed", async () => {
  const contact = {
    contact_surrogate: "stable-existing-surrogate",
    display_name: "Дамир",
    local_is_canonical_a: true
  };
  const { context, ui } = makeRefreshContext({
    contacts: [contact],
    state: { existingContact: null, nameConflict: true },
    invitation: { invitation_id: "a-different-invitation-id" },
    previewSurrogate: "stable-existing-surrogate"
  });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, contact);
  assert.equal(context.pairwiseNameConflict, false);
  assert.equal(ui.status, "Этот контакт уже существует под именем «Дамир».");
});

test("actual app refreshContactNameState fails closed when contact lookup throws", async () => {
  const { context, ui } = makeRefreshContext({ contacts: [], state: new Error("IndexedDB unavailable") });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Не удалось проверить имя контакта. Повторите проверку.");
  assert.equal(ui.error, true);
});

function makeImportContext({ contacts, latestContacts = contacts, redeemedContact, conflict = false, invitation = { invitation_id: "new-invite" }, name = "Новый контакт" }) {
  const ui = { saved: [], status: "", error: false, buttonUpdates: 0, redemptionCalls: 0 };
  const context = {
    importingContact: false,
    pairwiseNameConflict: false,
    contact: null,
    currentPairwiseInvitation: invitation,
    pendingRedeemedPairwiseContact: null,
    els: { contactName: { value: name }, contactPackage: { value: "https://example.test/#contact=payload" }, qrStatus: {} },
    getCurrentSignalingIdentity: async () => ({}),
    decodePairwiseInvitationInput: () => invitation,
    saveIssuedPairwiseInvitation: async id => { ui.savedInvitations = [...(ui.savedInvitations || []), id]; },
    getLocalPairwiseContacts: async () => {
      ui.listCalls = (ui.listCalls || 0) + 1;
      return ui.listCalls === 1 ? contacts : latestContacts;
    },
    choosePairwiseContactDisplayName: ({ requestedName, existingContact, keepExistingName }) =>
      keepExistingName ? existingContact.display_name : requestedName,
    resolveRedeemedPairwiseContact: async (...args) => { ui.redemptionCalls++; ui.resolutionLocalContacts = args[3]; return redeemedContact; },
    getSupabaseClient: () => ({}),
    hasPairwiseContactNameConflict: (...args) => { ui.nameConflictArgs = args; return conflict; },
    saveImportedPairwiseContact: async (contact, displayName) => { ui.saved.push({ contact, displayName }); },
    setContactNameStatus: (message, error = false) => { ui.status = message; ui.error = error; },
    updateImportContactButton: () => { ui.buttonUpdates++; },
    formatPairwiseContactError: (error, fallback) => error?.message === "existing_pairwise_contact_not_found_locally" ? fallback : (error?.message || fallback),
    setInlineStatus: (_element, message, error = false) => { ui.status = message; ui.error = error; }
  };
  return { context, ui };
}

test("actual app import function updates the same contact instead of redeeming again", async () => {
  const existing = {
    contact_surrogate: "existing-surrogate",
        display_name: "Дамир",
    local_is_canonical_a: true,
    shared_secret: "own-invite",
    permission_ciphertext: "encrypted-permission"
  };
  const { context, ui } = makeImportContext({ contacts: [existing], redeemedContact: null, invitation: { invitation_id: "own-invite" }, name: "Новое имя" });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 0);
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].contact, existing);
  assert.equal(ui.saved[0].displayName, "Новое имя");
});

test("actual app import function supports keep-existing-name action", async () => {
  const existing = { contact_surrogate: "existing-surrogate", display_name: "Дамир", local_is_canonical_a: true, shared_secret: "own-invite" };
  const { context, ui } = makeImportContext({ contacts: [existing], redeemedContact: null, invitation: { invitation_id: "own-invite" }, name: "Новое имя" });
  await runInContext(importSource, context, "importContactFromInput({keepExistingName:true})");
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].displayName, "Дамир");
  assert.equal(ui.redemptionCalls, 0);
});

test("actual app import function redeems and saves a new contact when its name is free", async () => {
  const newContact = { contact_surrogate: "new-surrogate", display_name: "Новый контакт", local_is_canonical_a: false, shared_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].contact, newContact);
  assert.equal(ui.saved[0].displayName, "Новый контакт");
  assert.deepEqual(ui.savedInvitations, ["new-invite"]);
});

test("actual app passes its local contact snapshot to redemption resolution", async () => {
  const existing = {
    contact_surrogate: "stable-existing-surrogate",
        local_is_canonical_a: false,
    shared_secret: "S".repeat(43),
    permission_ciphertext: "old-permission"
  };
  const redeemed = {
    contact_surrogate: "stable-existing-surrogate",
    local_is_canonical_a: false,
    shared_secret: "S".repeat(43),
    permission_ciphertext: "new-permission"
  };
  const contacts = [existing];
  const { context, ui } = makeImportContext({ contacts, redeemedContact: redeemed,
    invitation: { invitation_id: "repeat-invite" } });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.resolutionLocalContacts, contacts);
  assert.equal(ui.saved[0].contact.permission_ciphertext, "new-permission");
  assert.equal(ui.saved[0].contact.shared_secret, "S".repeat(43));
});

test("actual app excludes the resolved existing contact from the final name-collision check", async () => {
  const existing = {
    contact_surrogate: "stable-existing-surrogate",
    local_is_canonical_a: false,
    shared_secret: "S".repeat(43),
    display_name: "Дамир"
  };
  const redeemed = { ...existing, permission_ciphertext: "new-permission" };
  const { context, ui } = makeImportContext({
    contacts: [existing],
    redeemedContact: redeemed,
    invitation: { invitation_id: "new-invite-for-same-pair" },
    name: "Дамир"
  });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].contact.shared_secret, "S".repeat(43));
  assert.equal(ui.nameConflictArgs[2], "stable-existing-surrogate");
});

test("actual app rebases a redeemed pair on the latest local E2EE secret before saving", async () => {
  const existing = {
    contact_surrogate: "stable-existing-surrogate",
    local_is_canonical_a: true,
    shared_secret: "O".repeat(43),
    permission_ciphertext: "old-permission",
    display_name: "Дамир"
  };
  const redeemed = {
    contact_surrogate: "stable-existing-surrogate",
    local_is_canonical_a: true,
    shared_secret: "N".repeat(43),
    permission_ciphertext: "new-permission"
  };
  const { context, ui } = makeImportContext({
    contacts: [],
    latestContacts: [existing],
    redeemedContact: redeemed,
    name: "Дамир"
  });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].contact.shared_secret, "O".repeat(43));
  assert.equal(ui.saved[0].contact.permission_ciphertext, "new-permission");
  assert.equal(ui.saved[0].contact.local_is_canonical_a, true);
});

test("actual app refuses to save an existing pair when its local E2EE secret is missing", async () => {
  const redeemed = {
    contact_surrogate: "stable-existing-surrogate",
    local_is_canonical_a: true,
    permission_ciphertext: "new-permission"
  };
  const { context, ui } = makeImportContext({
    contacts: [],
    latestContacts: [],
    redeemedContact: redeemed,
    name: "Контакт"
  });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.status, "Не удалось добавить или обновить контакт. Повторите попытку.");
});

test("actual app import function refuses a name occupied after redemption and keeps the redeemed result pending", async () => {
  const newContact = { contact_surrogate: "new-surrogate", local_is_canonical_a: false, shared_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact, conflict: true });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 0);
  assert.equal(context.pendingRedeemedPairwiseContact, newContact);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Контакт с таким именем уже существует.");
  assert.equal(ui.error, true);
});

test("actual app save helper forwards existing contact credentials and role to the local store", async () => {
  const contact = {
    contact_surrogate: "a".repeat(16),
    permission_ciphertext: "encrypted-permission",
    shared_secret: "B".repeat(43),
    local_is_canonical_a: true,
  };
  const ui = { savedRecord: null };
  const context = {
    contact,
    pairwiseUiPeerId: () => "peer-ui-id",
    hashPairwiseInvitationId: async invitationId => createHash("sha256").update(invitationId).digest("hex"),
    savePairwiseContact: async record => { ui.savedRecord = record; return record; },
    publishPairwiseTypedMessageInWorker: async (saved, type, body, dedupeKey) => { assert.ok(ui.savedRecord, "link event must be sent after local persistence"); ui.linkMessage = { saved, type, body, dedupeKey }; },
    refreshContactOptions: async () => {},
    els: {
      contactPackage: { value: "" }, contactName: { value: "" },
      contactList: { querySelectorAll: () => [] }
    },
    updatePasteContactButton: () => {},
    closeAddContactScreen: () => {},
    clearError: () => {},
    setContactNameStatus: () => {},
    debug: () => {},
    currentPairwiseInvitation: {},
    matchingPairwiseContact: contact,
    pairwiseNameConflict: false,
    pendingRedeemedPairwiseContact: null
  };
  await runInContext(saveSource, context, 'saveImportedPairwiseContact(contact, "Новое имя", "C".repeat(43))');
  assert.deepEqual(
    Object.keys(ui.savedRecord).sort(),
    ["contact_surrogate", "display_name", "local_is_canonical_a", "permission_ciphertext", "shared_secret"].sort()
  );
  assert.equal(ui.savedRecord.permission_ciphertext, "encrypted-permission");
  assert.equal(ui.savedRecord.shared_secret, "B".repeat(43));
  assert.equal(ui.savedRecord.local_is_canonical_a, true);
  assert.equal(ui.linkMessage.type, "PAIRWISE_CONTACT_LINKED");
  assert.equal(JSON.stringify(ui.linkMessage.body), JSON.stringify({ invitation_id: "C".repeat(43) }));
  assert.equal(Object.keys(ui.linkMessage.body).length, 1);
  assert.equal(ui.linkMessage.dedupeKey, "pairwise-contact-linked:" + "C".repeat(43));
});


test("failed local contact persistence never sends PAIRWISE_CONTACT_LINKED", async () => {
  let sent = false;
  const context = {
    contact: { contact_surrogate: "a".repeat(16) },
    savePairwiseContact: async () => { throw new Error("local_save_failed"); },
    debug: () => {},
    publishPairwiseTypedMessageInWorker: async () => { sent = true; }
  };
  await assert.rejects(runInContext(saveSource, context,
    'saveImportedPairwiseContact(contact, "Контакт", "B".repeat(43))'), /local_save_failed/);
  assert.equal(sent, false);
});

test("contact import screen exposes the agreed controls and wires real input/button handlers", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="contact-name-status"[^>]*role="status"/);
  assert.ok(html.includes('id="import-contact"') && html.includes("<span>Сохранить</span>"));
  assert.ok(html.includes('id="update-contact-keep-name"') && html.includes("Обновить, не меняя имя</button>"));

  assert.ok(app.includes('els.contactName.addEventListener("input",()=>{void refreshContactNameState()});'));
  assert.ok(app.includes('els.importContact.addEventListener("click",()=>{void (async()=>{await requestPushPermissionForAction("add_contact");await importContactFromInput()})()});'));
  assert.ok(app.includes('$("update-contact-keep-name").addEventListener("click",()=>{void (async()=>{await requestPushPermissionForAction("update_contact");await importContactFromInput({keepExistingName:true})})()});'));
  assert.ok(app.includes("els.importContact.disabled=importingContact||!hasInvitation||pairwiseNameConflict"));
  assert.ok(app.includes('keepNameButton.classList.toggle("hidden",!different)'));
});

test("local-store update merges existing credentials and push bootstrap state instead of dropping them", async () => {
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  const start = store.indexOf("export async function savePairwiseContact");
  const end = store.indexOf("export async function getPairwiseContact", start);
  assert.ok(start >= 0 && end > start, "savePairwiseContact implementation must exist");
  const implementation = store.slice(start, end);
  assert.ok(implementation.includes("existing?.permission_ciphertext"));
  assert.ok(implementation.includes("existing?.shared_secret"));
  assert.ok(implementation.includes("existing?.local_is_canonical_a"));
  assert.ok(!implementation.includes("invitation_key_hash"));
  assert.ok(implementation.includes("push_bootstrap_sent_at"));
});


test("issued invitation local contact name is stored and applied when the peer links back", async () => {
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  const runtime = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const resolver = await readFile(new URL("../js/pairwise-unlinked-contact-v2.mjs", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.ok(store.includes("saveIssuedPairwiseInvitation(invitationId, localContactName, keyMaterial = null)"));
  assert.match(store, /record\.local_contact_name = localContactName/);
  assert.ok(app.includes("saveIssuedPairwiseInvitation(invitationPackage.invitation_id,inviteContactName||undefined,invitationPackage.creator_key_material)"));
  assert.match(app, /outgoing_rotation_required/);
  assert.match(runtime, /resolveUnlinkedPairwiseContactV2/);
  assert.match(resolver, /const candidates = issued\.filter\(item =>/);
  assert.match(resolver, /creator_public_key/);
  assert.match(resolver, /creator_private_key/);
  assert.match(resolver, /decryptPairwiseRotationHeaderV2/);
  assert.match(resolver, /display_name: match\.invitation\.local_contact_name/);
  assert.match(runtime, /invitationIdToDelete: message\.type === "PAIRWISE_CONTACT_LINKED"/);
  assert.match(runtime, /local-store\.js\?v=81/);
  assert.match(app, /sharedworker-inbox-runtime\.js\?v=139/);
  assert.match(app, /pairwise-invitation-flow-v2\.mjs\?v=21/);
});

test("actual app import accepts an empty name and defers its generated name to local save", async () => {
  const newContact = { contact_surrogate: "new-surrogate", local_is_canonical_a: false, shared_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact, name: "" });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].displayName, "");
});
