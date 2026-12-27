-- Transactional integration test for random 64-bit aliases and reuse of existing pairs.
-- All test writes are rolled back by the sentinel exception below.
do $test$
declare
 v_owner uuid; v_redeemer uuid; v_token text; v_second_token text;
 v_hash bytea; v_second_hash bytea; v_payload jsonb; v_prepared jsonb;
 v_result record; v_second_result record; v_preview text; v_count bigint;
begin
 begin
  select a.id,b.id into v_owner,v_redeemer from auth.users a cross join auth.users b
   where a.id<>b.id and a.is_anonymous and b.is_anonymous
   and not exists(select 1 from private.pairwise_contacts p where p.user_a=least(a.id,b.id) and p.user_b=greatest(a.id,b.id))
   limit 1;
  if v_owner is null or v_redeemer is null then raise exception 'test_requires_two_anonymous_auth_users'; end if;

  v_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_token,'UTF8'),'sha256');
  v_payload:=jsonb_build_object('push_subscription_ciphertext','ciphertext-marker','test_marker','new-pair');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload) values(v_hash,v_owner,v_payload);
  v_prepared:=public.get_pairwise_invitation_payload_for_service_v1(encode(v_hash,'hex'),v_redeemer);
  if v_prepared->'invitation_payload'<>v_payload or v_prepared ? 'redeemer_surrogate_for_owner' then raise exception 'invalid_payload_preflight'; end if;
  v_preview:=public.inspect_pairwise_invitation_for_service_v1(encode(v_hash,'hex'),v_redeemer);
  if v_preview is not null then raise exception 'new_pair_preview_must_not_predict_random_alias'; end if;

  select * into v_result from public.redeem_pairwise_invitation_for_service_v2(encode(v_hash,'hex'),v_redeemer);
  if v_result.owner_id<>v_owner or v_result.invitation_payload<>v_payload then raise exception 'redemption_response_invalid'; end if;
  if v_result.contact_surrogate !~ '^[0-9a-f]{16}$' or v_result.redeemer_surrogate_for_owner !~ '^[0-9a-f]{16}$' then raise exception 'random_alias_format_invalid'; end if;
  if v_result.contact_surrogate=v_result.redeemer_surrogate_for_owner then raise exception 'directional_aliases_not_independent'; end if;
  if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then raise exception 'invitation_not_consumed'; end if;

  v_second_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_second_hash:=extensions.digest(convert_to(v_second_token,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
   values(v_second_hash,v_owner,jsonb_build_object('test_marker','repeat'));
  select count(*) into v_count from private.pairwise_contacts where user_a=least(v_owner,v_redeemer) and user_b=greatest(v_owner,v_redeemer);
  v_preview:=public.inspect_pairwise_invitation_for_service_v1(encode(v_second_hash,'hex'),v_redeemer);
  if v_preview is distinct from v_result.contact_surrogate then raise exception 'existing_pair_preview_missing_or_wrong'; end if;
  select * into v_second_result
  from public.redeem_pairwise_invitation_for_service_v2(encode(v_second_hash,'hex'),v_redeemer);
  if v_second_result.pair_created then raise exception 'existing_pair_was_created_again'; end if;
  if v_second_result.contact_surrogate is distinct from v_result.contact_surrogate
     or v_second_result.redeemer_surrogate_for_owner is distinct from v_result.redeemer_surrogate_for_owner then
   raise exception 'existing_pair_surrogate_changed';
  end if;
  if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_second_hash) then
   raise exception 'repeat_invitation_not_consumed';
  end if;
  if (select count(*) from private.pairwise_contacts where user_a=least(v_owner,v_redeemer)
    and user_b=greatest(v_owner,v_redeemer))<>v_count then raise exception 'repeat_redemption_changed_pair_count'; end if;
  raise exception 'pairwise_random_surrogate_test_rollback';
 exception when sqlstate 'P0001' then
  if sqlerrm<>'pairwise_random_surrogate_test_rollback' then raise; end if;
 end;
end;
$test$;


-- Revocation is owner-bound, one-time, and unavailable to browser roles.
do $revoke_test$
declare
  v_owner uuid;
  v_hash bytea;
  v_hash_hex text;
begin
  if has_function_privilege('anon', 'public.revoke_pairwise_invitation_for_service_v1(text,uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.revoke_pairwise_invitation_for_service_v1(text,uuid)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.revoke_pairwise_invitation_for_service_v1(text,uuid)', 'EXECUTE') then
    raise exception 'pairwise_invitation_revoke_grants_invalid';
  end if;

  select id into v_owner from auth.users order by created_at limit 1;
  if v_owner is null then raise exception 'pairwise_invitation_revoke_test_requires_auth_user'; end if;
  v_hash := extensions.gen_random_bytes(32);
  v_hash_hex := encode(v_hash, 'hex');
  insert into private.pairwise_invitation_bindings(token_hash, owner_id, invitation_payload)
  values(v_hash, v_owner, '{}'::jsonb);

  if not public.revoke_pairwise_invitation_for_service_v1(v_hash_hex, v_owner) then
    raise exception 'pairwise_invitation_owner_revoke_failed';
  end if;
  if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
    raise exception 'pairwise_invitation_revoke_did_not_delete';
  end if;
  if public.revoke_pairwise_invitation_for_service_v1(v_hash_hex, v_owner) then
    raise exception 'pairwise_invitation_revoke_not_idempotent';
  end if;
  raise exception 'pairwise_invitation_revoke_test_rollback';
exception when sqlstate 'P0001' then
  if sqlerrm <> 'pairwise_invitation_revoke_test_rollback' then raise; end if;
end;
$revoke_test$;
