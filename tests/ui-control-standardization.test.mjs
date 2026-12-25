import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("interactive controls use the same explicit font metrics across browsers", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");

  assert.match(css, /button\s*,\s*input\s*,\s*select\s*,\s*textarea\s*\{[^}]*font-family:\s*'DM Sans'\s*,\s*sans-serif\s*;[^}]*font-kerning:\s*normal\s*;[^}]*font-synthesis:\s*none\s*;/s,
    "all interactive control families must use the same explicit font family and rendering metrics");
  assert.match(css, /\.contact-tools textarea\s*,\s*\.invite-tools textarea\s*,\s*\.invite-generator textarea\s*\{[^}]*font-family:\s*ui-monospace/s,
    "invitation/debug payload textareas must retain their intentional monospace typography");
  assert.match(css, /select\s*\{[^}]*appearance:\s*none\s*;[^}]*min-height:\s*42px/s,
    "custom select appearance and minimum height must remain normalized");
  assert.match(css, /input\[type="checkbox"\]\s*\{[^}]*appearance:\s*none\s*;[^}]*width:\s*18px\s*;[^}]*height:\s*18px/s,
    "custom checkbox dimensions and appearance must remain stable");
});


test("disabled Add contact button remains legible and visually distinct", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /#add-contact-screen\s+#import-contact\.button-primary:disabled\s*\{[^}]*color:\s*#c4cfdd\s*;[^}]*background:\s*#26364d\s*;[^}]*border:\s*1px solid[^;]*;[^}]*opacity:\s*1\s*;/s,
    "disabled Add contact must use explicit readable colors and must not wash out the whole button");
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

test("mobile invitation action buttons do not size from browser-specific text metrics", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  assert.match(css, /\.contact-package-actions\s*\{width:100%\}[^}]*\.contact-package-actions \.button\s*\{[^}]*flex:1[^}]*min-width:0[^}]*white-space:normal[^}]*text-align:center[^}]*line-height:1\.2/s,
    "mobile paste and QR buttons must use equal flex columns and allow labels to wrap instead of imposing intrinsic min-content widths");
});

test("disabled Add Contact action has an explicit dark background with cascade priority", async () => {
  const css = await readFile(new URL("../css/style.css", import.meta.url), "utf8");
  const disabledRule = css.match(/#add-contact-screen #import-contact\\.button-primary:disabled\\s*\\{([^}]*)\\}/s);
  assert.ok(disabledRule, "disabled Add Contact rule must exist");
  assert.match(disabledRule[1], /background-color:\\s*#26364d\\s*!important\\s*;/,
    "disabled background must not be overridden by the enabled primary-action background");
});
