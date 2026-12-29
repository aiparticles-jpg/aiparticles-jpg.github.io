import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { validatePairwiseContactLinkedMessage } from "../js/pairwise-unlinked-contact-v2.mjs";
import { decodePairwiseInvitationInput } from "../js/pairwise-invitation-flow-v2.mjs";
import { runPairwiseContactImportStep } from "../js/pairwise-contact-import-diagnostics.mjs";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

function extractFunction(name, nextName) {
  const start = app.indexOf(`async function ${name}(`);
  assert.notEqual(start, -1, `Missing app function: ${name}`);
  const end = app.indexOf(`async function ${nextName}(`, start + 1);
  assert.notEqual(end, -1, `Missing boundary function: ${nextName}`);
  return app.slice(start, end).trim();
}

const refreshSource = extractFunction("refreshContactNameState", "saveImportedPairwiseContact");
const validateStart = app.indexOf("async function validateContactInvitation(");
const validateEnd = app.indexOf("function updatePasteContactButton(", validateStart);
assert.notEqual(validateStart, -1);
assert.notEqual(validateEnd, -1);
const validateSource = app.slice(validateStart, validateEnd).trim();
const extractStart = app.indexOf("function extractPairwiseInvitationFromText(");
const extractEnd = app.indexOf("async function validateContactInvitation(", extractStart);
assert.notEqual(extractStart, -1);
assert.notEqual(extractEnd, -1);
const extractSource = app.slice(extractStart, extractEnd).trim();
const saveSource = extractFunction("saveImportedPairwiseContact", "importContactFromInput");
const importSource = extractFunction("importContactFromInput", "stopQrScan");

function runInContext(source, context, expression) {
  return vm.runInNewContext(`${source}\n;${expression}`, context);
}


test("invitation text extraction finds the first valid URL inside surrounding message text", () => {
  const firstId = "A".repeat(43);
  const secondId = "B".repeat(43);
  const input = `Привет! Вот моя ссылка: https://example.test/#invitation=${firstId}. После неё текст и ещё одна https://example.test/#invitation=${secondId}`;
  const result = runInContext(extractSource, { decodePairwiseInvitationInput }, `extractPairwiseInvitationFromText(${JSON.stringify(input)})`);
  assert.equal(result.invitation_id, firstId);
});

test("invitation text extraction accepts http URLs and ignores surrounding text", () => {
  const invitationId = "C".repeat(43);
  const input = `Скопируй приглашение: http://example.test/#invitation=${invitationId} — спасибо!`;
  const result = runInContext(extractSource, { decodePairwiseInvitationInput }, `extractPairwiseInvitationFromText(${JSON.stringify(input)})`);
  assert.equal(result.invitation_id, invitationId);
});

test("invitation text extraction returns null when non-empty text contains no valid invitation URL", () => {
  const input = "Привет, вот текст, но ссылки-приглашения здесь нет.";
  const result = runInContext(extractSource, { decodePairwiseInvitationInput }, `extractPairwiseInvitationFromText(${JSON.stringify(input)})`);
  assert.equal(result, null);
});

function makeRefreshContext({ contacts, state, invitation = { invitation_id: "invite" }, name = "Дамир", previewSurrogate = null }) {
  const ui = { status: "", error: false, buttonUpdates: 0, debug: [] };
  const context = {
    contactNameLookupRevision: 0,
    currentPairwiseInvitation: invitation,
    matchingPairwiseContact: null,
    pairwiseNameConflict: false,
    els: { contactName: { value: name } },
    getLocalPairwiseContacts: async () => contacts,
    hashPairwiseInvitationId: async id => createHash("sha256").update(id).digest("hex"),
    inspectPairwiseInvitation: async () => previewSurrogate,
    decryptPairwiseInvitationPayload: async () => ({ creator_public_key: "unmatched-creator-public-key" }),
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
  assert.equal(ui.status, "Этот контакт уже существует: Дамир");
  assert.equal(ui.error, false);
});

