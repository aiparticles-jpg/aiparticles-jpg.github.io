-- Pairwise Inbox v2. Additive only: the active UUID inbox remains unchanged.
-- This migration is being developed on pairwise-active-protocol-v1 and is not applied to production.

create table private.pairwise_recipient_counters (
  recipient_id uuid primary key references auth.users(id) on delete cascade,
  last_seq bigint not null default 0 check (last_seq >= 0)
);

create table private.pairwise_inbox_messages (
  message_id bigint generated always as identity primary key,
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  sender_surrogate text not null check (sender_surrogate ~ '^[0-9a-f]{64}$'),
  conversation_context text not null check (conversation_context ~ '^[0-9a-f]{64}$'),
  sender_seq bigint not null check (sender_seq > 0),
  recipient_seq bigint not null check (recipient_seq > 0),
  payload jsonb not null
    check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 65536),
  created_at timestamptz not null default clock_timestamp(),
  constraint pairwise_inbox_distinct_users check (sender_id <> recipient_id),
  constraint pairwise_inbox_sender_seq_unique unique (sender_id, recipient_id, sender_seq),
  constraint pairwise_inbox_recipient_seq_unique unique (recipient_id, recipient_seq)
);

create index pairwise_inbox_recipient_cursor_idx
  on private.pairwise_inbox_messages (recipient_id, recipient_seq);

create table private.pairwise_invitation_bindings (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  owner_id uuid not null references auth.users(id) on delete cascade,
  redeemer_id uuid references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  redeemed_at timestamptz,
  constraint pairwise_invitation_distinct_users check (redeemer_id is null or owner_id <> redeemer_id)
);

alter table private.pairwise_invitation_bindings enable row level security;
revoke all on table private.pairwise_invitation_bindings from public, anon, authenticated;

alter table private.pairwise_recipient_counters enable row level security;
alter table private.pairwise_inbox_messages enable row level security;
revoke all on table private.pairwise_recipient_counters from public, anon, authenticated;
revoke all on table private.pairwise_inbox_messages from public, anon, authenticated;

