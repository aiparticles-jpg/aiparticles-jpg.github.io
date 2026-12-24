import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const migration=await readFile(new URL("../supabase/migrations/20261220190000_pairwise_one_time_push_bootstrap_v1.sql",import.meta.url),"utf8");
const integration=await readFile(new URL("../supabase/tests/pairwise_invitation_v2.sql",import.meta.url),"utf8");
const ownerBindingFix=await readFile(new URL("../supabase/migrations/20261220191000_bind_invitation_owner_to_edge_auth.sql",import.meta.url),"utf8");
const browserGeneratedCreation=await readFile(new URL("../supabase/migrations/20261220220000_generalize_pairwise_invitation_payload.sql",import.meta.url),"utf8");
const browserCreationBlock=browserGeneratedCreation.slice(
  browserGeneratedCreation.indexOf("create function public.create_pairwise_invitation_with_payload_v1"),
  browserGeneratedCreation.indexOf("revoke all on function public.create_pairwise_invitation_with_payload_v1")
).toLowerCase().replace(/\s+/g," ");
assert.match(browserCreationBlock,/p_invitation_hash text/);
assert.match(browserCreationBlock,/decode\(p_invitation_hash,'hex'\)/);
assert.doesNotMatch(browserCreationBlock,/gen_random_bytes|invitation_id/);
const finalCreationMigration=await readFile(new URL("../supabase/migrations/20261220221000_fix_invitation_payload_ciphertext_validation.sql",import.meta.url),"utf8");
const finalCreationBlock=finalCreationMigration.slice(
  finalCreationMigration.indexOf("create or replace function public.create_pairwise_invitation_with_payload_v1"),
  finalCreationMigration.indexOf("$function$;",finalCreationMigration.indexOf("create or replace function public.create_pairwise_invitation_with_payload_v1"))+"$function$;".length
).toLowerCase().replace(/\s+/g," ");
assert.match(finalCreationBlock,/p_invitation_hash text/);
assert.match(finalCreationBlock,/decode\(p_invitation_hash,'hex'\)/);
assert.doesNotMatch(finalCreationBlock,/gen_random_bytes|invitation_id/);

const inspectSql=await readFile(new URL("../supabase/migrations/20261220223138_inspect_existing_pair_for_invitation_import_v1.sql",import.meta.url),"utf8");
const inspectBlock=inspectSql.slice(inspectSql.indexOf("create function public.inspect_pairwise_invitation_for_service_v1"),inspectSql.indexOf("$function$;",inspectSql.indexOf("create function public.inspect_pairwise_invitation_for_service_v1"))+"$function$;".length).toLowerCase().replace(/\s+/g," ");
assert.match(inspectBlock,/p_invitation_hash text/);
assert.match(inspectBlock,/length\(p_invitation_hash\)<>64/);
assert.match(inspectBlock,/decode\(p_invitation_hash,'hex'\)/);
assert.doesNotMatch(inspectBlock,/p_invitation_id|convert_to/);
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
assert.match(integration,/pairwise_random_surrogate_test_rollback/);
assert.match(integration,/random_alias_format_invalid/);

const reverseBootstrap=await readFile(new URL("../supabase/migrations/20261220200000_pairwise_reverse_push_bootstrap_message_v1.sql",import.meta.url),"utf8");
const reverseDirectionFix=await readFile(new URL("../supabase/migrations/20261220201000_correct_reverse_push_sender_surrogate.sql",import.meta.url),"utf8");
const invitationDirectionFix=await readFile(new URL("../supabase/migrations/20261220202000_correct_invitation_push_capability_sender_direction.sql",import.meta.url),"utf8");
const ciphertextRegexFix=await readFile(new URL("../supabase/migrations/20261220203000_fix_service_ciphertext_regex_bounds.sql",import.meta.url),"utf8");
const redeemerAmbiguityFix=await readFile(new URL("../supabase/migrations/20261220204000_qualify_redeemer_id_in_invitation_claim.sql",import.meta.url),"utf8");
const bootstrapConsumeFix=await readFile(new URL("../supabase/migrations/20261220205000_qualify_bootstrap_ciphertext_in_consume_rpc.sql",import.meta.url),"utf8");
const reverseNormalized=reverseBootstrap.toLowerCase().replace(/\s+/g," ");
assert.match(reverseNormalized,/push_bootstrap_ciphertext text/);
assert.match(reverseNormalized,/submit_pairwise_message_with_push_bootstrap_v1/);
assert.match(reverseNormalized,/consume_pairwise_push_bootstrap_v1/);
assert.match(reverseNormalized,/grant execute on function public\.submit_pairwise_message_with_push_bootstrap_v1\(uuid,text,text,bigint,jsonb,text\) to service_role/);
assert.match(reverseNormalized,/grant execute on function public\.consume_pairwise_push_bootstrap_v1\(uuid,bigint\) to service_role/);
assert.match(reverseNormalized,/has_push_bootstrap boolean/);
assert.doesNotMatch(reverseNormalized,/device_registrations/);
assert.match(reverseDirectionFix,/private\.derive_pairwise_surrogate_v1\(v_sender,p_recipient_id\)/);
assert.match(reverseDirectionFix,/sender_surrogate_for_recipient text/);
assert.match(invitationDirectionFix,/redeemer_surrogate_for_owner text/);
assert.match(invitationDirectionFix,/private\.derive_pairwise_surrogate_v1\(v_owner,p_redeemer_id\)/);
assert.match(ciphertextRegexFix,/length\(p_push_bootstrap_ciphertext\)>4096/);
assert.match(ciphertextRegexFix,/length\(push_bootstrap_ciphertext\) between 40 and 4096/);
assert.doesNotMatch(ciphertextRegexFix,/\{22,4096\}/);
assert.match(redeemerAmbiguityFix,/b\.redeemer_id is null/);
assert.match(bootstrapConsumeFix,/m\.push_bootstrap_ciphertext is not null/);