test("actual app refresh recognizes a contact by its invitation fingerprint after key rotation", async () => {
  const invitation = {
    invitation_id: "stable-invitation-for-rotated-contact",
    invitation_payload_ciphertext: "v1.mock.iv.ciphertext"
  };
  const invitationHash = createHash("sha256").update(invitation.invitation_id).digest("hex");
  const contact = {
    contact_surrogate: "rotated-existing-surrogate",
    display_name: "Дамир",
    current_outgoing_secret: "R".repeat(43),
    invitation_hashes: [invitationHash]
  };
  const { context, ui } = makeRefreshContext({
    contacts: [contact],
    state: { existingContact: null, nameConflict: false },
    invitation
  });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.invitationHashAlreadyKnown, true);
  assert.equal(context.pairwiseNameConflict, false);
  assert.equal(ui.status, "");
  assert.equal(ui.error, false);
  assert.equal(ui.debug.length, 1);
  assert.match(ui.debug[0], /match=invitation_hash/);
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
  assert.equal(ui.status, "Этот контакт уже существует: Дамир");
  assert.equal(ui.error, false);
});

test("actual app refresh keeps Add enabled when the server pair exists but the local contact is missing", async () => {
  const { context, ui } = makeRefreshContext({
    contacts: [],
    state: { existingContact: null, nameConflict: false },
    invitation: { invitation_id: "fresh-recovery-invitation" },
    previewSurrogate: "abcdef0123456789"
  });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, false);
  assert.equal(ui.status, "Связь уже существует на сервере. Нажмите «Добавить», чтобы восстановить контакт.");
  assert.equal(ui.error, false);
  assert.equal(ui.buttonUpdates, 1);
});

test("actual app refresh still blocks a conflicting name during local contact recovery", async () => {
  const { context, ui } = makeRefreshContext({
    contacts: [{ contact_surrogate: "other-surrogate", display_name: "Занятое имя" }],
    state: { existingContact: null, nameConflict: true },
    invitation: { invitation_id: "fresh-recovery-invitation" },
    name: "Занятое имя",
    previewSurrogate: "abcdef0123456789"
  });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Контакт с таким именем уже существует.");
  assert.equal(ui.error, true);
});

test("actual app refresh matches an existing contact by the invitation creator key when its fingerprint is absent", async () => {
  const invitation = {
    invitation_id: "same-invitation-without-local-fingerprint",
    invitation_payload_ciphertext: "encrypted-payload"
  };
  const contact = {
    contact_surrogate: "legacy-existing-surrogate",
    display_name: "Дамир",
    peer_rsa_public_key: "same-creator-public-key"
  };
  const { context, ui } = makeRefreshContext({
    contacts: [contact],
    state: { existingContact: null, nameConflict: true },
    invitation
  });
  context.decryptPairwiseInvitationPayload = async (id, ciphertext) => {
    assert.equal(id, invitation.invitation_id);
    assert.equal(ciphertext, invitation.invitation_payload_ciphertext);
    return { creator_public_key: "same-creator-public-key" };
  };
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Контакт с таким именем уже существует.");
  assert.equal(ui.error, true);
  assert.ok(ui.debug.some(line => line.includes("match=none")));
});

test("actual app refresh matches the creator key retained on the inviter side after RSA rotation", async () => {
  const invitation = {
    invitation_id: "same-issued-invitation",
    invitation_payload_ciphertext: "encrypted-payload"
  };
  const contact = {
    contact_surrogate: "rotated-creator-side-contact",
    display_name: "Дамир",
    own_rsa_public_key: "newer-public-key",
    own_rsa_private_keys: [{ public_key: "original-invitation-public-key", private_key: {} }]
  };
  const { context } = makeRefreshContext({
    contacts: [contact],
    state: { existingContact: null, nameConflict: true },
    invitation
  });
  context.decryptPairwiseInvitationPayload = async () => ({ creator_public_key: "original-invitation-public-key" });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
});

test("actual app refreshContactNameState fails closed when contact lookup throws", async () => {
  const { context, ui } = makeRefreshContext({ contacts: [], state: new Error("IndexedDB unavailable") });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Не удалось проверить имя контакта. Повторите проверку.");
  assert.equal(ui.error, true);
});