create or replace function private.resolve_pairwise_contact_v1(
  p_viewer_id uuid,
  p_contact_surrogate text
)
returns table (
  peer_id uuid,
  conversation_context text,
  sender_surrogate text,
  local_is_canonical_a boolean
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_a uuid;
  v_user_b uuid;
  v_peer_id uuid;
begin
  if p_viewer_id is null
     or p_contact_surrogate is null
     or p_contact_surrogate !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_pairwise_contact' using errcode = '22023';
  end if;

  -- Lock the canonical pair row. This serializes both directions and duplicate
  -- retries for this pair before allocating recipient_seq.
  select l.user_a, l.user_b
    into v_user_a, v_user_b
  from public.links l
  where (l.user_a = p_viewer_id or l.user_b = p_viewer_id)
    and private.derive_pairwise_surrogate_v1(
      p_viewer_id,
      case when l.user_a = p_viewer_id then l.user_b else l.user_a end
    ) = p_contact_surrogate
  for update;

  if not found then
    raise exception 'pairwise_contact_not_found' using errcode = 'P0002';
  end if;

  v_peer_id := case when v_user_a = p_viewer_id then v_user_b else v_user_a end;

  return query
  select
    v_peer_id,
    private.derive_conversation_context_v1(v_user_a, v_user_b),
    private.derive_pairwise_surrogate_v1(v_peer_id, p_viewer_id),
    (p_viewer_id = v_user_a);
end;
$function$;

revoke all on function private.resolve_pairwise_contact_v1(uuid, text) from public, anon, authenticated;

create or replace function private.broadcast_pairwise_inbox_message_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- Never broadcast NEW: it contains the private sender_id and recipient_id.
  perform realtime.send(
    jsonb_build_object(
      'record', jsonb_build_object(
        'message_id', new.message_id,
        'recipient_seq', new.recipient_seq,
        'sender_surrogate', new.sender_surrogate,
        'conversation_context', new.conversation_context,
        'sender_seq', new.sender_seq,
        'payload', new.payload,
        'created_at', new.created_at
      )
    ),
    'INSERT',
    'inbox:' || new.recipient_id::text,
    true
  );
  return new;
end;
$function$;

revoke all on function private.broadcast_pairwise_inbox_message_v1() from public, anon, authenticated;

create trigger pairwise_inbox_messages_broadcast_insert
after insert on private.pairwise_inbox_messages
for each row
execute function private.broadcast_pairwise_inbox_message_v1();

create or replace function public.get_pairwise_contacts_v2()
returns table (
  contact_surrogate text,
  conversation_context text,
  local_is_canonical_a boolean,
  invitation_key_hash text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  return query
  select
    private.derive_pairwise_surrogate_v1(
      v_viewer_id,
      case when l.user_a = v_viewer_id then l.user_b else l.user_a end
    ),
    private.derive_conversation_context_v1(l.user_a, l.user_b),
    (l.user_a = v_viewer_id),
    binding.invitation_key_hash
  from public.links l
  left join lateral (
    select encode(b.token_hash, 'hex') as invitation_key_hash
    from private.pairwise_invitation_bindings b
    where b.redeemer_id is not null
      and ((b.owner_id = l.user_a and b.redeemer_id = l.user_b)
        or (b.owner_id = l.user_b and b.redeemer_id = l.user_a))
    order by b.redeemed_at desc nulls last, b.created_at desc
    limit 1
  ) binding on true
  where l.user_a = v_viewer_id or l.user_b = v_viewer_id
  order by 1;
end;
$function$;

create or replace function public.create_pairwise_invitation_v2()
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_invitation_id text;
  v_token_hash bytea;
begin
  if v_owner_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.device_registrations d where d.user_id = v_owner_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;

  v_invitation_id := translate(
    rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='),
    '+/', '-_'
  );
  v_token_hash := extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256');

  insert into public.invitations (token_hash, owner_id)
  values (v_token_hash, v_owner_id);
  insert into private.pairwise_invitation_bindings (token_hash, owner_id)
  values (v_token_hash, v_owner_id);

  return v_invitation_id;
end;
$function$;

create or replace function public.redeem_pairwise_invitation_v2(p_invitation_id text)
returns table (
  contact_surrogate text,
  conversation_context text,
  invitation_key_hash text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_redeemer_id uuid := auth.uid();
  v_owner_id uuid;
  v_token_hash bytea;
begin
  if v_redeemer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.device_registrations d where d.user_id = v_redeemer_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;
  if p_invitation_id is null
     or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}
returns table (
  input_index integer,
  is_linked boolean,
  contact_surrogate text,
  conversation_context text,
  local_is_canonical_a boolean
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_requested integer;
  v_returned integer;
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_peer_ids is null or cardinality(p_peer_ids) < 1 or cardinality(p_peer_ids) > 200 then
    raise exception 'invalid_legacy_contact_batch' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_peer_ids) as peers(peer_id)
    where peer_id is null or peer_id = v_viewer_id
  ) then
    raise exception 'invalid_legacy_contact_batch' using errcode = '22023';
  end if;
  select count(*) into v_requested
  from unnest(p_peer_ids) as peers(peer_id);
  select count(distinct peer_id) into v_returned
  from unnest(p_peer_ids) as peers(peer_id);
  if v_requested <> v_returned then
    raise exception 'duplicate_legacy_contact_in_batch' using errcode = '22023';
  end if;

  return query
  select
    peers.input_index::integer,
    (l.user_a is not null),
    case when l.user_a is not null
      then private.derive_pairwise_surrogate_v1(v_viewer_id, peers.peer_id)
      else null
    end,
    case when l.user_a is not null
      then private.derive_conversation_context_v1(l.user_a, l.user_b)
      else null
    end,
    case when l.user_a is not null then (l.user_a = v_viewer_id) else null end
  from unnest(p_peer_ids) with ordinality as peers(peer_id, input_index)
  left join public.links l
    on l.user_a = least(v_viewer_id, peers.peer_id)
   and l.user_b = greatest(v_viewer_id, peers.peer_id)
  order by peers.input_index;
end;
$function$;

create or replace function public.submit_pairwise_message_v1(
  p_contact_surrogate text,
  p_conversation_context text,
  p_sender_seq bigint,
  p_payload jsonb
)
returns table (
  message_id bigint,
  recipient_seq bigint,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_sender_id uuid := auth.uid();
  v_pair record;
  v_existing record;
  v_recipient_seq bigint;
  v_created_at timestamptz;
  v_message_id bigint;
begin
  if v_sender_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_sender_seq is null or p_sender_seq < 1 then
    raise exception 'invalid_sender_sequence' using errcode = '22023';
  end if;
  if p_payload is null
     or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 65536
     or p_payload ?| array[
       'sender_id', 'recipient_id', 'from', 'to', 'user_id',
       'peer_id', 'subscription_id', 'recipient_subscription_id'
     ] then
    raise exception 'invalid_pairwise_envelope' using errcode = '22023';
  end if;

  select * into v_pair
  from private.resolve_pairwise_contact_v1(v_sender_id, p_contact_surrogate);

  if p_conversation_context is null
     or p_conversation_context !~ '^[0-9a-f]{64}$'
     or p_conversation_context <> v_pair.conversation_context then
    raise exception 'pairwise_conversation_context_mismatch' using errcode = '22023';
  end if;

  -- The pair row is locked by resolve_pairwise_contact_v1. An exact retry
  -- returns the original row and does not consume another recipient_seq.
  select m.message_id, m.recipient_seq, m.created_at, m.payload, m.conversation_context
    into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id
    and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq;

  if found then
    if v_existing.payload is distinct from p_payload
       or v_existing.conversation_context <> v_pair.conversation_context then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
    end if;
    return query select v_existing.message_id, v_existing.recipient_seq, v_existing.created_at;
    return;
  end if;

  insert into private.pairwise_recipient_counters as counters (recipient_id, last_seq)
  values (v_pair.peer_id, 1)
  on conflict (recipient_id) do update
    set last_seq = counters.last_seq + 1
  returning last_seq into v_recipient_seq;

  insert into private.pairwise_inbox_messages as inbox (
    sender_id, recipient_id, sender_surrogate, conversation_context,
    sender_seq, recipient_seq, payload, created_at
  )
  values (
    v_sender_id, v_pair.peer_id, v_pair.sender_surrogate, v_pair.conversation_context,
    p_sender_seq, v_recipient_seq, p_payload, clock_timestamp()
  )
  returning inbox.message_id, inbox.created_at
    into v_message_id, v_created_at;

  return query select v_message_id, v_recipient_seq, v_created_at;
end;
$function$;

create or replace function public.fetch_pairwise_inbox_v1(
  p_after_recipient_seq bigint default 0,
  p_limit integer default 500
)
returns table (
  message_id bigint,
  recipient_seq bigint,
  sender_surrogate text,
  conversation_context text,
  sender_seq bigint,
  payload jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 500));
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_after_recipient_seq is null or p_after_recipient_seq < 0 then
    raise exception 'invalid_recipient_cursor' using errcode = '22023';
  end if;

  return query
  select
    m.message_id, m.recipient_seq, m.sender_surrogate, m.conversation_context,
    m.sender_seq, m.payload, m.created_at
  from private.pairwise_inbox_messages m
  where m.recipient_id = v_viewer_id
    and m.recipient_seq > p_after_recipient_seq
  order by m.recipient_seq asc
  limit v_limit;
end;
$function$;

create or replace function public.get_pairwise_inbox_cursor_v1()
returns bigint
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_last_seq bigint;
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  select c.last_seq into v_last_seq
  from private.pairwise_recipient_counters c
  where c.recipient_id = v_viewer_id;

  return coalesce(v_last_seq, 0);
end;
$function$;

revoke all on function public.get_pairwise_contacts_v2() from public, anon, authenticated;
revoke all on function public.create_pairwise_invitation_v2() from public, anon, authenticated;
revoke all on function public.redeem_pairwise_invitation_v2(text) from public, anon, authenticated;
revoke all on function public.map_legacy_pairwise_contacts_v1(uuid[]) from public, anon, authenticated;
revoke all on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated;
revoke all on function public.get_pairwise_inbox_cursor_v1() from public, anon, authenticated;

grant execute on function public.get_pairwise_contacts_v2() to authenticated;
grant execute on function public.create_pairwise_invitation_v2() to authenticated;
grant execute on function public.redeem_pairwise_invitation_v2(text) to authenticated;
grant execute on function public.map_legacy_pairwise_contacts_v1(uuid[]) to authenticated;
grant execute on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) to authenticated;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;
grant execute on function public.get_pairwise_inbox_cursor_v1() to authenticated;

