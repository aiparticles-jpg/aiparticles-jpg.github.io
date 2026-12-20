create or replace function public.resolve_pairwise_push_permission_target_v1(
  p_sender_id uuid,
  p_contact_surrogate text
)
returns table(recipient_id uuid,sender_surrogate_for_recipient text)
language plpgsql
security definer
set search_path=''
as $function$
begin
  if p_sender_id is null then
    raise exception 'authentication_required' using errcode='28000';
  end if;
  return query
  select r.peer_id,r.sender_surrogate
  from private.resolve_pairwise_contact_v1(p_sender_id,p_contact_surrogate) r;
end;
$function$;
revoke all on function public.resolve_pairwise_push_permission_target_v1(uuid,text) from public,anon,authenticated;
grant execute on function public.resolve_pairwise_push_permission_target_v1(uuid,text) to service_role;