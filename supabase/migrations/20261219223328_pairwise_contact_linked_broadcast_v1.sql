-- Notify the invitation owner after redemption creates the pairwise link.
-- Payload contains no Auth UUID, invitation secret, or contact surrogate.
create or replace function private.broadcast_pairwise_contact_linked_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.redeemer_id is null and new.redeemer_id is not null then
    perform realtime.send(
      jsonb_build_object('type', 'PAIRWISE_CONTACT_LINKED'),
      'PAIRWISE_CONTACT_LINKED',
      'inbox:' || new.owner_id::text,
      true
    );
  end if;
  return new;
end;
$function$;

revoke all on function private.broadcast_pairwise_contact_linked_v1() from public, anon, authenticated;

drop trigger if exists pairwise_invitation_contact_linked_broadcast
  on private.pairwise_invitation_bindings;

create trigger pairwise_invitation_contact_linked_broadcast
after update of redeemer_id on private.pairwise_invitation_bindings
for each row
when (old.redeemer_id is null and new.redeemer_id is not null)
execute function private.broadcast_pairwise_contact_linked_v1();
