create or replace function public.submit_pairwise_message_v1(
  p_contact_surrogate text,
  p_sender_seq bigint,
  p_payload jsonb
)
returns table(message_id bigint,recipient_seq bigint,created_at timestamptz)
language plpgsql
security definer
set search_path=''
as $function$
declare
  v_sender_id uuid:=auth.uid();
  v_pair record;
  v_existing record;
  v_recipient_seq bigint;
  v_created_at timestamptz;
  v_message_id bigint;
begin
  if v_sender_id is null then raise exception 'authentication_required' using errcode='28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous','false')<>'true' then
    raise exception 'anonymous_user_required' using errcode='42501';
  end if;
  if p_sender_seq is null or p_sender_seq<1 then
    raise exception 'invalid_sender_sequence' using errcode='22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>65536 or
    p_payload ?| array['sender_id','recipient_id','from','to','user_id','peer_id','subscription_id','recipient_subscription_id'] then
    raise exception 'invalid_pairwise_envelope' using errcode='22023';
  end if;
  if p_payload ? 'push_permission_ciphertext' and
    (jsonb_typeof(p_payload->'push_permission_ciphertext')<>'string' or
     length(p_payload->>'push_permission_ciphertext') not between 40 and 4096 or
     (p_payload->>'push_permission_ciphertext') !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') then
    raise exception 'invalid_pairwise_push_permission' using errcode='22023';
  end if;

  select * into v_pair from private.resolve_pairwise_contact_v1(v_sender_id,p_contact_surrogate);
  select m.message_id,m.recipient_seq,m.created_at,m.payload into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id=v_sender_id and m.recipient_id=v_pair.peer_id and m.sender_seq=p_sender_seq
  for update;

  if found then
    if (v_existing.payload - 'push_permission_ciphertext') is distinct from
       (p_payload - 'push_permission_ciphertext') then
      raise exception 'pairwise_message_idempotency_conflict' using errcode='23505';
    end if;
    if v_existing.payload ? 'push_permission_ciphertext' and p_payload ? 'push_permission_ciphertext' and
       v_existing.payload->>'push_permission_ciphertext' is distinct from p_payload->>'push_permission_ciphertext' then
      raise exception 'pairwise_message_idempotency_conflict' using errcode='23505';
    end if;
    if not (v_existing.payload ? 'push_permission_ciphertext') and p_payload ? 'push_permission_ciphertext' then
      update private.pairwise_inbox_messages m
      set payload=m.payload || jsonb_build_object('push_permission_ciphertext',p_payload->'push_permission_ciphertext')
      where m.message_id=v_existing.message_id;
    end if;
    return query select v_existing.message_id,v_existing.recipient_seq,v_existing.created_at;
    return;
  end if;

  insert into private.pairwise_recipient_counters as counters(recipient_id,last_seq)
  values(v_pair.peer_id,1)
  on conflict(recipient_id) do update set last_seq=counters.last_seq+1
  returning last_seq into v_recipient_seq;

  insert into private.pairwise_inbox_messages as inserted(sender_id,recipient_id,sender_seq,recipient_seq,payload,created_at)
  values(v_sender_id,v_pair.peer_id,p_sender_seq,v_recipient_seq,p_payload,clock_timestamp())
  returning inserted.message_id,inserted.created_at into v_message_id,v_created_at;

  return query select v_message_id,v_recipient_seq,v_created_at;
end;
$function$;