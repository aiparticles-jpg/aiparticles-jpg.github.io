import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app=readFileSync(new URL("../js/app.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const architecture=readFileSync(new URL("../ARCHITECTURE.md",import.meta.url),"utf8");

const validation=app.slice(app.indexOf("async function validateContactInvitation"),app.indexOf("function updatePasteContactButton"));
assert.ok(validation.indexOf("await refreshContactNameState()")<validation.indexOf('els.contactInvitationDetails.classList.remove("hidden")'),"name-entry stage must wait for server/local invitation lookup");
assert.ok(validation.indexOf("if(existingLocalContact)")<validation.indexOf('els.contactInvitationDetails.classList.remove("hidden")'),"existing contacts must be opened before showing name entry");
assert.ok(validation.includes('els.contactInvitationEntry.classList.remove("hidden")')&&validation.includes("setInlineStatus(els.contactPackageStatus"),"ordinary invitation lookup failures must restore the URL stage and show below its field");
assert.ok(validation.includes('error?.message==="cannot_redeem_own_invitation"')&&validation.includes("showOwnInvitationScreen()"),"the creator must be routed to the own-invitation management screen");
assert.ok(app.includes("async function confirmOwnInvitationRevocation()")&&app.includes("revokePairwiseInvitation(getSupabaseClient(),currentPairwiseInvitation)"),"the own-invitation screen must revoke through the authenticated client");
assert.ok(app.includes("deleteIssuedPairwiseInvitation(currentPairwiseInvitation.invitation_id)"),"successful revocation must also discard the local invitation private key");
assert.match(html,/id="own-invitation-screen"/);
assert.match(html,/id="own-invitation-revoke"/);
assert.match(html,/id="own-invitation-revoke-confirm"/);

const extraction=app.slice(app.indexOf("function extractPairwiseInvitationFromText"),app.indexOf("async function validateContactInvitation"));
assert.ok(extraction.includes("text.matchAll(urlPattern)"),"pasted text must be scanned for URL candidates");
assert.ok(extraction.includes("for(const candidate of candidates)"),"candidates must be checked in source order");
assert.ok(extraction.includes("return decodePairwiseInvitationInput(candidate)"),"the first decodable invitation candidate must be returned");
assert.ok(app.includes("Введённый текст не содержит ссылки-приглашения."),"non-empty text without a matching invitation gets one clear inline error");
assert.ok(!app.includes("contactInvitationSyntaxError")&&!app.includes("checkContactInvitationSyntax")&&!app.includes("Ссылка должна начинаться с https")&&!app.includes("В ссылке не должно быть пробелов"),"legacy URL syntax errors must be removed");

const importing=app.slice(app.indexOf("async function importContactFromInput"),app.indexOf("function updateScanQrButton"));
assert.ok(importing.includes("invitationErrors")&&importing.includes("setInlineStatus(els.contactPackageStatus"),"invitation errors during redemption must return to URL field");
assert.ok(importing.includes("setInlineStatus(els.importContactStatus"),"add/save operation errors must appear under the action button");
assert.ok(!importing.includes("setInlineStatus(els.qrStatus"),"import errors must not be routed to generic QR status");

const urlField=html.indexOf('id="contact-package"');
const urlError=html.indexOf('id="contact-package-status"');
const nameField=html.indexOf('id="contact-name"');
const nameError=html.indexOf('id="contact-name-status"');
const addButton=html.indexOf('id="import-contact"');
const addError=html.indexOf('id="import-contact-status"');
assert.ok(urlField<urlError&&urlError<nameField&&nameField<nameError&&nameError<addButton&&addButton<addError,"each validation message must immediately follow its owning control in the markup");
assert.ok(architecture.includes("first candidate")&&architecture.includes("Later links are ignored"),"architecture must document first-link selection");

console.log("Contact invitation UI flow, pasted-text extraction, and error placement tests passed.");