comment on table private.pairwise_inbox_messages is
  'Durable pairwise inbox v2. Peer UUIDs are server-only; client-facing RPCs and Broadcast payloads expose only recipient-view surrogates.';
comment on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) is
  'Routes by viewer-specific contact surrogate, validates shared conversation context, stores an idempotent encrypted envelope, and returns no peer UUID.';
comment on function public.fetch_pairwise_inbox_v1(bigint, integer) is
  'Returns durable inbox rows sanitized for the authenticated recipient; no sender_id or recipient_id is returned.';
comment on function public.get_pairwise_contacts_v2() is
  'Returns viewer-specific contact surrogates, shared conversation contexts, and complementary deterministic call-role bits; never returns peer Auth UUIDs.';
comment on function public.map_legacy_pairwise_contacts_v1(uuid[]) is
  'Maps a caller-supplied ordered list of legacy peer UUIDs to per-index linked/unlinked status and surrogate/context/role metadata, returning no peer UUIDs.';
 then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  v_token_hash := extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');
  delete from public.invitations
  where token_hash = v_token_hash
  returning owner_id into v_owner_id;
  if v_owner_id is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner_id = v_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;

  update private.pairwise_invitation_bindings
  set redeemer_id = v_redeemer_id, redeemed_at = clock_timestamp()
  where token_hash = v_token_hash
    and owner_id = v_owner_id
    and redeemer_id is null;
  if not found then
    raise exception 'pairwise_invitation_binding_missing_or_used' using errcode = 'P0001';
  end if;

  insert into public.links (user_a, user_b)
  values (least(v_owner_id, v_redeemer_id), greatest(v_owner_id, v_redeemer_id))
  on conflict (user_a, user_b) do nothing;

  return query
  select
    private.derive_pairwise_surrogate_v1(v_redeemer_id, v_owner_id),
    private.derive_conversation_context_v1(v_owner_id, v_redeemer_id),
    encode(v_token_hash, 'hex');
