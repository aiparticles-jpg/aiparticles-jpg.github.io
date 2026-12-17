-- Versioned invitation RPCs for the pairwise identity rollout.
-- Legacy create_invitation/submit_message remain untouched for the active client.

create or replace function public.create_invitation_v1()
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_invitation_id text;
begin
  if v_owner_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;

  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from private.device_registrations d
    where d.user_id = v_owner_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;

  -- 32 cryptographically random bytes, unpadded base64url (43 characters).
  v_invitation_id := translate(
    rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='),
    '+/',
    '-_'
  );

  insert into public.invitations (token_hash, owner_id)
  values (
    extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256'),
    v_owner_id
  );

  return v_invitation_id;
end;
$function$;

create or replace function public.redeem_invitation_v1(p_invitation_id text)
returns table (
  contact_surrogate text,
  conversation_context text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_redeemer_id uuid := auth.uid();
  v_owner_id uuid;
begin
  if v_redeemer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;

  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from private.device_registrations d
    where d.user_id = v_redeemer_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;

  if p_invitation_id is null
     or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  -- Atomic one-time claim. A concurrent redemption can obtain this row only once.
  delete from public.invitations
  where token_hash = extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256')
  returning owner_id into v_owner_id;

  if v_owner_id is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;

  if v_owner_id = v_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;

  insert into public.links (user_a, user_b)
  values (least(v_owner_id, v_redeemer_id), greatest(v_owner_id, v_redeemer_id))
  on conflict (user_a, user_b) do nothing;

  return query
  select
    private.derive_pairwise_surrogate_v1(v_redeemer_id, v_owner_id),
    private.derive_conversation_context_v1(v_owner_id, v_redeemer_id);
end;
$function$;

revoke all on function public.create_invitation_v1() from public, anon, authenticated;
revoke all on function public.redeem_invitation_v1(text) from public, anon, authenticated;
grant execute on function public.create_invitation_v1() to authenticated;
grant execute on function public.redeem_invitation_v1(text) to authenticated;

comment on function public.create_invitation_v1() is
  'Creates a server-generated 256-bit one-time invitation for a registered anonymous device; stores only its SHA-256 hash.';
comment on function public.redeem_invitation_v1(text) is
  'Atomically redeems a one-time invitation and returns only the redeemer-specific contact surrogate and pair-scoped context.';
