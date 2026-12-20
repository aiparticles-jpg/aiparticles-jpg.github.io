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
  v_context text;
  v_returned_hash text;
  v_ciphertext text;
  v_redeemed_again boolean := false;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema='private' and table_name='pairwise_invitation_bindings'
      and column_name in ('redeemer_id','redeemed_at')
  ) then
    raise exception 'invitation_binding_retains_redeemer_metadata';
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

  select owner_id,contact_surrogate,conversation_context,invitation_key_hash,owner_subscription_ciphertext
    into v_owner_id,v_surrogate,v_context,v_returned_hash,v_ciphertext
  from public.redeem_pairwise_invitation_for_service_v1(v_invitation_id,v_redeemer);

  if v_owner_id<>v_owner or v_surrogate is null or v_surrogate !~ '^[0-9a-f]{64}$'
     or v_context is null or v_context !~ '^[0-9a-f]{64}$'
     or v_returned_hash<>encode(v_token_hash,'hex') or v_ciphertext is not null then
    raise exception 'pairwise_redemption_response_invalid';
  end if;

  if exists (
    select 1 from private.pairwise_invitation_bindings where token_hash=v_token_hash
  ) then
    raise exception 'pairwise_invitation_row_not_deleted';
  end if;

  if not exists (
    select 1 from private.pairwise_contacts
    where user_a=least(v_owner,v_redeemer)
      and user_b=greatest(v_owner,v_redeemer)
      and invitation_key_hash=encode(v_token_hash,'hex')
  ) then
    raise exception 'pairwise_contact_or_invitation_hash_not_saved';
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
