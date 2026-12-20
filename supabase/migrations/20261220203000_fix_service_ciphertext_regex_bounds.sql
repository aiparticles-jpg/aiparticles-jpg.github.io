-- PostgreSQL ARE repetition upper bounds are limited; use an unbounded
-- base64url suffix plus an explicit length check instead of an oversized bound.
alter table private.pairwise_inbox_messages
  drop constraint if exists pairwise_inbox_push_bootstrap_ciphertext_check;
alter table private.pairwise_inbox_messages
  add constraint pairwise_inbox_push_bootstrap_ciphertext_check
  check (push_bootstrap_ciphertext is null or
    (length(push_bootstrap_ciphertext) between 40 and 4096 and
     push_bootstrap_ciphertext ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$'));

create or replace function public.create_pairwise_invitation_with_push_v1(p_owner_id uuid,p_owner_subscription_ciphertext text default null)
returns text language plpgsql security definer set search_path=''
as $f$
declare v_id text; v_hash bytea;
begin
  if p_owner_id is null then raise exception 'owner_required' using errcode='22023'; end if;
  if p_owner_subscription_ciphertext is not null and
     (length(p_owner_subscription_ciphertext)<40 or length(p_owner_subscription_ciphertext)>4096 or
      p_owner_subscription_ciphertext !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$') then
    raise exception 'invalid_subscription_ciphertext' using errcode='22023';
  end if;
  v_id:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,owner_subscription_ciphertext)
  values(v_hash,p_owner_id,p_owner_subscription_ciphertext);
  return v_id;
end;
$f$;
revoke all on function public.create_pairwise_invitation_with_push_v1(uuid,text) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_with_push_v1(uuid,text) to service_role;

create or replace function public.submit_pairwise_message_with_push_bootstrap_v1(
  p_sender_id uuid,p_contact_surrogate text,p_conversation_context text,
  p_sender_seq bigint,p_payload jsonb,p_push_bootstrap_ciphertext text
)
returns table(message_id bigint,recipient_seq bigint,created_at timestamptz)
language plpgsql security definer set search_path=''
as $f$
declare v_pair record; v_existing record; v_recipient_seq bigint; v_created_at timestamptz; v_message_id bigint;
begin
  if p_sender_id is null or p_sender_seq is null or p_sender_seq<1 then
    raise exception 'invalid_sender_or_sequence' using errcode='22023';
  end if;
  if p_push_bootstrap_ciphertext is null or length(p_push_bootstrap_ciphertext)<40 or length(p_push_bootstrap_ciphertext)>4096 or
     p_push_bootstrap_ciphertext !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$' then
    raise exception 'invalid_push_bootstrap_ciphertext' using errcode='22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>65536 or
     p_payload ?| array['sender_id','recipient_id','from','to','user_id','peer_id','subscription_id','recipient_subscription_id'] then
    raise exception 'invalid_pairwise_envelope' using errcode='22023';
  end if;
  select * into v_pair from private.resolve_pairwise_contact_v1(p_sender_id,p_contact_surrogate);
  if p_conversation_context is null or p_conversation_context !~ '^[0-9a-f]{64}$' or
     p_conversation_context<>v_pair.conversation_context then
    raise exception 'pairwise_conversation_context_mismatch' using errcode='22023';
  end if;
  select m.message_id,m.recipient_seq,m.created_at,m.payload,m.conversation_context,m.push_bootstrap_ciphertext
    into v_existing from private.pairwise_inbox_messages m
    where m.sender_id=p_sender_id and m.recipient_id=v_pair.peer_id and m.sender_seq=p_sender_seq for update;
  if found then
    if v_existing.payload is distinct from p_payload or v_existing.conversation_context<>v_pair.conversation_context or
       (v_existing.push_bootstrap_ciphertext is not null and v_existing.push_bootstrap_ciphertext<>p_push_bootstrap_ciphertext) then
      raise exception 'pairwise_message_idempotency_conflict' using errcode='23505';
    end if;
    return query select v_existing.message_id,v_existing.recipient_seq,v_existing.created_at;
    return;
  end if;
  insert into private.pairwise_recipient_counters as counters(recipient_id,last_seq)
    values(v_pair.peer_id,1) on conflict(recipient_id) do update set last_seq=counters.last_seq+1
    returning last_seq into v_recipient_seq;
  insert into private.pairwise_inbox_messages as inbox(
    sender_id,recipient_id,sender_surrogate,conversation_context,sender_seq,recipient_seq,payload,push_bootstrap_ciphertext,created_at
  ) values(
    p_sender_id,v_pair.peer_id,v_pair.sender_surrogate,v_pair.conversation_context,p_sender_seq,v_recipient_seq,
    p_payload,p_push_bootstrap_ciphertext,clock_timestamp()
  ) returning inbox.message_id,inbox.created_at into v_message_id,v_created_at;
  return query select v_message_id,v_recipient_seq,v_created_at;
end;
$f$;
revoke all on function public.submit_pairwise_message_with_push_bootstrap_v1(uuid,text,text,bigint,jsonb,text) from public,anon,authenticated;
grant execute on function public.submit_pairwise_message_with_push_bootstrap_v1(uuid,text,text,bigint,jsonb,text) to service_role;