end;
$function$;

create or replace function public.map_legacy_pairwise_contacts_v1(p_peer_ids uuid[])
returns table (
  input_index integer,
  is_linked boolean,
  contact_surrogate text,
  conversation_context text,
  local_is_canonical_a boolean
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_requested integer;
  v_returned integer;
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_peer_ids is null or cardinality(p_peer_ids) < 1 or cardinality(p_peer_ids) > 200 then
    raise exception 'invalid_legacy_contact_batch' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_peer_ids) as peers(peer_id)
    where peer_id is null or peer_id = v_viewer_id
  ) then
    raise exception 'invalid_legacy_contact_batch' using errcode = '22023';
  end if;
  select count(*) into v_requested
  from unnest(p_peer_ids) as peers(peer_id);
  select count(distinct peer_id) into v_returned
  from unnest(p_peer_ids) as peers(peer_id);
  if v_requested <> v_returned then
    raise exception 'duplicate_legacy_contact_in_batch' using errcode = '22023';
  end if;

  return query
  select
    peers.input_index::integer,
    (l.user_a is not null),
    case when l.user_a is not null
      then private.derive_pairwise_surrogate_v1(v_viewer_id, peers.peer_id)
      else null
    end,
    case when l.user_a is not null
      then private.derive_conversation_context_v1(l.user_a, l.user_b)
      else null
    end,
    case when l.user_a is not null then (l.user_a = v_viewer_id) else null end
  from unnest(p_peer_ids) with ordinality as peers(peer_id, input_index)
  left join public.links l
    on l.user_a = least(v_viewer_id, peers.peer_id)
   and l.user_b = greatest(v_viewer_id, peers.peer_id)
  order by peers.input_index;
end;
$function$;

create or replace function public.submit_pairwise_message_v1(
  p_contact_surrogate text,
  p_conversation_context text,
  p_sender_seq bigint,
  p_payload jsonb
)
returns table (
  message_id bigint,
  recipient_seq bigint,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_sender_id uuid := auth.uid();
  v_pair record;
  v_existing record;
  v_recipient_seq bigint;
  v_created_at timestamptz;
  v_message_id bigint;
begin
  if v_sender_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_sender_seq is null or p_sender_seq < 1 then
    raise exception 'invalid_sender_sequence' using errcode = '22023';
  end if;
  if p_payload is null
     or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 65536
     or p_payload ?| array[
       'sender_id', 'recipient_id', 'from', 'to', 'user_id',
       'peer_id', 'subscription_id', 'recipient_subscription_id'
     ] then
    raise exception 'invalid_pairwise_envelope' using errcode = '22023';
  end if;

  select * into v_pair
  from private.resolve_pairwise_contact_v1(v_sender_id, p_contact_surrogate);

  if p_conversation_context is null
     or p_conversation_context !~ '^[0-9a-f]{64}$'
     or p_conversation_context <> v_pair.conversation_context then
    raise exception 'pairwise_conversation_context_mismatch' using errcode = '22023';
  end if;

  -- The pair row is locked by resolve_pairwise_contact_v1. An exact retry
  -- returns the original row and does not consume another recipient_seq.
  select m.message_id, m.recipient_seq, m.created_at, m.payload, m.conversation_context
    into v_existing
  from private.pairwise_inbox_messages m
  where m.sender_id = v_sender_id
    and m.recipient_id = v_pair.peer_id
    and m.sender_seq = p_sender_seq;

  if found then
    if v_existing.payload is distinct from p_payload
       or v_existing.conversation_context <> v_pair.conversation_context then
      raise exception 'pairwise_message_idempotency_conflict' using errcode = '23505';
    end if;
    return query select v_existing.message_id, v_existing.recipient_seq, v_existing.created_at;
    return;
  end if;

  insert into private.pairwise_recipient_counters as counters (recipient_id, last_seq)
  values (v_pair.peer_id, 1)
  on conflict (recipient_id) do update
    set last_seq = counters.last_seq + 1
  returning last_seq into v_recipient_seq;

  insert into private.pairwise_inbox_messages as inbox (
    sender_id, recipient_id, sender_surrogate, conversation_context,
    sender_seq, recipient_seq, payload, created_at
  )
  values (
    v_sender_id, v_pair.peer_id, v_pair.sender_surrogate, v_pair.conversation_context,
    p_sender_seq, v_recipient_seq, p_payload, clock_timestamp()
  )
  returning inbox.message_id, inbox.created_at
    into v_message_id, v_created_at;

  return query select v_message_id, v_recipient_seq, v_created_at;
end;
$function$;

create or replace function public.fetch_pairwise_inbox_v1(
  p_after_recipient_seq bigint default 0,
  p_limit integer default 500
)
returns table (
  message_id bigint,
  recipient_seq bigint,
  sender_surrogate text,
  conversation_context text,
  sender_seq bigint,
  payload jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 500));
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if p_after_recipient_seq is null or p_after_recipient_seq < 0 then
    raise exception 'invalid_recipient_cursor' using errcode = '22023';
  end if;

  return query
  select
    m.message_id, m.recipient_seq, m.sender_surrogate, m.conversation_context,
    m.sender_seq, m.payload, m.created_at
  from private.pairwise_inbox_messages m
  where m.recipient_id = v_viewer_id
    and m.recipient_seq > p_after_recipient_seq
  order by m.recipient_seq asc
  limit v_limit;
