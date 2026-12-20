import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const migration=await readFile(new URL("../supabase/migrations/20261220190000_pairwise_one_time_push_bootstrap_v1.sql",import.meta.url),"utf8");
const integration=await readFile(new URL("../supabase/tests/pairwise_invitation_v2.sql",import.meta.url),"utf8");
const ownerBindingFix=await readFile(new URL("../supabase/migrations/20261220191000_bind_invitation_owner_to_edge_auth.sql",import.meta.url),"utf8");
const normalized=migration.toLowerCase().replace(/\s+/g," ");
assert.match(normalized,/get_push_permission_key_for_service_v1/);
assert.match(normalized,/create_pairwise_invitation_with_push_v1\(uuid,text\)/);
assert.match(normalized,/redeem_pairwise_invitation_for_service_v1\(text,uuid\)/);
assert.match(normalized,/owner_subscription_ciphertext=null/);
assert.match(normalized,/for update/);
assert.match(normalized,/grant execute on function public\.create_pairwise_invitation_with_push_v1\(uuid,text\) to service_role/);
assert.match(normalized,/grant execute on function public\.redeem_pairwise_invitation_for_service_v1\(text,uuid\) to service_role/);
assert.match(normalized,/revoke all on function public\.create_pairwise_invitation_v2\(\) from public,anon,authenticated/);
assert.match(normalized,/revoke all on function public\.redeem_pairwise_invitation_v2\(text\) from public,anon,authenticated/);
assert.doesNotMatch(normalized,/device_registrations/);
assert.match(integration,/pairwise_invitation_replay_was_not_rejected/);

const reverseBootstrap=await readFile(new URL("../supabase/migrations/20261220200000_pairwise_reverse_push_bootstrap_message_v1.sql",import.meta.url),"utf8");
const reverseNormalized=reverseBootstrap.toLowerCase().replace(/\s+/g," ");
assert.match(reverseNormalized,/push_bootstrap_ciphertext text/);
assert.match(reverseNormalized,/submit_pairwise_message_with_push_bootstrap_v1/);
assert.match(reverseNormalized,/consume_pairwise_push_bootstrap_v1/);
assert.match(reverseNormalized,/grant execute on function public\.submit_pairwise_message_with_push_bootstrap_v1\(uuid,text,text,bigint,jsonb,text\) to service_role/);
assert.match(reverseNormalized,/grant execute on function public\.consume_pairwise_push_bootstrap_v1\(uuid,bigint\) to service_role/);
assert.match(reverseNormalized,/has_push_bootstrap boolean/);
assert.doesNotMatch(reverseNormalized,/device_registrations/);

console.log("pairwise invitation and reverse push bootstrap SQL contracts passed");
