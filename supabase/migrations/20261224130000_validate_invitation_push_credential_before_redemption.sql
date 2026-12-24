create or replace function public.get_pairwise_invitation_payload_for_service_v1(
  p_invitation_id text,
  p_redeemer_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_payload jsonb;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  select b.owner_id, b.invitation_payload
    into v_owner, v_payload
  from private.pairwise_invitation_bindings b
  where b.token_hash = extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');

  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner = p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;

  return jsonb_build_object('owner_id', v_owner, 'invitation_payload', v_payload);
end;
$function$;

create function public.invalidate_pairwise_invitation_for_service_v1(
  p_invitation_id text,
  p_redeemer_id uuid,
  p_expected_owner_id uuid
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
begin
  if p_redeemer_id is null or p_expected_owner_id is null
     or p_invitation_id is null or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  select b.owner_id
    into v_owner
  from private.pairwise_invitation_bindings b
  where b.token_hash = extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256')
  for update;

  if v_owner is null then return false; end if;
  if v_owner <> p_expected_owner_id or v_owner = p_redeemer_id then return false; end if;

  delete from private.pairwise_invitation_bindings b
  where b.token_hash = extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');

  return found;
end;
$function$;

revoke all on function public.invalidate_pairwise_invitation_for_service_v1(text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.invalidate_pairwise_invitation_for_service_v1(text, uuid, uuid) to service_role;
