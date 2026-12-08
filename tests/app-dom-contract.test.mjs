import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("debug mode control exists in the page because app startup reads els.debugMode", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

  assert.match(app, /debugMode:\s*\$\("debug-mode"\)/);
  assert.match(html, /<input\b[^>]*\bid="debug-mode"\b/);
  assert.match(html, /id="debug-mode"[\s\S]{0,240}Режим отладки/);
});
