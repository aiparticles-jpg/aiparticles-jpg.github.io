import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app=readFileSync(new URL("../js/app.js",import.meta.url),"utf8");
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const architecture=readFileSync(new URL("../ARCHITECTURE.md",import.meta.url),"utf8");

const validation=app.slice(app.indexOf("async function validateContactInvitation"),app.indexOf("function updatePasteContactButton"));
assert.ok(validation.indexOf("await refreshContactNameState()")<validation.indexOf("els.contactInvitationDetails.classList.remove(\"hidden\")"),"name-entry stage must wait for server/local invitation lookup");
assert.ok(validation.indexOf("if(existingLocalContact)")<validation.indexOf("els.contactInvitationDetails.classList.remove(\"hidden\")"),"existing contacts must be opened before showing name entry");
assert.match(validation,/els\\.contactInvitationEntry[\\s\\S]*setInlineStatus\\(els\\.contactPackageStatus/,"invitation lookup failures must restore the URL stage and show below its field");
assert.match(validation,/els\\.contactInvitationEntry[\\s\\S]*els\\.contactInvitationDetails/,"stage transition must remain explicit");

const extraction=app.slice(app.indexOf("function extractPairwiseInvitationFromText"),app.indexOf("async function validateContactInvitation"));
assert.match(extraction,/matchAll\\(urlPattern\\)/,"pasted text must be scanned for URL candidates");
assert.match(extraction,/for\\(const candidate of candidates\\)/,"only the first valid invitation candidate must be used");
assert.match(app,/Введённый текст не содержит ссылки-приглашения/,"non-empty text without a matching invitation gets one clear inline error");
assert.doesNotMatch(app,/contactInvitationSyntaxError|Ссылка должна начинаться с https|В ссылке не должно быть пробелов/,"legacy URL syntax errors must be removed");

const importing=app.slice(app.indexOf("async function importContactFromInput"),app.indexOf("function updateScanQrButton"));
assert.match(importing,/invitationErrors[\\s\\S]*setInlineStatus\\(els\\.contactPackageStatus/,"invitation errors during redemption must return to URL field");
assert.match(importing,/setInlineStatus\\(els\\.importContactStatus/,"add/save operation errors must appear under the action button");
assert.doesNotMatch(importing,/setInlineStatus\\(els\\.qrStatus/,"import errors must not be routed to generic QR status");

const urlField=html.indexOf('id="contact-package"');
const urlError=html.indexOf('id="contact-package-status"');
const nameField=html.indexOf('id="contact-name"');
const nameError=html.indexOf('id="contact-name-status"');
const addButton=html.indexOf('id="import-contact"');
const addError=html.indexOf('id="import-contact-status"');
assert.ok(urlField<urlError&&urlError<nameField&&nameError<addButton&&addButton<addError,"each validation message must immediately follow its owning control in the markup");
assert.match(architecture,/first candidate[\\s\\S]*Later links are ignored/,"architecture must document first-link selection");

console.log("Contact invitation UI flow, pasted-text extraction, and error placement tests passed.");
