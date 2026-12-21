-- Clean cutover from test-only Inbox rows to independent transport and Inbox sequences.
-- Existing conversation history, contacts, identities, invitation data and E2EE keys are untouched.
-- All rows in pairwise_inbox_messages and their counters are disposable test transport data.
delete from private.pairwise_inbox_messages;
delete from private.pairwise_recipient_counters;

alter table private.pairwise_inbox_messages
  drop constraint if exists pairwise_inbox_sender_seq_unique;
alter table private.pairwise_inbox_messages
  drop constraint if exists pairwise_inbox_recipient_seq_unique;
drop index if exists private.pairwise_inbox_recipient_cursor_idx;
drop index if exists private.pairwise_inbox_cursor_idx;

alter table private.pairwise_inbox_messages rename column recipient_seq to inbox_seq;
alter table private.pairwise_inbox_messages
  drop constraint if exists pairwise_inbox_messages_sender_seq_check,
  drop constraint if exists pairwise_inbox_messages_recipient_seq_check,
  drop constraint if exists pairwise_inbox_messages_inbox_seq_check;
alter table private.pairwise_inbox_messages
  add constraint pairwise_inbox_sender_seq_nonnegative check (sender_seq >= 0),
  add constraint pairwise_inbox_inbox_seq_nonnegative check (inbox_seq >= 0);
alter table private.pairwise_recipient_counters rename to pairwise_inbox_counters;
alter table private.pairwise_inbox_counters rename column last_seq to last_inbox_seq;

alter table private.pairwise_inbox_messages
  add constraint pairwise_inbox_sender_seq_unique unique (sender_id, recipient_id, sender_seq);
alter table private.pairwise_inbox_messages
  add constraint pairwise_inbox_inbox_seq_unique unique (recipient_id, inbox_seq);
create index pairwise_inbox_cursor_idx
  on private.pairwise_inbox_messages(recipient_id, inbox_seq);

create table private.pairwise_sender_counters (
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  last_sender_seq bigint not null check (last_sender_seq >= 0),
  primary key (sender_id, recipient_id),
  constraint pairwise_sender_counter_distinct_users check (sender_id <> recipient_id)
);
alter table private.pairwise_sender_counters enable row level security;
revoke all on table private.pairwise_sender_counters, private.pairwise_inbox_counters from public, anon, authenticated;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger language plpgsql security definer set search_path = ''
as $function$
begin
  perform realtime.send(
    jsonb_build_object('record', jsonb_build_object(
      'message_id', new.message_id, 'inbox_seq', new.inbox_seq,
      'sender_surrogate', new.sender_surrogate, 'conversation_context', new.conversation_context,
      'sender_seq', new.sender_seq, 'payload', new.payload, 'created_at', new.created_at
    )),
    'INSERT', 'inbox:' || new.recipient_id::text, true
  );
  return new;
end;
$function$;
revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated;

drop function if exists public.submit_pairwise_message_v1(text, bigint, jsonb);
drop function if exists public.submit_pairwise_message_v1(text, text, bigint, jsonb);
drop function if exists public.fetch_pairwise_inbox_v1(bigint, integer);
drop function if exists public.get_pairwise_inbox_cursor_v1();
drop function if exists public.get_pairwise_sender_heads_v1();

create or replace function public.submit_pairwise_message_v1(
  p_contact_surrogate text, p_sender_seq bigint, p_payload jsonb
)
returns table(message_id bigint, inbox_seq bigint, created_at timestamptz)
language plpgsql security definer set search_path = ''
as $function$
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
  select * into v_pair from private.resolve_pairwise_contact_v1(v_sender_id, p_contact_surrogate);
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
    sender_id, recipient_id, sender_surrogate, conversation_context,
    sender_seq, inbox_seq, payload, created_at
  ) values(v_sender_id, v_pair.peer_id, v_pair.sender_surrogate, v_pair.conversation_context,
    p_sender_seq, v_inbox_seq, p_payload, clock_timestamp())
  returning inbox.message_id, inbox.created_at into v_message_id, v_created_at;
  return query select v_message_id, v_inbox_seq, v_created_at;
end;
$function$;

create or replace function public.fetch_pairwise_inbox_v1(
  p_after_inbox_seq bigint default -1, p_limit integer default 500
)
returns table(message_id bigint, inbox_seq bigint, sender_surrogate text, conversation_context text,
  sender_seq bigint, payload jsonb, created_at timestamptz)
language plpgsql security definer set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 500));
begin
  if v_viewer_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_after_inbox_seq is null or p_after_inbox_seq < -1 then
    raise exception 'invalid_inbox_cursor' using errcode = '22023';
  end if;
  return query select m.message_id, m.inbox_seq, m.sender_surrogate, m.conversation_context,
    m.sender_seq, m.payload, m.created_at
  from private.pairwise_inbox_messages m
  where m.recipient_id = v_viewer_id and m.inbox_seq > p_after_inbox_seq
  order by m.inbox_seq asc limit v_limit;
end;
$function$;

create or replace function public.get_pairwise_sender_heads_v1()
returns table(sender_surrogate text, last_sender_seq bigint)
language plpgsql security definer set search_path = ''
as $function$
declare v_viewer_id uuid := auth.uid();
begin
  if v_viewer_id is null then raise exception 'authentication_required' using errcode = '28000'; end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  return query
    select m.sender_surrogate, max(m.sender_seq)
    from private.pairwise_inbox_messages m
    where m.recipient_id = v_viewer_id
    group by m.sender_surrogate;
end;
$function$;

revoke all on function public.submit_pairwise_message_v1(text, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated;
revoke all on function public.get_pairwise_sender_heads_v1() from public, anon, authenticated;
grant execute on function public.submit_pairwise_message_v1(text, bigint, jsonb) to authenticated;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;
grant execute on function public.get_pairwise_sender_heads_v1() to authenticated;

comment on column private.pairwise_inbox_messages.sender_seq is
  'Per-sender-to-recipient transport sequence; random uint24 start then increments by one.';
comment on column private.pairwise_inbox_messages.inbox_seq is
  'Recipient-wide Inbox pagination sequence; server-generated random uint24 start then increments by one.';
