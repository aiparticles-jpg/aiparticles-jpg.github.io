import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/20261218234034_pairwise_inbox_v2.sql", import.meta.url),
  "utf8"
);
const integration = await readFile(
  new URL("../supabase/tests/pairwise_invitation_v2.sql", import.meta.url),
  "utf8"
);

for (const [name, signature] of [
  ["create", "public.create_pairwise_invitation_v2()"],
  ["redeem", "public.redeem_pairwise_invitation_v2(text)"]
]) {
  assert.match(
    migration,
    new RegExp("revoke\\s+all\\s+on\\s+function\\s+" + signature.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&") + "\\s+from\\s+public\\s*,\\s*anon\\s*,\\s*authenticated", "i"),
    name + " invitation RPC must revoke default/public execution"
  );
  assert.match(
    migration,
    new RegExp("grant\\s+execute\\s+on\\s+function\\s+" + signature.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&") + "\\s+to\\s+authenticated", "i"),
    name + " invitation RPC must be granted only to authenticated"
  );
}
assert.match(integration, /has_function_privilege\('anon'/);
assert.match(integration, /test_requires_two_registered_anonymous_users/);
assert.match(integration, /pairwise_invitation_replay_was_not_rejected/);
assert.match(integration, /rollback;/i);

console.log("pairwise invitation SQL ACL contract passed");
