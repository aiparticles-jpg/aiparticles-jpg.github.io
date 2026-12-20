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