test("own invitation lookup shows the specific self-acceptance explanation", async () => {
  const { context, ui } = makeRefreshContext({ contacts: [], state: new Error("cannot_redeem_own_invitation") });
  await runInContext(refreshSource, context, "refreshContactNameState()");
  assert.equal(context.matchingPairwiseContact, null);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Это ваше приглашение. Его может принять другой пользователь.");
  assert.equal(ui.error, true);
});

function makeValidateContext({ existingContact = null } = {}) {
  const ui = { opened: [], focused: false, nameScreenShown: false, statuses: [] };
  const classList = { add() {}, remove() {}, toggle() {} };
  const context = {
    contactInvitationLookupRevision: 1,
    lastValidatedContactInvitationId: null,
    currentPairwiseInvitation: null,
    allContacts: [],
    invitationHashAlreadyKnown: !!existingContact,
    contactInvitationLookupError: null,
    matchingPairwiseContact: null,
    pairwiseNameConflict: false,
    pendingRedeemedPairwiseContact: null,
    contactInvitationSyntaxError: "",
    els: {
      moreContactsScreen: { classList },
      ownInvitationScreen: { classList },
      addByInvitationScreen: { classList },
      addContactScreen: { classList },
      contactInvitationDetails: { classList },
      firstContactWelcome: { classList },
      contactInvitationEntry: { classList },
      qrStatus: {},
      contactPackage: { value: "https://example.test/#invitation=valid" },
      contactName: { value: "", focus: () => { ui.focused = true; } }
    },
    decodePairwiseInvitationInput: () => ({ invitation_id: "valid", display_name: "Контакт" }),
    extractPairwiseInvitationFromText: () => ({ invitation_id: "valid", display_name: "Контакт" }),
    updateImportContactButton: () => {},
    showAddContactNameScreen: () => { ui.nameScreenShown = true; },
    updateResponseDisplayNameSection: () => {},
    clearInlineStatus: () => {},
    setInlineStatus: (_el, message) => ui.statuses.push(message),
    setContactNameStatus: (_message, _error = false) => {},
    formatPairwiseContactError: (_error, fallback) => fallback,
    updateResponseDisplayNameSection: () => {},
    debug: () => {},
    refreshContactNameState: async () => existingContact,
    openExistingPairwiseContact: async (contact, revision, invitation) => {
      ui.opened.push(contact);
      assert.equal(revision, 2);
      assert.equal(invitation, context.currentPairwiseInvitation);
      return true;
    }
  };
  return { context, ui };
}

test("validating a URL for an existing local contact opens its card immediately", async () => {
  const existing = { contact_surrogate: "existing-surrogate" };
  const { context, ui } = makeValidateContext({ existingContact: existing });
  await runInContext(validateSource, context, 'validateContactInvitation(els.contactPackage.value, "Ручной ввод")');
  assert.equal(ui.opened.length, 1);
  assert.equal(ui.opened[0], existing);
  assert.equal(ui.focused, false, "existing contacts must not enter the new-contact name step");
});

test("validating a new invitation keeps the add-contact name step open", async () => {
  const { context, ui } = makeValidateContext();
  await runInContext(validateSource, context, 'validateContactInvitation(els.contactPackage.value, "Ручной ввод")');
  assert.equal(ui.opened.length, 0);
  assert.equal(ui.focused, true, "new invitations continue to the display-name field");
  assert.equal(ui.nameScreenShown, true, "a valid new invitation opens the separate Add Contact screen");
});

