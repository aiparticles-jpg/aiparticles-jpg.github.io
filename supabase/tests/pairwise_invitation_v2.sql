-- Pairwise v2 invitation integration test.
-- Requires two registered anonymous users. All writes are rolled back.
begin;

do $test$
declare
  v_owner uuid;
  v_redeemer uuid;
  v_invitation_id text;
  v_token_hash bytea;
  v_surrogate text;
  v_context text;
  v_returned_hash text;
  v_redeemed_again boolean := false;
begin
  if has_function_privilege('anon', 'public.create_pairwise_invitation_v2()', 'EXECUTE')
     or has_function_privilege('anon', 'public.redeem_pairwise_invitation_v2(text)', 'EXECUTE') then
    raise exception 'pairwise_invitation_rpc_executable_by_anon';
  end if;
  if not has_function_privilege('authenticated', 'public.create_pairwise_invitation_v2()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.redeem_pairwise_invitation_v2(text)', 'EXECUTE') then
    raise exception 'pairwise_invitation_rpc_not_granted_to_authenticated';
  end if;

  select d1.user_id, d2.user_id
    into v_owner, v_redeemer
  from private.device_registrations d1
  join private.device_registrations d2 on d1.user_id <> d2.user_id
  join auth.users u1 on u1.id = d1.user_id and u1.is_anonymous is true
  join auth.users u2 on u2.id = d2.user_id and u2.is_anonymous is true
  order by d1.registered_at, d2.registered_at
  limit 1;

  if v_owner is null or v_redeemer is null then
    raise exception 'test_requires_two_registered_anonymous_users';
  end if;

  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_owner::text, 'role', 'authenticated', 'is_anonymous', true)::text,
    true
  );

  v_invitation_id := public.create_pairwise_invitation_v2();
  if length(v_invitation_id) <> 43 or v_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'pairwise_invitation_format_invalid';
  end if;
  v_token_hash := extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256');

  if not exists (
    select 1 from private.pairwise_invitation_bindings
    where token_hash = v_token_hash and owner_id = v_owner and redeemer_id is null
  ) then
    raise exception 'pairwise_invitation_binding_not_created';
  end if;

  if not exists (
    select 1 from public.invitations
    where token_hash = v_token_hash and owner_id = v_owner
  ) then
    raise exception 'pairwise_invitation_claim_not_created';
  end if;

  perform set_config('request.jwt.claim.sub', v_redeemer::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_redeemer::text, 'role', 'authenticated', 'is_anonymous', true)::text,
    true
  );

  select contact_surrogate, conversation_context, invitation_key_hash
    into v_surrogate, v_context, v_returned_hash
  from public.redeem_pairwise_invitation_v2(v_invitation_id);

  if v_surrogate is null or v_surrogate !~ '^[0-9a-f]{64}$'
     or v_context is null or v_context !~ '^[0-9a-f]{64}$'
     or v_returned_hash <> encode(v_token_hash, 'hex') then
    raise exception 'pairwise_redemption_response_invalid';
  end if;

  if exists (select 1 from public.invitations where token_hash = v_token_hash) then
    raise exception 'pairwise_invitation_not_consumed';
  end if;
  if not exists (
    select 1 from private.pairwise_invitation_bindings
    where token_hash = v_token_hash and owner_id = v_owner
      and redeemer_id = v_redeemer and redeemed_at is not null
  ) then
    raise exception 'pairwise_invitation_binding_not_redeemed';
  end if;
  if not exists (
    select 1 from public.links
    where user_a = least(v_owner, v_redeemer)
      and user_b = greatest(v_owner, v_redeemer)
  ) then
    raise exception 'pairwise_redemption_did_not_link_contacts';
  end if;

  begin
    perform * from public.redeem_pairwise_invitation_v2(v_invitation_id);
    v_redeemed_again := true;
  exception when sqlstate 'P0001' then
    null;
  end;
  if v_redeemed_again then
    raise exception 'pairwise_invitation_replay_was_not_rejected';
  end if;
end;
$test$;

rollback;
