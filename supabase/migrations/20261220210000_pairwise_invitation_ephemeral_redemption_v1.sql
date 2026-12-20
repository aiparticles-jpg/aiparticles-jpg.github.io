-- One-time invitations are deleted atomically when redeemed.
-- Keep only the invitation-key digest on the resulting contact pair; never persist the redeemer on the invitation row.

drop trigger if exists pairwise_invitation_contact_linked_broadcast on private.pairwise_invitation_bindings;
drop function if exists private.broadcast_pairwise_contact_linked_v1();

alter table private.pairwise_contacts
  add column if not exists invitation_key_hash text;

with latest_redeemed as (
  select distinct on (least(b.owner_id,b.redeemer_id), greatest(b.owner_id,b.redeemer_id))
    least(b.owner_id,b.redeemer_id) as user_a,
    greatest(b.owner_id,b.redeemer_id) as user_b,
    encode(b.token_hash,'hex') as invitation_key_hash
  from private.pairwise_invitation_bindings b
  where b.redeemer_id is not null
  order by least(b.owner_id,b.redeemer_id),greatest(b.owner_id,b.redeemer_id),
    b.redeemed_at desc nulls last,b.created_at desc
)
update private.pairwise_contacts c
set invitation_key_hash=r.invitation_key_hash
from latest_redeemed r
where c.user_a=r.user_a and c.user_b=r.user_b and c.invitation_key_hash is null;

delete from private.pairwise_invitation_bindings where redeemer_id is not null;

drop function if exists public.redeem_pairwise_invitation_for_service_v1(text,uuid);

create function public.redeem_pairwise_invitation_for_service_v1(p_invitation_id text,p_redeemer_id uuid)
returns table(owner_id uuid,contact_surrogate text,redeemer_surrogate_for_owner text,conversation_context text,invitation_key_hash text,owner_subscription_ciphertext text)
language plpgsql security definer set search_path=''
as $function$
declare v_owner uuid; v_hash bytea; v_cipher text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  select b.owner_id,b.owner_subscription_ciphertext into v_owner,v_cipher
    from private.pairwise_invitation_bindings b where b.token_hash=v_hash for update;
  if v_owner is null then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
  if v_owner=p_redeemer_id then raise exception 'cannot_redeem_own_invitation' using errcode='22023'; end if;

  -- Delete the invitation in the same transaction that creates the contact.
  delete from private.pairwise_invitation_bindings b where b.token_hash=v_hash;
  if not found then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;

  insert into private.pairwise_contacts(user_a,user_b,invitation_key_hash)
  values(least(v_owner,p_redeemer_id),greatest(v_owner,p_redeemer_id),encode(v_hash,'hex'))
  on conflict(user_a,user_b) do update set invitation_key_hash=excluded.invitation_key_hash;

  return query select v_owner,
    private.derive_pairwise_surrogate_v1(p_redeemer_id,v_owner),
    private.derive_pairwise_surrogate_v1(v_owner,p_redeemer_id),
    private.derive_conversation_context_v1(v_owner,p_redeemer_id),
    encode(v_hash,'hex'),v_cipher;
end;
$function$;
revoke all on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) to service_role;

create or replace function public.get_pairwise_contacts_v2()
returns table(contact_surrogate text,conversation_context text,local_is_canonical_a boolean,invitation_key_hash text)
language plpgsql security definer set search_path=''
as $function$
declare v_viewer_id uuid:=auth.uid();
begin
  if v_viewer_id is null then raise exception 'authentication_required' using errcode='28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous','false')<>'true' then
    raise exception 'anonymous_user_required' using errcode='42501';
  end if;
  return query
  select
    private.derive_pairwise_surrogate_v1(v_viewer_id,case when l.user_a=v_viewer_id then l.user_b else l.user_a end),
    private.derive_conversation_context_v1(l.user_a,l.user_b),
    (l.user_a=v_viewer_id),
    l.invitation_key_hash
  from private.pairwise_contacts l
  where l.user_a=v_viewer_id or l.user_b=v_viewer_id
  order by 1;
end;
$function$;
revoke all on function public.get_pairwise_contacts_v2() from public,anon,authenticated;
grant execute on function public.get_pairwise_contacts_v2() to authenticated;

create or replace function private.broadcast_pairwise_contact_linked_v1()
returns trigger language plpgsql security definer set search_path=''
as $function$
begin
  perform realtime.send(jsonb_build_object('type','PAIRWISE_CONTACT_LINKED'),'PAIRWISE_CONTACT_LINKED','inbox:'||new.user_a::text,true);
  perform realtime.send(jsonb_build_object('type','PAIRWISE_CONTACT_LINKED'),'PAIRWISE_CONTACT_LINKED','inbox:'||new.user_b::text,true);
  return new;
end;
$function$;

create trigger pairwise_contact_linked_broadcast
after insert on private.pairwise_contacts
for each row execute function private.broadcast_pairwise_contact_linked_v1();

alter table private.pairwise_invitation_bindings
  drop column redeemer_id,
  drop column redeemed_at;
