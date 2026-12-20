-- Reverse one-time pairwise push bootstrap: the first outbound message carries
-- a service-encrypted Subscription ID alongside its normal E2EE envelope.
alter table private.pairwise_inbox_messages
  add column if not exists push_bootstrap_ciphertext text;
alter table private.pairwise_inbox_messages
  drop constraint if exists pairwise_inbox_push_bootstrap_ciphertext_check;
alter table private.pairwise_inbox_messages
  add constraint pairwise_inbox_push_bootstrap_ciphertext_check
  check (push_bootstrap_ciphertext is null or
    (length(push_bootstrap_ciphertext)<=4096 and
     push_bootstrap_ciphertext ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$'));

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
  if p_push_bootstrap_ciphertext is null or length(p_push_bootstrap_ciphertext)>4096 or
     p_push_bootstrap_ciphertext !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$' then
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

create or replace function public.consume_pairwise_push_bootstrap_v1(p_recipient_id uuid,p_message_id bigint)
returns table(sender_id uuid,sender_surrogate text,push_bootstrap_ciphertext text)
language plpgsql security definer set search_path=''
as $f$
declare v_sender uuid; v_surrogate text; v_cipher text;
begin
  if p_recipient_id is null or p_message_id is null then
    raise exception 'invalid_push_bootstrap_claim' using errcode='22023';
  end if;
  select m.sender_id,m.sender_surrogate,m.push_bootstrap_ciphertext
    into v_sender,v_surrogate,v_cipher
    from private.pairwise_inbox_messages m
    where m.message_id=p_message_id and m.recipient_id=p_recipient_id
    for update;
  if not found or v_cipher is null then return; end if;
  update private.pairwise_inbox_messages set push_bootstrap_ciphertext=null
    where message_id=p_message_id and recipient_id=p_recipient_id and push_bootstrap_ciphertext is not null;
  if not found then return; end if;
  return query select v_sender,v_surrogate,v_cipher;
end;
$f$;
revoke all on function public.consume_pairwise_push_bootstrap_v1(uuid,bigint) from public,anon,authenticated;
grant execute on function public.consume_pairwise_push_bootstrap_v1(uuid,bigint) to service_role;

drop function if exists public.fetch_pairwise_inbox_v1(bigint,integer);
create function public.fetch_pairwise_inbox_v1(p_after_recipient_seq bigint default 0,p_limit integer default 500)
returns table(message_id bigint,recipient_seq bigint,sender_surrogate text,conversation_context text,sender_seq bigint,payload jsonb,created_at timestamptz,has_push_bootstrap boolean)
language plpgsql security definer set search_path=''
as $f$
declare v_viewer_id uuid:=auth.uid(); v_limit integer:=greatest(1,least(coalesce(p_limit,500),500));
begin
 if v_viewer_id is null then raise exception 'authentication_required' using errcode='28000'; end if;
 if coalesce(auth.jwt()->>'is_anonymous','false')<>'true' then raise exception 'anonymous_user_required' using errcode='42501'; end if;
 if p_after_recipient_seq is null or p_after_recipient_seq<0 then raise exception 'invalid_recipient_cursor' using errcode='22023'; end if;
 return query select m.message_id,m.recipient_seq,m.sender_surrogate,m.conversation_context,m.sender_seq,m.payload,m.created_at,
   (m.push_bootstrap_ciphertext is not null)
 from private.pairwise_inbox_messages m where m.recipient_id=v_viewer_id and m.recipient_seq>p_after_recipient_seq
 order by m.recipient_seq asc limit v_limit;
end;
$f$;
revoke all on function public.fetch_pairwise_inbox_v1(bigint,integer) from public,anon,authenticated;
grant execute on function public.fetch_pairwise_inbox_v1(bigint,integer) to authenticated;
