import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("interactive controls use the same explicit font metrics across browsers", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");

  assert.match(css, /button\s*,\s*input\s*,\s*select\s*,\s*textarea\s*\{[^}]*font-family:\s*'DM Sans'\s*,\s*sans-serif\s*;[^}]*font-kerning:\s*normal\s*;[^}]*font-synthesis:\s*none\s*;/s,
    "all interactive control families must use the same explicit font family and rendering metrics");
  assert.match(css, /\.contact-tools textarea\s*,\s*\.invite-generator textarea\s*\{[^}]*font-family:\s*ui-monospace/s,
    "contact/debug payload textareas must retain their intentional monospace typography");
  assert.match(css, /select\s*\{[^}]*appearance:\s*none\s*;[^}]*min-height:\s*42px/s,
    "custom select appearance and minimum height must remain normalized");
  assert.match(css, /input\[type="checkbox"\]\s*\{[^}]*appearance:\s*none\s*;[^}]*width:\s*18px\s*;[^}]*height:\s*18px/s,
    "custom checkbox dimensions and appearance must remain stable");
});


test("disabled Add contact preserves its enabled palette at 70% transparency", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  const primary = css.slice(css.lastIndexOf("/* Match the specificity of the legacy disabled selectors"));
  assert.match(primary, /background:\s*var\(--accent\)\s*!important/);
  assert.match(primary, /color:\s*#092019\s*!important/);
  assert.match(primary, /opacity:\s*\.3\s*!important/);
});

test("specialized text inputs keep the explicit DM Sans family after font inheritance", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  // Keep inherited per-field sizing while overriding only the font-family fallback.
  const rules = [
    /\.contact-request-screen-content\s+#contact-request-name\s*\{[^}]*font:inherit;[^}]*font-family:\s*'DM Sans',\s*sans-serif\s*;/s,
    /\.contact-edit-tools input\s*\{[^}]*font:inherit;[^}]*font-family:\s*'DM Sans',\s*sans-serif\s*;/s,
    /\.contact-name-section input\[type="text"\]\s*\{[^}]*font:inherit;[^}]*font-family:\s*'DM Sans',\s*sans-serif\s*;/s,
    /\.response-display-name-section input\[type="text"\]\s*\{[^}]*font:inherit;[^}]*font-family:\s*'DM Sans',\s*sans-serif\s*;/s
  ];
  for (const rule of rules) assert.match(css, rule);
});

test("Paste and QR action buttons use equal columns at every viewport", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.contact-package-actions\s*\{[^}]*flex:0 0 248px[^}]*width:248px/s,
    "the desktop Paste/QR action group must have a fixed width independent of browser text metrics");
  assert.match(css, /\.contact-package-actions \.button\s*\{[^}]*flex:1[^}]*min-width:0[^}]*white-space:normal[^}]*text-align:center/s,
    "Paste and QR buttons must share equal flex columns and wrap their labels");
  assert.match(css, /\.contact-package-actions\s*\{width:100%;flex:0 0 auto\}/,
    "the equal-width action group must expand to the available width on mobile");
});

test("disabled Add Contact keeps the enabled primary fill and uses 70% transparency", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  const sticky = css.slice(css.indexOf("/* Preserve the enabled primary skin on the three sticky primary actions too. */"));
  assert.ok(sticky.includes("#add-contact-screen #import-contact.button-primary:disabled"));
  assert.match(sticky, /background:\s*var\(--accent\)\s*!important/);
  assert.match(sticky, /color:\s*#092019\s*!important/);
  assert.match(sticky, /opacity:\s*\.5\s*!important/);
  assert.match(css, /#add-contact-screen #import-contact\.button-primary:disabled[\s\S]*?opacity:\.3!important/s);
});


test("every static action button has a meaningful vector icon", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const buttons = [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/gi)].map(match => match[0]);
  assert.ok(buttons.length >= 40, "the static button inventory should be complete");
  const missing = buttons.filter(button => !/<svg\b/i.test(button) && !/\bbrand-mark\b/.test(button));
  assert.deepEqual(missing, [], "every static action needs a vector icon; the brand control uses its brand mark");
});

test("inline button icons share one size and spacing contract", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.button:not\(\.call-round-action\)\s*\{[^}]*display:inline-flex[^}]*align-items:center[^}]*gap:8px/s);
  assert.match(css, /\.button-icon\s*\{[^}]*width:18px[^}]*height:18px[^}]*flex:0 0 18px/s);
});


test("Scan QR action uses a recognizable QR finder-pattern icon", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const button = html.match(/<button id="scan-qr"[\s\S]*?<\/button>/i)?.[0];
  assert.ok(button, "Scan QR button must exist");
  assert.equal((button.match(/<rect/g) || []).length >= 6, true,
    "QR icon must contain three finder-square patterns, not generic scan brackets");
  assert.match(button, /<path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM18 18h3v3h-3z"/,
    "QR icon must include distinct data modules");
});


