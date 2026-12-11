import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");

test("historical key recovery declares the decrypted sequence before comparing it", () => {
  const start = app.indexOf('if(message.type==="key_recovery"){');
  const end = app.indexOf('if(current.status==="duplicate"){', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const block = app.slice(start, end);
  assert.match(block, /const sequence=BigInt\(message\.seq\);\s*if\(sequence>last\)/);
});

test("bootstrap loads the cache-busted app module in both launch paths", () => {
  assert.equal((bootstrap.match(/\.\/app\.js\?v=375/g) || []).length, 2);
  assert.doesNotMatch(bootstrap, /\.\/app\.js\?v=373/);
});
