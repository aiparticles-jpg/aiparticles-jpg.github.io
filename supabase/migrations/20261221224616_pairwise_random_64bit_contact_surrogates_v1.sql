begin;
delete from private.pairwise_contacts;
alter table private.pairwise_contacts drop column if exists created_at;
alter table private.pairwise_contacts add column invitation_key_hash text not null;
alter table private.pairwise_contacts drop constraint if exists pairwise_contacts_surrogate_a_for_b_format;
alter table private.pairwise_contacts drop constraint if exists pairwise_contacts_surrogate_b_for_a_format;
alter table private.pairwise_contacts add constraint pairwise_contacts_surrogate_a_for_b_format check(user_a_surrogate_for_b ~ '^[0-9a-f]{16}$');
alter table private.pairwise_contacts add constraint pairwise_contacts_surrogate_b_for_a_format check(user_b_surrogate_for_a ~ '^[0-9a-f]{16}$');
alter table private.pairwise_contacts add constraint pairwise_contacts_invitation_key_hash_format check(invitation_key_hash ~ '^[0-9a-f]{64}$');

drop function if exists public.get_pairwise_contacts_v2();
create function public.get_pairwise_contacts_v2()
returns table(contact_surrogate text,local_is_canonical_a boolean,invitation_key_hash text)
language plpgsql security definer set search_path to ''
as $function$
declare v_viewer_id uuid:=auth.uid();
begin
 if v_viewer_id is null then raise exception 'authentication_required' using errcode='28000'; end if;
 if coalesce(auth.jwt()->>'is_anonymous','false')<>'true' then raise exception 'anonymous_user_required' using errcode='42501'; end if;
 return query select case when l.user_a=v_viewer_id then l.user_b_surrogate_for_a else l.user_a_surrogate_for_b end,
 (l.user_a=v_viewer_id),l.invitation_key_hash from private.pairwise_contacts l
 where l.user_a=v_viewer_id or l.user_b=v_viewer_id order by 1;
end;
$function$;
revoke all on function public.get_pairwise_contacts_v2() from public,anon;
grant execute on function public.get_pairwise_contacts_v2() to authenticated;

drop function if exists public.get_pairwise_invitation_payload_for_service_v1(text,uuid);
create function public.get_pairwise_invitation_payload_for_service_v1(p_invitation_id text,p_redeemer_id uuid)
returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_owner uuid; v_payload jsonb;
begin
 if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
 or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'invalid_invitation' using errcode='22023'; end if;
 select b.owner_id,b.invitation_payload into v_owner,v_payload from private.pairwise_invitation_bindings b
 where b.token_hash=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
 if v_owner is null then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
 if v_owner=p_redeemer_id then raise exception 'cannot_redeem_own_invitation' using errcode='22023'; end if;
 return jsonb_build_object('invitation_payload',v_payload);
end;
$function$;
revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) to service_role;

drop function if exists public.redeem_pairwise_invitation_for_service_v2(text,uuid,text);
create function public.redeem_pairwise_invitation_for_service_v2(p_invitation_id text,p_redeemer_id uuid)
returns table(owner_id uuid,contact_surrogate text,redeemer_surrogate_for_owner text,invitation_payload jsonb)
language plpgsql security definer set search_path to ''
as $function$
declare v_owner uuid; v_hash bytea; v_payload jsonb; v_pair private.pairwise_contacts%rowtype;
 v_surrogate_a text; v_surrogate_b text; v_actual_redeemer_surrogate text;
begin
 if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
 or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then raise exception 'invalid_invitation' using errcode='22023'; end if;
 v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
 select b.owner_id,b.invitation_payload into v_owner,v_payload from private.pairwise_invitation_bindings b
 where b.token_hash=v_hash for update;
 if v_owner is null then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
 if v_owner=p_redeemer_id then raise exception 'cannot_redeem_own_invitation' using errcode='22023'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(least(v_owner,p_redeemer_id)::text||':'||greatest(v_owner,p_redeemer_id)::text,0));
 select * into v_pair from private.pairwise_contacts p
 where p.user_a=least(v_owner,p_redeemer_id) and p.user_b=greatest(v_owner,p_redeemer_id) for update;
 if not found then
  v_surrogate_a:=encode(extensions.gen_random_bytes(8),'hex');
  v_surrogate_b:=encode(extensions.gen_random_bytes(8),'hex');
  insert into private.pairwise_contacts(user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a,invitation_key_hash)
  values(least(v_owner,p_redeemer_id),greatest(v_owner,p_redeemer_id),v_surrogate_a,v_surrogate_b,encode(v_hash,'hex'))
  returning * into v_pair;
 end if;
 v_actual_redeemer_surrogate:=case when v_owner=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end;
 delete from private.pairwise_invitation_bindings b where b.token_hash=v_hash;
 if not found then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
 perform realtime.send(jsonb_build_object('type','PAIRWISE_CONTACT_LINKED'),'PAIRWISE_CONTACT_LINKED','inbox:'||v_owner::text,true);
 return query select v_owner,
 case when p_redeemer_id=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end,
 v_actual_redeemer_surrogate,v_payload;
end;
$function$;
revoke all on function public.redeem_pairwise_invitation_for_service_v2(text,uuid) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text,uuid) to service_role;