test("rectangular action buttons always have both an SVG icon and a visible text label", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)].map(m => ({attrs:m[1],body:m[2]}));
  const rectangular = buttons.filter(x => { const classes = x.attrs.match(/\bclass="([^"]+)"/)?.[1].split(/\s+/) || []; return classes.includes("button") && !classes.includes("call-round-action") && !classes.includes("invite-copy-inline") && !classes.includes("diagnostic-icon-button"); });
  assert.ok(rectangular.length >= 11, "ordinary rectangular action inventory should be complete (diagnostic icon-only controls are explicitly excluded)");
  const failures = rectangular.filter(x => !/<svg\b/i.test(x.body) || !x.body.replace(/<svg[\s\S]*?<\/svg>/gi," ").replace(/<[^>]*>/g," ").replace(/&[^;]+;/g," ").trim()).map(x => x.attrs.match(/\bid="([^"]+)/)?.[1] || x.attrs);
  assert.deepEqual(failures, [], "each rectangular action needs both an SVG and visible label text");
});

test("rectangular action styles share geometry and disabled contrast", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.ok(css.includes(".button:not(.call-round-action):not(.invite-copy-inline){box-sizing:border-box;min-height:48px;width:100%;padding:12px 16px;"));
  assert.ok(css.includes(".button-primary:not(.call-round-action):not(.invite-copy-inline){min-height:52px;"));
  assert.ok(css.includes(".button-primary:not(.call-round-action):not(.invite-copy-inline):disabled,.button-secondary:not(.call-round-action):not(.invite-copy-inline):disabled{"));
  assert.match(css, /button:disabled\{opacity:\.3!important;\}/, "disabled actions must use 70% transparency");
  assert.ok(css.includes(".contact-package-actions .button:not(.call-round-action):not(.invite-copy-inline){width:auto;min-width:0;flex:1 1 0;"));
  assert.ok(css.includes(".button.log-copy-button:not(.call-round-action){width:128px;min-width:128px;max-width:128px;"));
});

test("TCP audio unavailable is a status indicator, not a disabled secondary button", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<div id="tcp-fallback" class="transport-unavailable-status hidden" role="status"/);
  assert.doesNotMatch(html, /<button id="tcp-fallback"/);
});

test("connect uses the shared primary action style and startup failure is a passive error panel", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<button id="connect" class="button button-primary"/);
  assert.doesNotMatch(html, /id="startup-reload"/, "startup failure panel intentionally has no reload action");
});

test("call controls distinguish toggles from one-shot actions", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const id of ["mic-toggle", "speaker-toggle", "camera-toggle"]) {
    const button = html.match(new RegExp('<button\\b[^>]*id="' + id + '"[\\s\\S]*?<\\/button>', "i"))?.[0];
    assert.ok(button, id + " must exist");
    assert.match(button, /aria-pressed="false"/, id + " must expose toggle state");
  }
  for (const id of ["answer-incoming", "dismiss-incoming", "reject-incoming", "hangup", "camera-switch"]) {
    const button = html.match(new RegExp('<button\\b[^>]*id="' + id + '"[\\s\\S]*?<\\/button>', "i"))?.[0];
    assert.ok(button, id + " must exist");
    assert.doesNotMatch(button, /aria-pressed=/, id + " must not be marked as a toggle");
  }
});


test("dynamic Paste and QR scanner states preserve SVG icons and update only label spans", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const paste = html.match(/<button id="paste-contact"[\s\S]*?<\/button>/i)?.[0];
  const qr = html.match(/<button id="scan-qr"[\s\S]*?<\/button>/i)?.[0];
  assert.ok(paste && paste.includes("paste-contact-icon") && paste.includes("paste-contact-clear-icon") && paste.includes("button-label"));
  assert.ok(qr && qr.includes("scan-qr-icon") && qr.includes("scan-qr-stop-icon") && qr.includes("button-label"));
  assert.doesNotMatch(app, /els\.pasteContact\.textContent\s*=/);
  assert.doesNotMatch(app, /els\.scanQr\.textContent\s*=/);
  assert.doesNotMatch(app, /els\.connect\.textContent\s*=/);
  assert.match(app, /const label=els\.pasteContact\.querySelector\("\.button-label"\)/);
  assert.match(app, /const label=els\.scanQr\.querySelector\("\.button-label"\)/);
});


test("invitation validation feedback is directly below the invitation input", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const field = html.indexOf('class="contact-package-field"');
  const textarea = html.indexOf('id="contact-package"');
  const status = html.indexOf('id="contact-package-status"');
  const actions = html.indexOf('class="contact-package-actions"');
  assert.ok(field >= 0 && textarea > field && status > textarea && actions > status,
    "validation feedback must be immediately after the invitation textarea and before Paste/QR actions");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /setInlineStatus\(els\.contactPackageStatus,error\?\.message==="invitation_link_not_found"\?/,
    "missing invitation URLs must show the dedicated inline error beside the field");
  assert.match(app, /setInlineStatus\(els\.contactPackageStatus,[\s\S]*?formatPairwiseContactError/,
    "other invitation validation errors must write beside the invitation field");
});