end;
$function$;

create or replace function public.get_pairwise_inbox_cursor_v1()
returns bigint
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
  v_last_seq bigint;
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  select c.last_seq into v_last_seq
  from private.pairwise_recipient_counters c
  where c.recipient_id = v_viewer_id;

  return coalesce(v_last_seq, 0);
end;
$function$;

revoke all on function public.get_pairwise_contacts_v2() from public, anon, authenticated;
revoke all on function public.map_legacy_pairwise_contacts_v1(uuid[]) from public, anon, authenticated;
revoke all on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) from public, anon, authenticated;
revoke all on function public.fetch_pairwise_inbox_v1(bigint, integer) from public, anon, authenticated;
revoke all on function public.get_pairwise_inbox_cursor_v1() from public, anon, authenticated;

grant execute on function public.get_pairwise_contacts_v2() to authenticated;
grant execute on function public.map_legacy_pairwise_contacts_v1(uuid[]) to authenticated;
grant execute on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) to authenticated;
grant execute on function public.fetch_pairwise_inbox_v1(bigint, integer) to authenticated;
grant execute on function public.get_pairwise_inbox_cursor_v1() to authenticated;

comment on table private.pairwise_inbox_messages is
  'Durable pairwise inbox v2. Peer UUIDs are server-only; client-facing RPCs and Broadcast payloads expose only recipient-view surrogates.';
comment on function public.submit_pairwise_message_v1(text, text, bigint, jsonb) is
  'Routes by viewer-specific contact surrogate, validates shared conversation context, stores an idempotent encrypted envelope, and returns no peer UUID.';
comment on function public.fetch_pairwise_inbox_v1(bigint, integer) is
  'Returns durable inbox rows sanitized for the authenticated recipient; no sender_id or recipient_id is returned.';
comment on function public.get_pairwise_contacts_v2() is
  'Returns viewer-specific contact surrogates, shared conversation contexts, and complementary deterministic call-role bits; never returns peer Auth UUIDs.';
comment on function public.map_legacy_pairwise_contacts_v1(uuid[]) is
  'Maps a caller-supplied ordered list of legacy peer UUIDs to per-index linked/unlinked status and surrogate/context/role metadata, returning no peer UUIDs.';

comment on table private.pairwise_invitation_bindings is
  'Server-only mapping from one-time invitation hash to the canonical pair; exposes only a non-secret hash to the two linked users for local E2EE key matching.';
comment on function public.create_pairwise_invitation_v2() is
  'Creates a one-time pairwise invitation and retains only its SHA-256 hash in a server-only binding row.';
comment on function public.redeem_pairwise_invitation_v2(text) is
  'Atomically redeems a pairwise invitation, links the two users, and returns the non-secret SHA-256 invitation hash for local E2EE key matching.';
