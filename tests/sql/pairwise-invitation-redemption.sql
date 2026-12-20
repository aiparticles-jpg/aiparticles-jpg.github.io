-- Transactional integration test for both new and already-linked pair redemptions.
-- All test writes are rolled back by the sentinel exception below.
do $test$
declare
  v_existing private.pairwise_contacts%rowtype;
  v_owner uuid;
  v_redeemer uuid;
  v_new_owner uuid;
  v_new_redeemer uuid;
  v_token text;
  v_hash bytea;
  v_payload jsonb;
  v_result record;
  v_pair_count bigint;
  v_preview text;
  v_surrogate_a text;
  v_surrogate_b text;
begin
  begin
    select * into v_existing from private.pairwise_contacts limit 1;
    if not found then raise exception 'test_requires_an_existing_pair'; end if;
    v_owner:=v_existing.user_a;
    v_redeemer:=v_existing.user_b;
    select count(*) into v_pair_count from private.pairwise_contacts
      where user_a=v_existing.user_a and user_b=v_existing.user_b;
    v_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
    v_hash:=extensions.digest(convert_to(v_token,'UTF8'),'sha256');
    v_payload:=jsonb_build_object('push_subscription_ciphertext','ciphertext-marker','test_marker','existing-pair');
    insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
    values(v_hash,v_owner,v_payload);

    if public.get_pairwise_invitation_payload_for_service_v1(v_token,v_redeemer)<>v_payload then
      raise exception 'payload_prefetch_mismatch';
    end if;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
      raise exception 'payload_prefetch_consumed_invitation';
    end if;
    v_preview:=public.inspect_pairwise_invitation_for_service_v1(v_token,v_redeemer);
    if v_preview<>v_existing.user_a_surrogate_for_b then raise exception 'preview_existing_pair_surrogate_mismatch'; end if;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
      raise exception 'preview_consumed_invitation';
    end if;

    select * into v_result from public.redeem_pairwise_invitation_for_service_v2(v_token,v_redeemer);
    if v_result.contact_surrogate<>v_existing.user_a_surrogate_for_b then raise exception 'existing_pair_redeemer_surrogate_changed'; end if;
    if v_result.redeemer_surrogate_for_owner<>v_existing.user_b_surrogate_for_a then raise exception 'existing_pair_owner_surrogate_changed'; end if;
    if v_result.invitation_payload<>v_payload then raise exception 'existing_pair_invitation_payload_not_returned'; end if;
    if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then raise exception 'existing_pair_invitation_not_consumed'; end if;
    if (select count(*) from private.pairwise_contacts where user_a=v_existing.user_a and user_b=v_existing.user_b)<>v_pair_count then
      raise exception 'existing_pair_duplicate_created';
    end if;
    begin
      perform * from public.redeem_pairwise_invitation_for_service_v2(v_token,v_redeemer);
      raise exception 'replayed_invitation_was_accepted';
    exception when others then
      if sqlerrm<>'invitation_invalid_or_already_used' then raise; end if;
    end;

    select a.id,b.id into v_new_owner,v_new_redeemer from auth.users a cross join auth.users b
      where a.id<b.id and not exists(select 1 from private.pairwise_contacts p where p.user_a=a.id and p.user_b=b.id)
      limit 1;
    if v_new_owner is null or v_new_redeemer is null then raise exception 'test_requires_two_users_without_existing_pair'; end if;
    v_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
    v_hash:=extensions.digest(convert_to(v_token,'UTF8'),'sha256');
    v_payload:=jsonb_build_object('test_marker','new-pair');
    insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
    values(v_hash,v_new_owner,v_payload);
    if public.inspect_pairwise_invitation_for_service_v1(v_token,v_new_redeemer) is not null then
      raise exception 'preview_new_pair_unexpectedly_found_existing_pair';
    end if;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
      raise exception 'new_pair_preview_consumed_invitation';
    end if;

    select * into v_result from public.redeem_pairwise_invitation_for_service_v2(v_token,v_new_redeemer);
    v_surrogate_a:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:a:'||v_token,'UTF8'),'sha256'),'hex');
    v_surrogate_b:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:b:'||v_token,'UTF8'),'sha256'),'hex');
    if v_result.contact_surrogate<>v_surrogate_a or v_result.redeemer_surrogate_for_owner<>v_surrogate_b then
      raise exception 'new_pair_surrogate_mapping_changed';
    end if;
    if not exists(select 1 from private.pairwise_contacts where user_a=v_new_owner and user_b=v_new_redeemer
      and user_a_surrogate_for_b=v_surrogate_a and user_b_surrogate_for_a=v_surrogate_b) then
      raise exception 'new_pair_not_created';
    end if;
    if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then raise exception 'new_pair_invitation_not_consumed'; end if;

    raise exception 'pairwise_redemption_test_rollback';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'pairwise_redemption_test_rollback' then raise; end if;
  end;
end;
$test$;