function makeImportContext({ contacts, latestContacts = contacts, redeemedContact, conflict = false, previewSurrogate = null, invitation = { invitation_id: "new-invite" }, name = "Новый контакт", saveFailure = null }) {
  const ui = { saved: [], status: "", error: false, buttonUpdates: 0, redemptionCalls: 0, debug: [] };
  const context = {
    runPairwiseContactImportStep,
    importingContact: false,
    getProfileDisplayName: () => "",
    pairwiseNameConflict: false,
    contact: null,
    currentPairwiseInvitation: invitation,
    matchingPairwiseContact: contacts.find(contact => contact.contact_surrogate === previewSurrogate) || null,
    invitationHashAlreadyKnown: contacts.some(contact => Array.isArray(contact.invitation_hashes) && contact.invitation_hashes.includes(createHash("sha256").update(invitation.invitation_id).digest("hex"))),
    pendingRedeemedPairwiseContact: null,
    els: { contactName: { value: name }, responseDisplayName: { value: "" }, contactPackage: { value: "https://example.test/#invitation=payload" }, qrStatus: {},
      contactList: { querySelectorAll: () => [{ dataset: { peer: ui.refreshedPeer } }] } },
    getCurrentSignalingIdentity: async () => ({}),
    decodePairwiseInvitationInput: () => invitation,
    hashPairwiseInvitationId: async id => createHash("sha256").update(id).digest("hex"),
    saveIssuedPairwiseInvitation: async id => { ui.savedInvitations = [...(ui.savedInvitations || []), id]; },
    getLocalPairwiseContacts: async () => {
      ui.listCalls = (ui.listCalls || 0) + 1;
      return ui.listCalls === 1 ? contacts : latestContacts;
    },
    choosePairwiseContactDisplayName: ({ requestedName, existingContact, keepExistingName }) =>
      keepExistingName ? existingContact.display_name : requestedName,
    resolveRedeemedPairwiseContact: async (...args) => { ui.redemptionCalls++; ui.resolutionLocalContacts = args[3]; return redeemedContact; },
    redeemExistingPairwiseInvitation: async (_supabase, invitation, contact) => { ui.redemptionCalls++; return { contact_surrogate: contact.contact_surrogate, invitation_hash: createHash("sha256").update(invitation.invitation_id).digest("hex") }; },
    appendPairwiseInvitationHash: async (surrogate, hash) => { ui.appendedFingerprint = { surrogate, hash }; return { ...contacts[0], invitation_hashes: [...(contacts[0].invitation_hashes || []), hash] }; },
    getSupabaseClient: () => ({}),
    inspectPairwiseInvitation: async () => previewSurrogate,
    appendPairwiseInvitationHash: async (surrogate, hash) => {
      ui.appendedFingerprint = { surrogate, hash };
      const existing = latestContacts.find(item => item.contact_surrogate === surrogate);
      return { ...existing, invitation_hashes: [...(existing?.invitation_hashes || []), hash] };
    },
    requestPushPermissionForAction: async action => { ui.pushActions = [...(ui.pushActions || []), action]; },
    pairwiseUiPeerId: surrogate => "pairwise:" + surrogate,
    refreshContactOptions: async peerId => { ui.refreshedPeer = peerId; },
    closeAddContactScreen: () => { ui.closedAdd = true; },
    openContactScreen: item => { ui.openedPeer = item.dataset.peer; },
    openExistingPairwiseContact: async contact => {
      const peerId = "pairwise:" + contact.contact_surrogate;
      await context.refreshContactOptions(peerId);
      context.closeAddContactScreen();
      context.openContactScreen({ dataset: { peer: peerId } });
      return true;
    },
    clearError: () => {},
    clearInlineStatus: () => {},
    debug: message => { ui.debug.push(message); },
    hasPairwiseContactNameConflict: (...args) => { ui.nameConflictArgs = args; return conflict; },
    saveImportedPairwiseContact: async (contact, displayName) => {
      if (saveFailure) return runPairwiseContactImportStep("save_local_contact", async () => { throw saveFailure; }, message => ui.debug.push(message));
      ui.saved.push({ contact, displayName });
    },
    setContactNameStatus: (message, error = false) => { ui.status = message; ui.error = error; },
    updateImportContactButton: () => { ui.buttonUpdates++; },
    formatPairwiseContactError: (error, fallback) => error?.message === "existing_pairwise_contact_not_found_locally" || error?.name === "QuotaExceededError" ? fallback : (error?.message || fallback),
    setInlineStatus: (_element, message, error = false) => { ui.status = message; ui.error = error; }
  };
  return { context, ui };
}

