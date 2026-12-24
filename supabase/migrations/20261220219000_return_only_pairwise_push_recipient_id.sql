drop function if exists public.resolve_pairwise_push_permission_target_v1(uuid,text);
create function public.resolve_pairwise_push_permission_target_v1(
  p_sender_id uuid,
  p_contact_surrogate text
)
returns table(recipient_id uuid)
language plpgsql
security definer
set search_path=''
as $function$
begin
  if p_sender_id is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  return query
  select r.peer_id
  from private.resolve_pairwise_contact_v1(p_sender_id,p_contact_surrogate) r;
end;
$function$;
revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid,text) from public,anon,authenticated;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid,text) to service_role;

-- sender_id is the allowed push sender; recipient_id owns the encrypted push target.
create function public.resolve_pairwise_push_sender_surrogate_v1(
  p_sender_id uuid,
  p_recipient_id uuid
)
returns table(sender_surrogate_for_recipient text)
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_surrogate text;
begin
  if p_sender_id is null or p_recipient_id is null or p_sender_id = p_recipient_id then
    raise exception 'invalid_pairwise_push_direction' using errcode='22023';
  end if;

  select case
    when p_sender_id = p.user_a then p.user_a_surrogate_for_b
    else p.user_b_surrogate_for_a
  end
  into v_surrogate
  from private.pairwise_contacts p
  where p.user_a = least(p_sender_id, p_recipient_id)
    and p.user_b = greatest(p_sender_id, p_recipient_id);

  if v_surrogate is null then
    raise exception 'pairwise_contact_not_found' using errcode='P0002';
  end if;

  return query select v_surrogate;
end;
$function$;
revoke all on function public.resolve_pairwise_push_sender_surrogate_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.resolve_pairwise_push_sender_surrogate_v1(uuid,uuid) to service_role;