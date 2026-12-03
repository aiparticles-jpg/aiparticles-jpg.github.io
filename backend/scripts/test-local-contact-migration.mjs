import assert from "node:assert/strict";
import {
  getContactMigrationCandidate,
  partitionContactsForSupabaseMigration,
  isSupabaseContactActive
} from "../../js/supabase-contact-migration.mjs";

const validUuid = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const key = "A".repeat(43);
const valid = { user_id: "legacy-client-id", supabase_user_id: validUuid, invitation_secret: key, name: "valid" };
const unresolvedUuid = { user_id: "legacy-dmr", invitation_id: key, name: "dmr" };
const unresolvedKey = { user_id: validUuid, invitation_id: "broken", name: "missing-key" };

const candidate = getContactMigrationCandidate(valid);
assert.equal(candidate.eligible, true);
assert.equal(candidate.oldId, "legacy-client-id");
assert.equal(candidate.newId, validUuid);
assert.equal(candidate.currentKey, key);

const partition = partitionContactsForSupabaseMigration([valid, unresolvedUuid, unresolvedKey]);
assert.equal(partition.migratable.length, 1);
assert.equal(partition.unresolved.length, 2);
assert.equal(partition.unresolved[0].contact, unresolvedUuid, "unresolved contact object must be retained unchanged");
assert.equal(partition.unresolved[0].reason, "missing_supabase_auth_uuid");
assert.equal(partition.unresolved[1].contact, unresolvedKey, "invalid-key contact object must be retained unchanged");
assert.equal(partition.unresolved[1].reason, "missing_256_bit_key");
assert.equal(unresolvedUuid.user_id, "legacy-dmr");
assert.equal(unresolvedUuid.invitation_id, key);

assert.equal(isSupabaseContactActive({ user_id: validUuid, invitation_id: key }), true);
assert.equal(isSupabaseContactActive(unresolvedUuid), false);
assert.equal(isSupabaseContactActive(unresolvedKey), false);

console.log("Legacy contact migration policy tests passed.");