test("actual app import function refuses an invitation matching an existing local fingerprint", async () => {
  const invitationHash = createHash("sha256").update("own-invite").digest("hex");
  const existing = { contact_surrogate: "existing-surrogate", display_name: "Дамир", local_is_canonical_a: true, current_outgoing_secret: "rotated-key", invitation_hashes: [invitationHash] };
  const { context, ui } = makeImportContext({ contacts: [existing], redeemedContact: null, invitation: { invitation_id: "own-invite" } });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 0);
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.status, "");
  assert.equal(ui.openedPeer, "pairwise:existing-surrogate");
  assert.equal(ui.closedAdd, true);
  assert.deepEqual(ui.pushActions || [], []);
});

test("actual app redeems a new invitation for an existing pair and stores only its local fingerprint", async () => {
  const existing = { contact_surrogate: "abcdef0123456789", display_name: "Дамир", current_outgoing_secret: "R".repeat(43), local_is_canonical_a: true };
  const { context, ui } = makeImportContext({
    contacts: [existing],
    redeemedContact: null,
    previewSurrogate: "abcdef0123456789",
    invitation: { invitation_id: "new-invitation-id" }
  });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.appendedFingerprint.surrogate, "abcdef0123456789");
  assert.equal(ui.appendedFingerprint.hash, createHash("sha256").update("new-invitation-id").digest("hex"));
  assert.equal(ui.openedPeer, "pairwise:abcdef0123456789");
  assert.equal(ui.closedAdd, true);
  assert.deepEqual(ui.pushActions || [], []);
});

test("actual app records the precise missing-local-key failure after successful redemption", async () => {
  const redeemed = { contact_surrogate: "0123456789abcdef", local_is_canonical_a: true, pair_created: false };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: redeemed });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1, "server redemption must have succeeded");
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.status, "Не удалось добавить контакт. Повторите попытку.");
  assert.ok(ui.debug.some(line => line.includes("phase=validate_redeemed_contact failed") &&
    line.includes("error_message=existing_pairwise_contact_not_found_locally")));
});

test("actual app import function redeems and saves a new contact when its name is free", async () => {
  const newContact = { contact_surrogate: "new-surrogate", display_name: "Новый контакт", local_is_canonical_a: false, current_outgoing_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.deepEqual(ui.pushActions, ["add_contact"]);
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].contact, newContact);
  assert.equal(ui.saved[0].displayName, "Новый контакт");
  assert.deepEqual(ui.savedInvitations, ["new-invite"]);
});



test("actual app rejects a pair that appears locally between redemption and persistence", async () => {
  const redeemed = { contact_surrogate: "racing-surrogate", local_is_canonical_a: true, current_outgoing_secret: "N".repeat(43), pair_created: false, invitation_hash: "f".repeat(64) };
  const existing = { contact_surrogate: "racing-surrogate", local_is_canonical_a: true, current_outgoing_secret: "O".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], latestContacts: [existing], redeemedContact: redeemed });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 0);
  assert.equal(ui.openedPeer, "pairwise:racing-surrogate");
  assert.equal(ui.closedAdd, true);
  assert.equal(ui.status, "");
  assert.deepEqual(ui.pushActions || [], ["add_contact"]);
  assert.deepEqual(ui.savedInvitations || [], []);
  assert.equal(ui.appendedFingerprint.hash, "f".repeat(64));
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
  assert.equal(ui.status, "Не удалось добавить контакт. Повторите попытку.");
  assert.ok(ui.debug.some(line => line.includes("phase=validate_redeemed_contact failed")));
});

test("actual app import function refuses a name occupied after redemption and keeps the redeemed result pending", async () => {
  const newContact = { contact_surrogate: "new-surrogate", local_is_canonical_a: false, current_outgoing_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact, conflict: true });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 0);
  assert.equal(context.pendingRedeemedPairwiseContact, newContact);
  assert.equal(context.pairwiseNameConflict, true);
  assert.equal(ui.status, "Контакт с таким именем уже существует.");
  assert.equal(ui.error, true);
});

