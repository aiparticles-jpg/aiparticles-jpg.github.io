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
const contactLinkedMigration = await readFile(
  new URL("../supabase/migrations/20261219223328_pairwise_contact_linked_broadcast_v1.sql", import.meta.url),
  "utf8"
);
const normalizedMigration = migration.toLowerCase().replace(/\s+/g, " ");
const normalizedContactLinked = contactLinkedMigration.toLowerCase().replace(/\s+/g, " ");
assert.ok(normalizedContactLinked.includes("after update of redeemer_id on private.pairwise_invitation_bindings"));
assert.ok(normalizedContactLinked.includes("'pairwise_contact_linked'"));
assert.ok(normalizedContactLinked.includes("'inbox:' || new.owner_id::text"));
assert.ok(!normalizedContactLinked.includes("new.redeemer_id::text"));
assert.ok(!normalizedContactLinked.includes("new.token_hash"));

for (const [name, signature] of [
  ["create", "public.create_pairwise_invitation_v2()"],
  ["redeem", "public.redeem_pairwise_invitation_v2(text)"]
]) {
  assert.ok(
    normalizedMigration.includes("revoke all on function " + signature + " from public, anon, authenticated"),
    name + " invitation RPC must revoke default/public execution"
  );
  assert.ok(
    normalizedMigration.includes("grant execute on function " + signature + " to authenticated"),
    name + " invitation RPC must be granted only to authenticated"
  );
}
assert.ok(integration.includes("has_function_privilege('anon'"));
assert.match(integration, /test_requires_two_registered_anonymous_users/);
assert.match(integration, /pairwise_invitation_replay_was_not_rejected/);
assert.match(integration, /rollback;/i);

console.log("pairwise invitation SQL ACL contract passed");