test("edit contact screen initializes the selected contact name before showing the form", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /function openContactEditScreen\(\)\s*\{[\s\S]*?allContacts\.find\(contact=>contact\.user_id===els\.peer\.value\)[\s\S]*?els\.editContactName\.value=originalEditContactName[\s\S]*?els\.contactEditTools\.classList\.remove\("hidden"\)[\s\S]*?els\.contactEditScreen\.classList\.remove\("hidden"\)/,
    "the edit form must be populated and visible for the selected local contact");
});

test("Share remains a primary action and cannot enable without a ready invitation URL", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const share = html.match(/<button id="share-invite"[^>]*>/)?.[0] || "";
  assert.match(share, /button-primary/);
  assert.match(share, /disabled/);
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /els\.shareInvite\.disabled=!value\|\|!currentInvitationShareContent\|\|typeof navigator\.share!=="function"/);
  assert.match(app, /!els\.inviteUrl\.textContent\.trim\(\)/,
    "the click handler must reject sharing when the invitation URL is absent");
});

test("diagnostic refresh and copy controls are accessible icon-only square buttons", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  for (const id of ["copy-debug-log", "copy-sw-debug-log", "refresh-camera-devices"]) {
    const button = html.match(new RegExp('<button id="' + id + '"[^>]*>[\\s\\S]*?<\\/button>'))?.[0] || "";
    assert.match(button, /diagnostic-icon-button/);
    assert.match(button, /aria-label=/);
    assert.match(button, /title=/);
    assert.doesNotMatch(button, /button-label/);
  }
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.button\.log-copy-button\.diagnostic-icon-button\{[^}]*width:40px[^}]*height:40px/s);
});


test("sticky primary form actions retain their enabled palette at 70% transparency", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  const sticky = css.slice(css.indexOf("/* Preserve the enabled primary skin on the three sticky primary actions too. */"));
  assert.match(sticky, /background:\s*var\(--accent\)\s*!important/);
  assert.match(sticky, /color:\s*#092019\s*!important/);
  assert.match(sticky, /opacity:\s*\.5\s*!important/);
  assert.match(css, /#contact-edit-screen #save-contact-name\.button-primary:disabled[\s\S]*?opacity:\s*\.3\s*!important/s);
});


test("call toggles use darker muted OFF captions and brighter ON captions", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.call-control-action::after,\.call-hangup-action::after\{color:inherit;\}/);
  assert.match(css, /#mic-toggle\[data-muted="true"\][\s\S]*?#speaker-toggle\[data-enabled="false"\][\s\S]*?#camera-toggle\[data-enabled="false"\][\s\S]*?background:#223045!important;color:#91a2bb!important/s);
  assert.match(css, /#mic-toggle\[data-muted="false"\][\s\S]*?#camera-toggle\[data-enabled="true"\][\s\S]*?background:#435873!important;color:#fff!important/s);
  assert.match(css, /#speaker-toggle\[data-enabled="true"\]\{background:#177e70!important;color:#fff!important;\}/);
});

test("Edit Contact checks name collisions while typing and saves under an atomic IndexedDB lock", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const store = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="edit-contact-name-status"/);
  assert.match(html, /id="save-contact-name-status"/);
  assert.match(app, /els\.editContactName\.addEventListener\("input",[\s\S]*?refreshEditContactNameConflict\(\)/);
  assert.match(app, /editContactNameConflict\|\|editContactNameCheckPending/);
  assert.match(app, /Не удалось сохранить\. Контакт с таким именем уже существует\./);
  assert.match(store, /Atomic read\/check\/write:[\s\S]*?pairwise_contacts across tabs/);
  assert.match(store, /tx\.abort\(\);[\s\S]*?pairwise_contact_name_conflict/);
  assert.match(store, /normalize\("NFC"\)[\s\S]*?toLocaleLowerCase\("ru-RU"\)/);
});


test("the three field-to-primary-action gaps share one 10px contract", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /:root\s*\{[^}]*--contact-field-action-gap:\s*10px\s*;/s,
    "the shared field/action gap must be declared once");
  assert.match(css, /#contact-edit-screen #edit-contact-name\s*\{[^}]*margin-bottom:\s*var\(--contact-field-action-gap\)\s*!important/s,
    "Edit Contact input must use the shared gap");
  assert.match(css, /#add-contact-screen \.contact-name-section\s*\{[^}]*padding-bottom:\s*4px\s*!important;[^}]*margin-bottom:\s*5px\s*!important/s,
    "Add Contact card padding plus outer spacing must produce the same 10px visible gap");
  assert.match(css, /#invitation-screen \.invite-url-row\s*\{[^}]*margin-bottom:\s*0\s*!important/s,
    "Invitation URL must not add a second gap before its feedback line");
  assert.match(css, /\.ui-feedback:empty\s*\{[^}]*min-height:\s*10px/s,
    "empty feedback keeps the shared 10px field/action gap");
  assert.match(css, /#add-contact-screen #import-contact\s*\{[^}]*margin-top:\s*0\s*!important/s);
  assert.match(css, /#invitation-screen #share-invite\s*\{[^}]*margin-top:\s*0\s*!important/s);
});
