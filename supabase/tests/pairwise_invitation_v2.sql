-- Transactional integration test for random 64-bit aliases and rejection of repeat invitations.
-- All test writes are rolled back by the sentinel exception below.
do $test$
declare
 v_owner uuid; v_redeemer uuid; v_token text; v_second_token text;
 v_hash bytea; v_second_hash bytea; v_payload jsonb; v_prepared jsonb;
 v_result record; v_preview text; v_count bigint;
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
  if not exists(select 1 from private.pairwise_contacts p where p.user_a=least(v_owner,v_redeemer)
    and p.user_b=greatest(v_owner,v_redeemer) and p.invitation_key_hash=encode(v_hash,'hex')) then
    raise exception 'pair_record_secret_hash_missing';
  end if;
  if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then raise exception 'invitation_not_consumed'; end if;

  v_second_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_second_hash:=extensions.digest(convert_to(v_second_token,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
   values(v_second_hash,v_owner,jsonb_build_object('test_marker','repeat'));
  select count(*) into v_count from private.pairwise_contacts where user_a=least(v_owner,v_redeemer) and user_b=greatest(v_owner,v_redeemer);
  v_preview:=public.inspect_pairwise_invitation_for_service_v1(encode(v_second_hash,'hex'),v_redeemer);
  if v_preview is distinct from v_result.contact_surrogate then raise exception 'existing_pair_preview_missing_or_wrong'; end if;
  begin
   perform * from public.redeem_pairwise_invitation_for_service_v2(encode(v_second_hash,'hex'),v_redeemer);
   raise exception 'repeat_redemption_should_have_failed';
  exception when sqlstate 'P0001' then
   if sqlerrm<>'pairwise_contact_already_exists' then raise; end if;
  end;
  if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_second_hash) then
   raise exception 'rejected_invitation_was_consumed';
  end if;
  if (select count(*) from private.pairwise_contacts where user_a=least(v_owner,v_redeemer)
    and user_b=greatest(v_owner,v_redeemer))<>v_count then raise exception 'repeat_redemption_changed_pair_count'; end if;
  if (select invitation_key_hash from private.pairwise_contacts where user_a=least(v_owner,v_redeemer)
    and user_b=greatest(v_owner,v_redeemer))<>encode(v_hash,'hex') then raise exception 'repeat_redemption_changed_original_secret_hash'; end if;
  raise exception 'pairwise_random_surrogate_test_rollback';
 exception when sqlstate 'P0001' then
  if sqlerrm<>'pairwise_random_surrogate_test_rollback' then raise; end if;
 end;
end;
$test$;
