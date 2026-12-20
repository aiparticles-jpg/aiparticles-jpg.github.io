-- Pairwise v2 one-time invitation integration test.
-- Requires two existing anonymous Auth users. All writes are rolled back.
begin;

do $test$
declare
  v_owner uuid;
  v_redeemer uuid;
  v_invitation_id text;
  v_token_hash bytea;
  v_owner_id uuid;
  v_surrogate text;
  v_reverse_surrogate text;
  v_ciphertext text;
  v_redeemed_again boolean := false;
  v_user_a uuid;
  v_user_b uuid;
  v_surrogate_a text;
  v_surrogate_b text;
begin
  if exists (
    select 1 from information_schema.columns
    where column_name='conversation_context'
      and table_schema in ('public','private')
  ) then
    raise exception 'conversation_context_column_still_exists';
  end if;
  if exists (
    select 1 from information_schema.columns
    where table_schema='private' and table_name='pairwise_invitation_bindings'
      and column_name in ('redeemer_id','redeemed_at')
  ) then
    raise exception 'invitation_binding_retains_redeemer_metadata';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema='private' and table_name='pairwise_inbox_messages'
      and column_name='push_bootstrap_ciphertext'
  ) then
    raise exception 'reverse_push_bootstrap_side_column_still_exists';
  end if;
  if to_regprocedure('public.consume_pairwise_push_bootstrap_v1(uuid,bigint)') is not null
     or to_regprocedure('public.submit_pairwise_message_with_push_bootstrap_v1(uuid,text,bigint,jsonb,text)') is not null then
    raise exception 'obsolete_reverse_push_bootstrap_rpc_still_exists';
  end if;

  if not has_function_privilege('service_role',
      'public.resolve_pairwise_push_permission_target_v1(uuid,text)', 'EXECUTE')
     or has_function_privilege('authenticated',
      'public.resolve_pairwise_push_permission_target_v1(uuid,text)', 'EXECUTE') then
    raise exception 'pairwise_push_target_resolver_grants_invalid';
  end if;
  if position('push_permission_ciphertext' in pg_get_functiondef('public.submit_pairwise_message_v1(text,bigint,jsonb)'::regprocedure))=0 then
    raise exception 'pairwise_message_retry_does_not_preserve_push_permission_payload';
  end if;

  if not has_function_privilege('service_role',
      'public.create_pairwise_invitation_with_push_v1(uuid,text)', 'EXECUTE')
     or not has_function_privilege('service_role',
      'public.redeem_pairwise_invitation_for_service_v1(text,uuid)', 'EXECUTE') then
    raise exception 'service_invitation_rpc_grants_missing';
  end if;

  select u1.id,u2.id into v_owner,v_redeemer
  from auth.users u1
  join auth.users u2 on u1.id<>u2.id
  where u1.is_anonymous is true and u2.is_anonymous is true
    and not exists(select 1 from private.pairwise_contacts l
      where l.user_a=least(u1.id,u2.id) and l.user_b=greatest(u1.id,u2.id))
  order by u1.created_at,u2.created_at
  limit 1;

  if v_owner is null or v_redeemer is null then
    raise exception 'test_requires_two_anonymous_auth_users';
  end if;

  v_invitation_id:=public.create_pairwise_invitation_with_push_v1(v_owner,null);
  v_token_hash:=extensions.digest(convert_to(v_invitation_id,'UTF8'),'sha256');

  if not exists (
    select 1 from private.pairwise_invitation_bindings
    where token_hash=v_token_hash and owner_id=v_owner
      and owner_subscription_ciphertext is null
  ) then
    raise exception 'pairwise_invitation_binding_not_created';
  end if;

  select owner_id,contact_surrogate,redeemer_surrogate_for_owner,owner_subscription_ciphertext
    into v_owner_id,v_surrogate,v_reverse_surrogate,v_ciphertext
  from public.redeem_pairwise_invitation_for_service_v1(v_invitation_id,v_redeemer);

  if v_owner_id<>v_owner or v_surrogate is null or v_surrogate !~ '^[0-9a-f]{64}$'
     or v_reverse_surrogate is null or v_reverse_surrogate !~ '^[0-9a-f]{64}$'
     or v_ciphertext is not null then
    raise exception 'pairwise_redemption_response_invalid';
  end if;

  if exists (
    select 1 from private.pairwise_invitation_bindings where token_hash=v_token_hash
  ) then
    raise exception 'pairwise_invitation_row_not_deleted';
  end if;

  select user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a
    into v_user_a,v_user_b,v_surrogate_a,v_surrogate_b
  from private.pairwise_contacts
  where user_a=least(v_owner,v_redeemer) and user_b=greatest(v_owner,v_redeemer);

  if v_user_a is null
     or v_surrogate_a<>encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:a:'||v_invitation_id,'UTF8'),'sha256'),'hex')
     or v_surrogate_b<>encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:b:'||v_invitation_id,'UTF8'),'sha256'),'hex') then
    raise exception 'pairwise_contact_surrogates_not_derived_from_invitation_id';
  end if;

  if v_surrogate is distinct from (case when v_redeemer=v_user_a then v_surrogate_b else v_surrogate_a end)
     or v_reverse_surrogate is distinct from (case when v_owner=v_user_a then v_surrogate_b else v_surrogate_a end) then
    raise exception 'pairwise_directional_surrogate_mapping_invalid';
  end if;

  begin
    perform * from public.redeem_pairwise_invitation_for_service_v1(v_invitation_id,v_redeemer);
    v_redeemed_again:=true;
  exception when sqlstate 'P0001' then
    null;
  end;
  if v_redeemed_again then
    raise exception 'pairwise_invitation_replay_was_not_rejected';
  end if;
end;
$test$;

rollback;