test("actual app save helper persists the invitation fingerprint even when redemption omitted it", async () => {
  const contact = {
    contact_surrogate: "a".repeat(16),
    permission_ciphertext: "encrypted-permission",
    current_outgoing_secret: "B".repeat(43),
    local_is_canonical_a: true,
  };
  const ui = { savedRecord: null };
  const context = {
    runPairwiseContactImportStep,
    contact,
    hashPairwiseInvitationId: async invitationId => createHash("sha256").update(invitationId).digest("hex"),
    pairwiseUiPeerId: () => "peer-ui-id",
    hashPairwiseInvitationId: async invitationId => createHash("sha256").update(invitationId).digest("hex"),
    savePairwiseContact: async record => { ui.savedRecord = record; return record; },
    publishPairwiseTypedMessageInWorker: async (saved, type, body, dedupeKey) => { assert.ok(ui.savedRecord, "link event must be sent after local persistence"); ui.linkMessage = { saved, type, body, dedupeKey }; },
    refreshContactOptions: async () => {},
    els: {
      contactPackage: { value: "" }, contactName: { value: "" },
      saveResponseDisplayName: { checked: true },
      profileDisplayName: { value: "" },
      contactList: { querySelectorAll: () => [] }
    },
    persistProfileDisplayName: () => { ui.persistedProfileName = context.els.profileDisplayName.value; },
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
  await runInContext(saveSource, context, 'saveImportedPairwiseContact(contact, "Новое имя", "C".repeat(43), "Профильное имя")');
  assert.deepEqual(
    Object.keys(ui.savedRecord).sort(),
    ["contact_surrogate", "display_name", "invitation_hashes", "local_is_canonical_a", "permission_ciphertext", "current_outgoing_secret"].sort()
  );
  assert.equal(ui.savedRecord.permission_ciphertext, "encrypted-permission");
  assert.equal(ui.savedRecord.current_outgoing_secret, "B".repeat(43));
  assert.equal(JSON.stringify(ui.savedRecord.invitation_hashes), JSON.stringify([createHash("sha256").update("C".repeat(43)).digest("hex")]));
  assert.equal(JSON.stringify(ui.savedRecord).includes("C".repeat(43)), false);
  assert.equal(ui.savedRecord.local_is_canonical_a, true);
  assert.equal(context.els.profileDisplayName.value, "Профильное имя");
  assert.equal(ui.persistedProfileName, "Профильное имя",
    "checked invitation-name option must persist the same value into the local profile");
  assert.equal(ui.linkMessage.type, "PAIRWISE_CONTACT_LINKED");
  assert.equal(JSON.stringify(ui.linkMessage.body), JSON.stringify({ invitation_id: "C".repeat(43), display_name: "Профильное имя" }));
  assert.equal(Object.keys(ui.linkMessage.body).length, 2);
  assert.equal(ui.linkMessage.dedupeKey, "pairwise-contact-linked:" + "C".repeat(43));

  context.els.saveResponseDisplayName.checked = false;
  context.els.profileDisplayName.value = "Старое имя профиля";
  ui.persistedProfileName = null;
  await runInContext(saveSource, context, 'saveImportedPairwiseContact(contact, "Другой контакт", "D".repeat(43), "Имя без сохранения")');
  assert.equal(context.els.profileDisplayName.value, "Старое имя профиля",
    "unchecked option must leave the existing profile name unchanged");
  assert.equal(ui.persistedProfileName, null,
    "unchecked option must not call profile persistence");
  assert.equal(JSON.stringify(ui.linkMessage.body), JSON.stringify({
    invitation_id: "D".repeat(43),
    display_name: "Имя без сохранения"
  }), "unchecked option must not suppress sending the responder name to the peer");
});


test("failed local contact persistence never sends PAIRWISE_CONTACT_LINKED", async () => {
  let sent = false;
  const context = {
    runPairwiseContactImportStep,
    contact: { contact_surrogate: "a".repeat(16) },
    hashPairwiseInvitationId: async invitationId => createHash("sha256").update(invitationId).digest("hex"),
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
  assert.doesNotMatch(html, /update-contact-keep-name|Обновить, не меняя имя/);

  assert.ok(app.includes('els.contactName.addEventListener("input",()=>{void refreshContactNameState()});'));
  assert.ok(app.includes('els.importContact.addEventListener("click",()=>{void importContactFromInput()});'));
  assert.ok(app.includes('void requestPushPermissionForAction("add_contact");'));
  assert.ok(app.includes("els.importContact.disabled=importingContact||!hasInvitation||pairwiseNameConflict"));
});

test("local-store update merges existing credentials and push bootstrap state instead of dropping them", async () => {
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  const start = store.indexOf("export async function savePairwiseContact");
  const end = store.indexOf("export async function getPairwiseContact", start);
  assert.ok(start >= 0 && end > start, "savePairwiseContact implementation must exist");
  const implementation = store.slice(start, end);
  assert.ok(implementation.includes("existing?.permission_ciphertext"));
  assert.ok(implementation.includes("existing?.current_outgoing_secret"));
  assert.ok(implementation.includes('record.invitation_hashes = [...new Set([...(existing?.invitation_hashes || []), ...contact.invitation_hashes])]'));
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
  assert.match(resolver, /decryptPairwiseRotationHeaderV3/);
  assert.match(resolver, /display_name: match\.invitation\.local_contact_name/);
  assert.match(runtime, /invitationIdToDelete: message\.type === "PAIRWISE_CONTACT_LINKED"/);
  assert.match(runtime, /local-store\.js\?v=101/);
  assert.match(app, /sharedworker-inbox-entry\.js\?v=14/);
  assert.match(app, /dedicatedworker-inbox-runtime\.js\?v=13/);
  assert.match(app, /pairwise-invitation-flow-v2\.mjs\?v=32/);
});

test("actual app import accepts an empty name and defers its generated name to local save", async () => {
  const newContact = { contact_surrogate: "new-surrogate", local_is_canonical_a: false, current_outgoing_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact, name: "" });
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.redemptionCalls, 1);
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.saved[0].displayName, "");
});


