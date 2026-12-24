create or replace function public.inspect_pairwise_invitation_for_service_v1(
  p_invitation_hash text,
  p_redeemer_id uuid
)
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_surrogate text;
begin
  if p_redeemer_id is null or p_invitation_hash is null or length(p_invitation_hash)<>64
     or p_invitation_hash !~ '^[0-9a-f]{64}
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;
  select case
    when p_redeemer_id=p.user_a then p.user_b_surrogate_for_a
    else p.user_a_surrogate_for_b
  end into v_surrogate
  from private.pairwise_contacts p
  where p.user_a=least(v_owner,p_redeemer_id)
    and p.user_b=greatest(v_owner,p_redeemer_id);
  return v_surrogate;
end;
$function$;
revoke all on function public.inspect_pairwise_invitation_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text,uuid) to service_role;
 then
    raise exception 'invalid_invitation_hash' using errcode='22023';
  end if;
  select b.owner_id into v_owner
    from private.pairwise_invitation_bindings b
    where b.token_hash=decode(p_invitation_hash,'hex');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;
  select case
    when p_redeemer_id=p.user_a then p.user_b_surrogate_for_a
    else p.user_a_surrogate_for_b
  end into v_surrogate
  from private.pairwise_contacts p
  where p.user_a=least(v_owner,p_redeemer_id)
    and p.user_b=greatest(v_owner,p_redeemer_id);
  return v_surrogate;
end;
$function$;
revoke all on function public.inspect_pairwise_invitation_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.inspect_pairwise_invitation_for_service_v1(text,uuid) to service_role;
