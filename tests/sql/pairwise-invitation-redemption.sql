-- Transactional integration test for preview, payload preparation, pair reuse, and races.
-- All test writes are rolled back by the sentinel exception below.
do $test$
declare
  v_existing private.pairwise_contacts%rowtype;
  v_owner uuid;
  v_redeemer uuid;
  v_new_owner uuid;
  v_new_redeemer uuid;
  v_token text;
  v_second_token text;
  v_hash bytea;
  v_second_hash bytea;
  v_payload jsonb;
  v_prepared jsonb;
  v_second_prepared jsonb;
  v_result record;
  v_second_result record;
  v_pair_count bigint;
  v_preview text;
  v_expected text;
  v_second_expected text;
begin
  begin
    -- Existing pair: prepare current subscription ciphertext without consuming invite.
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

    v_prepared:=public.get_pairwise_invitation_payload_for_service_v1(v_token,v_redeemer);
    if v_prepared->'invitation_payload'<>v_payload then raise exception 'payload_prefetch_mismatch'; end if;
    v_expected:=v_prepared->>'redeemer_surrogate_for_owner';
    if v_expected<>v_existing.user_b_surrogate_for_a then raise exception 'prepared_existing_pair_sender_surrogate_mismatch'; end if;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
      raise exception 'payload_prefetch_consumed_invitation';
    end if;

    v_preview:=public.inspect_pairwise_invitation_for_service_v1(v_token,v_redeemer);
    if v_preview<>v_existing.user_a_surrogate_for_b then raise exception 'preview_existing_pair_surrogate_mismatch'; end if;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then
      raise exception 'preview_consumed_invitation';
    end if;

    select * into v_result
      from public.redeem_pairwise_invitation_for_service_v2(v_token,v_redeemer,v_expected);
    if v_result.contact_surrogate<>v_existing.user_a_surrogate_for_b then raise exception 'existing_pair_redeemer_surrogate_changed'; end if;
    if v_result.redeemer_surrogate_for_owner<>v_existing.user_b_surrogate_for_a then raise exception 'existing_pair_owner_surrogate_changed'; end if;
    if v_result.invitation_payload<>v_payload then raise exception 'existing_pair_invitation_payload_not_returned'; end if;
    if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_hash) then raise exception 'existing_pair_invitation_not_consumed'; end if;
    if (select count(*) from private.pairwise_contacts where user_a=v_existing.user_a and user_b=v_existing.user_b)<>v_pair_count then
      raise exception 'existing_pair_duplicate_created';
    end if;
    begin
      perform * from public.redeem_pairwise_invitation_for_service_v2(v_token,v_redeemer,v_expected);
      raise exception 'replayed_invitation_was_accepted';
    exception when others then
      if sqlerrm<>'invitation_invalid_or_already_used' then raise; end if;
    end;

    -- New pair: simulate two invitations being prepared before either is redeemed.
    select a.id,b.id into v_new_owner,v_new_redeemer from auth.users a cross join auth.users b
      where a.id<b.id and not exists(select 1 from private.pairwise_contacts p where p.user_a=a.id and p.user_b=b.id)
      limit 1;
    if v_new_owner is null or v_new_redeemer is null then raise exception 'test_requires_two_users_without_existing_pair'; end if;

    v_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
    v_second_token:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
    v_hash:=extensions.digest(convert_to(v_token,'UTF8'),'sha256');
    v_second_hash:=extensions.digest(convert_to(v_second_token,'UTF8'),'sha256');
    v_payload:=jsonb_build_object('test_marker','new-pair-first');
    insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
    values(v_hash,v_new_owner,v_payload);
    insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
    values(v_second_hash,v_new_owner,jsonb_build_object('push_subscription_ciphertext','ciphertext-marker-2','test_marker','new-pair-second'));

    v_prepared:=public.get_pairwise_invitation_payload_for_service_v1(v_token,v_new_redeemer);
    v_second_prepared:=public.get_pairwise_invitation_payload_for_service_v1(v_second_token,v_new_redeemer);
    v_expected:=v_prepared->>'redeemer_surrogate_for_owner';
    v_second_expected:=v_second_prepared->>'redeemer_surrogate_for_owner';
    if v_expected=v_second_expected then raise exception 'new_invitation_ids_unexpectedly_share_surrogate'; end if;
    if public.inspect_pairwise_invitation_for_service_v1(v_token,v_new_redeemer) is not null then
      raise exception 'preview_new_pair_unexpectedly_found_existing_pair';
    end if;

    select * into v_result
      from public.redeem_pairwise_invitation_for_service_v2(v_token,v_new_redeemer,v_expected);
    if v_result.redeemer_surrogate_for_owner<>v_expected then raise exception 'new_pair_initial_sender_surrogate_mismatch'; end if;

    -- The second prepared permission used the losing invitation's provisional surrogate.
    -- The DB must reject it before consuming that invitation; the Edge Function then re-prepares.
    begin
      perform * from public.redeem_pairwise_invitation_for_service_v2(v_second_token,v_new_redeemer,v_second_expected);
      raise exception 'stale_prepared_surrogate_was_accepted';
    exception when sqlstate '40001' then
      null;
    end;
    if not exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_second_hash) then
      raise exception 'stale_prepared_surrogate_consumed_invitation';
    end if;

    v_second_prepared:=public.get_pairwise_invitation_payload_for_service_v1(v_second_token,v_new_redeemer);
    v_second_expected:=v_second_prepared->>'redeemer_surrogate_for_owner';
    if v_second_expected<>v_result.redeemer_surrogate_for_owner then raise exception 'reprepared_surrogate_did_not_match_existing_pair'; end if;
    select * into v_second_result
      from public.redeem_pairwise_invitation_for_service_v2(v_second_token,v_new_redeemer,v_second_expected);
    if v_second_result.contact_surrogate<>v_result.contact_surrogate or
       v_second_result.redeemer_surrogate_for_owner<>v_result.redeemer_surrogate_for_owner then
      raise exception 'second_invitation_did_not_reuse_existing_pair';
    end if;
    if (select count(*) from private.pairwise_contacts where user_a=v_new_owner and user_b=v_new_redeemer)<>1 then
      raise exception 'concurrent_pair_redemption_created_duplicate';
    end if;
    if exists(select 1 from private.pairwise_invitation_bindings where token_hash=v_second_hash) then
      raise exception 'second_invitation_not_consumed_after_reprepare';
    end if;

    raise exception 'pairwise_redemption_test_rollback';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'pairwise_redemption_test_rollback' then raise; end if;
  end;
end;
$test$;