test("actual app import forwards the responder's public display name separately from the local contact label", async () => {
  const newContact = { contact_surrogate: "new-surrogate", local_is_canonical_a: false, current_outgoing_secret: "N".repeat(43) };
  const { context, ui } = makeImportContext({ contacts: [], redeemedContact: newContact, name: "Как я назову собеседника" });
  context.els.responseDisplayName = { value: "Имя для собеседника" };
  context.saveImportedPairwiseContact = async (...args) => { ui.saveArgs = args; };
  await runInContext(importSource, context, "importContactFromInput()");
  assert.equal(ui.saveArgs?.[3], "Имя для собеседника",
    "the response display name must reach the link-message builder independently of the local contact label");
  assert.equal(ui.saveArgs?.[1], "Как я назову собеседника");
});


test("encrypted link receiver accepts the responder name and keeps legacy link messages valid", () => {
  assert.equal(validatePairwiseContactLinkedMessage({
    type: "PAIRWISE_CONTACT_LINKED",
    body: { invitation_id: "I".repeat(43), display_name: "Алексей" }
  }, "I".repeat(43)), "Алексей");
  assert.equal(validatePairwiseContactLinkedMessage({
    type: "PAIRWISE_CONTACT_LINKED",
    body: { invitation_id: "I".repeat(43) }
  }, "I".repeat(43)), undefined);
});

test("encrypted link receiver rejects malformed names and unexpected fields", () => {
  const id = "I".repeat(43);
  for (const body of [
    { invitation_id: id, display_name: 42 },
    { invitation_id: id, display_name: " Имя" },
    { invitation_id: id, display_name: "Имя\nПодмена" },
    { invitation_id: id, display_name: "x".repeat(41) },
    { invitation_id: id, display_name: "Алексей", extra: true },
    { invitation_id: "wrong", display_name: "Алексей" }
  ]) {
    assert.throws(() => validatePairwiseContactLinkedMessage({
      type: "PAIRWISE_CONTACT_LINKED", body
    }, id));
  }
});
