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
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  select b.owner_id,b.invitation_payload into v_owner,v_payload
    from private.pairwise_invitation_bindings b
    where b.token_hash=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;
  return v_payload;
end;
$function$;
revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) to service_role;
