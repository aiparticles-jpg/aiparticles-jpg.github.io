-- Live-database SQL regression test for server-issued invitations.
-- Requires two existing anonymous users with private.device_registrations rows.
-- All invitation/link writes are rolled back at the end; no IDs are printed.
begin;

do $test$
declare
  v_owner uuid;
  v_redeemer uuid;
  v_invitation_id text;
  v_surrogate text;
  v_context text;
  v_redeemed_again boolean := false;
begin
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

  v_invitation_id := public.create_invitation_v1();
  if length(v_invitation_id) <> 43 or v_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'server_issued_invitation_format_invalid';
  end if;

  if not exists (
    select 1 from public.invitations
    where token_hash = extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256')
      and owner_id = v_owner
  ) then
    raise exception 'invitation_hash_not_stored_for_owner';
  end if;

  perform set_config('request.jwt.claim.sub', v_redeemer::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_redeemer::text, 'role', 'authenticated', 'is_anonymous', true)::text,
    true
  );

  select contact_surrogate, conversation_context
    into v_surrogate, v_context
  from public.redeem_invitation_v1(v_invitation_id);

  if v_surrogate is null or length(v_surrogate) <> 64
     or v_context is null or length(v_context) <> 64 then
    raise exception 'redemption_did_not_return_opaque_pairwise_identity';
  end if;

  if exists (
    select 1 from public.invitations
    where token_hash = extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256')
  ) then
    raise exception 'redeemed_invitation_hash_not_deleted';
  end if;

  if not exists (
    select 1 from public.links
    where user_a = least(v_owner, v_redeemer)
      and user_b = greatest(v_owner, v_redeemer)
  ) then
    raise exception 'redemption_did_not_create_contact_link';
  end if;

  begin
    perform * from public.redeem_invitation_v1(v_invitation_id);
    v_redeemed_again := true;
  exception when sqlstate 'P0001' then
    null;
  end;
  if v_redeemed_again then
    raise exception 'repeated_redemption_was_not_rejected';
  end if;

  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', v_redeemer::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  begin
    perform public.create_invitation_v1();
    raise exception 'non_anonymous_invitation_creation_was_not_rejected';
  exception when insufficient_privilege then
    null;
  end;
end;
$test$;

rollback;
