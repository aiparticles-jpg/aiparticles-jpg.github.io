// Guards the deploy script against the former app.js-in-index entrypoint assumption.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(new URL("../.github/workflows/deploy-pages.yml", import.meta.url), "utf8");
const index = await readFile(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");

test("Pages deployment cache-busts the actual bootstrap entrypoint", () => {
  assert.match(index, /src="\.\/js\/bootstrap\.js\?v=/);
  assert.ok(workflow.includes(String.raw`r'(src="./js/bootstrap\.js\?v=)[^"]+'`));
  assert.match(workflow, /Could not find the bootstrap\.js cache-busting URL/);
});

test("Pages deployment cache-busts both app imports inside bootstrap", () => {
  assert.equal((bootstrap.match(/\.\/app\.js\?v=\d+/g) || []).length, 2);
  assert.ok(workflow.includes(String.raw\`r'(\./app\.js\?v=)[^"]+'\`));
  assert.match(workflow, /app_cache_count != 2/);
  assert.match(workflow, /bootstrap_path\.write_text\(bootstrap, encoding="utf-8"\)/);
});
