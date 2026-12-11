import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

test("historical key recovery compares the decrypted message sequence, not an undeclared variable", () => {
  const start = app.indexOf('if(message.type==="key_recovery"){');
  const end = app.indexOf('if(current.status==="duplicate"){', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const block = app.slice(start, end);
  assert.match(block, /const sequence=BigInt\(message\.seq\);\s*if\(sequence>last\)/);
  assert.doesNotMatch(block, /if\(sequence>last\)/, "sequence must be declared in the key_recovery branch");
});