CREATE OR REPLACE FUNCTION private.resolve_pairwise_contact_v1(p_viewer_id uuid, p_contact_surrogate text)
 RETURNS TABLE(peer_id uuid, sender_surrogate text, local_is_canonical_a boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user_a uuid; v_user_b uuid; v_peer_id uuid; v_sender_surrogate text;
begin
 if p_viewer_id is null or p_contact_surrogate is null or p_contact_surrogate !~ '^[0-9a-f]{16}$' then
  raise exception 'invalid_pairwise_contact' using errcode='22023';
 end if;
 select l.user_a,l.user_b,
  case when l.user_a=p_viewer_id then l.user_a_surrogate_for_b else l.user_b_surrogate_for_a end
 into v_user_a,v_user_b,v_sender_surrogate
 from private.pairwise_contacts l
 where (l.user_a=p_viewer_id and l.user_b_surrogate_for_a=p_contact_surrogate)
    or (l.user_b=p_viewer_id and l.user_a_surrogate_for_b=p_contact_surrogate)
 for update;
 if not found then raise exception 'pairwise_contact_not_found' using errcode='P0002'; end if;
 v_peer_id:=case when v_user_a=p_viewer_id then v_user_b else v_user_a end;
 return query select v_peer_id,v_sender_surrogate,(p_viewer_id=v_user_a);
end;
$function$
;
CREATE OR REPLACE FUNCTION public.submit_pairwise_message_v1(p_contact_surrogate text, p_sender_seq bigint, p_payload jsonb)
 RETURNS TABLE(message_id bigint, inbox_seq bigint, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_sender_id uuid := auth.uid();
  v_pair record;
  v_existing record;
  v_inbox_seq bigint;
  v_created_at timestamptz;
  v_message_id bigint;
  v_counter bigint;
  v_random bytea;
  v_initial_inbox_seq bigint;
begin
  if v_sender_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_sender_seq is null or p_sender_seq < 0 or p_sender_seq > 9223372036854775807 then
    raise exception 'invalid_sender_sequence' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 65536
     or p_payload ?| array['sender_id','recipient_id','from','to','user_id','peer_id','subscription_id','recipient_subscription_id'] then
    raise exception 'invalid_pairwise_envelope' using errcode = '22023';
  end if;
  if p_payload ? 'push_permission_ciphertext' and
    (jsonb_typeof(p_payload->'push_permission_ciphertext') <> 'string'
     or length(p_payload->>'push_permission_ciphertext') not between 40 and 4096
     or (p_payload->>'push_permission_ciphertext') !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') then
    raise exception 'invalid_pairwise_push_permission' using errcode = '22023';
  end if;

  select
    case when p.user_a = v_sender_id then p.user_b else p.user_a end as peer_id,
    case when p.user_a = v_sender_id then p.user_a_surrogate_for_b else p.user_b_surrogate_for_a end as sender_surrogate
  into v_pair
  from private.pairwise_contacts p
  where (p.user_a = v_sender_id and p.user_b_surrogate_for_a = p_contact_surrogate)
     or (p.user_b = v_sender_id and p.user_a_surrogate_for_b = p_contact_surrogate)
  for update;

  if not found then raise exception 'pairwise_contact_not_found' using errcode = 'P0002'; end if;
  if v_pair.sender_surrogate is null or v_pair.sender_surrogate !~ '^[0-9a-f]{16}$' then
    raise exception 'invalid_pairwise_sender_surrogate' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_sender_id::text || '|' || v_pair.peer_id::text, 0));

  select m.message_id, m.inbox_seq, m.created_at, m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq for update;
  if found then
    if (v_existing.payload - 'push_permission_ciphertext') is distinct from (p_payload - 'push_permission_ciphertext') then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
    end if;
    if v_existing.payload ? 'push_permission_ciphertext' and p_payload ? 'push_permission_ciphertext'
       and v_existing.payload->>'push_permission_ciphertext' is distinct from p_payload->>'push_permission_ciphertext' then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
    end if;
    if not (v_existing.payload ? 'push_permission_ciphertext') and p_payload ? 'push_permission_ciphertext' then
      update private.pairwise_inbox_messages m
      set payload = m.payload || jsonb_build_object('push_permission_ciphertext', p_payload->'push_permission_ciphertext')
      where m.message_id = v_existing.message_id;
    end if;
    return query select v_existing.message_id, v_existing.inbox_seq, v_existing.created_at;
    return;
  end if;

  if not exists (
    select 1 from private.pairwise_sender_counters c
    where c.sender_id = v_sender_id and c.recipient_id = v_pair.peer_id
  ) and p_sender_seq > 16777215 then
    raise exception 'invalid_initial_sender_sequence' using errcode = '22023';
  end if;

  insert into private.pairwise_sender_counters as counters(sender_id, recipient_id, last_sender_seq)
  values(v_sender_id, v_pair.peer_id, p_sender_seq)
  on conflict(sender_id, recipient_id) do update
    set last_sender_seq = excluded.last_sender_seq
    where counters.last_sender_seq < 9223372036854775807
      and excluded.last_sender_seq = counters.last_sender_seq + 1
  returning last_sender_seq into v_counter;
  if v_counter is null then raise exception 'pairwise_sender_sequence_gap' using errcode = '22023'; end if;

  v_random := extensions.gen_random_bytes(3);
  v_initial_inbox_seq := get_byte(v_random, 0)::bigint * 65536
    + get_byte(v_random, 1)::bigint * 256
    + get_byte(v_random, 2)::bigint;
  insert into private.pairwise_inbox_counters as counters(recipient_id, last_inbox_seq)
  values(v_pair.peer_id, v_initial_inbox_seq)
  on conflict(recipient_id) do update set last_inbox_seq = counters.last_inbox_seq + 1
  returning last_inbox_seq into v_inbox_seq;

  insert into private.pairwise_inbox_messages as inbox(
    sender_id, recipient_id, sender_seq, inbox_seq, payload, created_at
  ) values(v_sender_id, v_pair.peer_id, p_sender_seq, v_inbox_seq, p_payload, clock_timestamp())
  returning inbox.message_id, inbox.created_at into v_message_id, v_created_at;
  return query select v_message_id, v_inbox_seq, v_created_at;
end;
$function$
;
commit;