const payloadCleanup=await readFile(new URL("../supabase/migrations/20261220212000_embed_reverse_push_permission_in_payload.sql",import.meta.url),"utf8");
const payloadCleanupNormalized=payloadCleanup.toLowerCase().replace(/\s+/g," ");
assert.match(payloadCleanupNormalized,/drop column if exists push_bootstrap_ciphertext/);
assert.match(payloadCleanupNormalized,/returns table\(message_id bigint,recipient_seq bigint,sender_surrogate text,sender_seq bigint,payload jsonb,created_at timestamptz\)/);
assert.doesNotMatch(payloadCleanupNormalized,/has_push_bootstrap boolean/);
const pushTargetResolver=await readFile(new URL("../supabase/migrations/20261220214000_add_service_pairwise_push_target_resolver.sql",import.meta.url),"utf8");
assert.match(pushTargetResolver,/resolve_pairwise_push_permission_target_v1/);
assert.match(pushTargetResolver,/private\.resolve_pairwise_contact_v1/);
assert.match(pushTargetResolver,/grant execute on function public\.resolve_pairwise_push_permission_target_v1\(uuid,text\) to service_role/);
assert.match(pushTargetResolver,/revoke all on function public\.resolve_pairwise_push_permission_target_v1\(uuid,text\) from public,anon,authenticated/);
const finalPushTargetResolver=await readFile(new URL("../supabase/migrations/20261220219000_return_only_pairwise_push_recipient_id.sql",import.meta.url),"utf8");
assert.match(finalPushTargetResolver,/returns table\(recipient_id uuid\)/);
assert.match(finalPushTargetResolver,/sender_surrogate_for_recipient/);
assert.match(finalPushTargetResolver,/create function public\.resolve_pairwise_push_sender_surrogate_v1\(\s*p_sender_id uuid,\s*p_recipient_id uuid/);
assert.match(finalPushTargetResolver,/returns table\(sender_surrogate_for_recipient text\)/);
assert.match(finalPushTargetResolver,/when p_sender_id = p\.user_a then p\.user_a_surrogate_for_b/);
assert.match(finalPushTargetResolver,/else p\.user_b_surrogate_for_a/);
assert.match(finalPushTargetResolver,/grant execute on function public\.resolve_pairwise_push_sender_surrogate_v1\(uuid,uuid\) to service_role/);
const submitEdge=await readFile(new URL("../supabase/functions/submit-pairwise-message/index.ts",import.meta.url),"utf8");
assert.match(submitEdge,/target\.sender_surrogate_for_recipient/);
assert.doesNotMatch(submitEdge,/resolve_pairwise_push_sender_surrogate_v1/);
const retryPayload=await readFile(new URL("../supabase/migrations/20261220213000_idempotent_pairwise_push_permission_payload.sql",import.meta.url),"utf8");
assert.match(retryPayload,/v_existing\.payload - 'push_permission_ciphertext'/);
assert.match(retryPayload,/jsonb_build_object\('push_permission_ciphertext'/);
const payloadBroadcast=await readFile(new URL("../supabase/migrations/20261220218000_broadcast_pairwise_message_payload_updates.sql",import.meta.url),"utf8");
assert.match(payloadBroadcast,/after insert or update of payload on private\.pairwise_inbox_messages/);
console.log("pairwise invitation and payload-based reverse push SQL contracts passed");

const ephemeralRedemption=await readFile(new URL("../supabase/migrations/20261220161745_pairwise_invitation_ephemeral_redemption_v1.sql",import.meta.url),"utf8");
const ephemeralNormalized=ephemeralRedemption.toLowerCase().replace(/\s+/g," ");
assert.match(ephemeralNormalized,/delete from private\.pairwise_invitation_bindings/);
assert.match(ephemeralNormalized,/drop column redeemer_id/);
assert.match(ephemeralNormalized,/drop column redeemed_at/);
assert.match(ephemeralNormalized,/insert into private\.pairwise_contacts\(user_a,user_b,invitation_key_hash\)/);
assert.match(ephemeralNormalized,/l\.invitation_key_hash/);
assert.doesNotMatch(ephemeralNormalized,/create table[^;]*redeemer_id/);
assert.doesNotMatch(ephemeralNormalized,/redeemer_id\s+uuid\s+(not null|null)/);
assert.match(ephemeralNormalized,/grant execute on function public\.redeem_pairwise_invitation_for_service_v1\(text,uuid\) to service_role/);

const retiredInvitationWrappers=await readFile(new URL("../supabase/migrations/20261220161945_remove_obsolete_pairwise_invitation_v2_wrappers.sql",import.meta.url),"utf8");

const randomSurrogateMigration=await readFile(new URL("../supabase/migrations/20261221224616_pairwise_random_64bit_contact_surrogates_v1.sql",import.meta.url),"utf8");
const randomNormalized=randomSurrogateMigration.toLowerCase().replace(/\s+/g," ");
assert.match(randomNormalized,/delete from private\.pairwise_contacts/);
assert.match(randomNormalized,/drop column if exists created_at/);
assert.match(randomNormalized,/add column invitation_key_hash text not null/);
assert.match(randomNormalized,/gen_random_bytes\(8\)/);
assert.match(randomNormalized,/encode\(v_hash,'hex'\)/);
assert.match(randomNormalized,/\[0-9a-f\]\{16\}/);
assert.match(randomNormalized,/\[0-9a-f\]\{64\}/);
assert.doesNotMatch(randomNormalized,/voicelink:pairwise-contact:v1/);
console.log("random 64-bit pairwise contact surrogate migration contract passed");

const hashOnlyRedemption = await readFile(new URL("../supabase/migrations/20261222002915_pairwise_contact_linked_inbox_message_v1.sql", import.meta.url), "utf8");
const hashOnlyRedemptionNormalized = hashOnlyRedemption.toLowerCase().replace(/\s+/g, " ");
assert.match(hashOnlyRedemptionNormalized, /p_invitation_hash text/);
assert.match(hashOnlyRedemptionNormalized, /decode\(p_invitation_hash, 'hex'\)/);
assert.match(hashOnlyRedemptionNormalized, /gen_random_bytes\(8\)/);
assert.doesNotMatch(hashOnlyRedemptionNormalized, /p_invitation_id|convert_to\(p_invitation_id/);
const hashOnlyPayloadLookup = await readFile(new URL("../supabase/functions/redeem-pairwise-invitation/index.ts", import.meta.url), "utf8");
assert.match(hashOnlyPayloadLookup, /p_invitation_hash:invitationHash/);
assert.doesNotMatch(hashOnlyPayloadLookup, /p_invitation_id/);

const contactLinkedInbox = await readFile(new URL("../supabase/migrations/20261222002915_pairwise_contact_linked_inbox_message_v1.sql", import.meta.url), "utf8");
const contactLinkedNormalized = contactLinkedInbox.toLowerCase().replace(/\s+/g, " ");
assert.match(contactLinkedNormalized, /drop trigger if exists pairwise_invitation_contact_linked_broadcast/);
assert.match(contactLinkedNormalized, /drop function if exists private\.broadcast_pairwise_contact_linked_v1/);
assert.match(contactLinkedNormalized, /drop function if exists public\.get_pairwise_contacts_v2/);
assert.match(contactLinkedNormalized, /drop column if exists invitation_key_hash/);
assert.match(contactLinkedNormalized, /pair_created boolean/);
assert.match(contactLinkedNormalized, /local_is_canonical_a boolean/);
assert.doesNotMatch(contactLinkedNormalized, /realtime\.send/);
assert.match(contactLinkedNormalized, /redeem_pairwise_invitation_for_service_v2/);

